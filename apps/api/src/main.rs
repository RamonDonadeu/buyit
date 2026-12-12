use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::ExitCode;
use std::time::Duration;

use anyhow::Context;
use listacompra_api::config::{load_dotenv, Config};
use listacompra_api::http::{router, AppState};
use listacompra_api::photos;
use listacompra_api::ingest::run::{all_sources, close_interrupted_runs, run_ingest, run_tracked_refresh, Trigger, SOURCE_IDS};
use listacompra_api::ingest::schedule::{self, Schedule};
use listacompra_api::ingest::{categories, diet, Refresher};
use listacompra_api::db;

const USAGE: &str = "Usage: listacompra-api [command]

Commands:
  serve                       Apply migrations, then serve the API (default)
  migrate                     Apply pending database migrations
  ingest <mercadona|consum|dia|all> [warehouse] [--tracked]
                              Download supermarket catalogs now (warehouse: Mercadona price zone;
                              --tracked: only the prices of products people use)
  categories                  Rebuild the shared category tree and diet flags
  healthcheck                 Exit 0 if the local API answers GET /health (for Docker)";

fn main() -> ExitCode {
    load_dotenv();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = args.first().map(String::as_str).unwrap_or("serve");
    if command == "healthcheck" {
        return healthcheck();
    }
    if matches!(command, "-h" | "--help" | "help") {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    // The server logs to stdout; one-off commands to stderr.
    listacompra_api::logging::init(command != "serve");
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("tokio runtime");
    let result = runtime.block_on(async {
        match command {
            "serve" => serve().await.map(|_| true),
            "migrate" => migrate_only().await.map(|_| true),
            "ingest" => ingest(&args[1..]).await,
            "categories" | "categories:refresh" => refresh_derived().await.map(|_| true),
            other => {
                eprintln!("Unknown command {other:?}\n\n{USAGE}");
                Ok(false)
            }
        }
    });
    match result {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(e) => {
            tracing::error!(command, err = format!("{e:#}"), "command failed");
            ExitCode::FAILURE
        }
    }
}

async fn connect(config: &Config) -> anyhow::Result<sqlx::PgPool> {
    let pool = db::connect(&config.database_url, config.db_pool_size).await.context("cannot connect to the database")?;
    let applied = db::migrate(&pool).await?;
    tracing::info!(applied, "database migrations checked");
    Ok(pool)
}

async fn migrate_only() -> anyhow::Result<()> {
    let config = Config::from_env()?;
    let pool = db::connect(&config.database_url, 1).await.context("cannot connect to the database")?;
    let applied = db::migrate(&pool).await?;
    tracing::info!(applied, "database migrations checked");
    Ok(())
}

async fn serve() -> anyhow::Result<()> {
    let config = Config::from_env()?;
    let schedule = Schedule::parse(&config.ingest_cron, &config.ingest_tz)?;
    let tracked_schedule =
        Schedule::parse(&config.ingest_tracked_cron, &config.ingest_tz).context("invalid INGEST_TRACKED_CRON")?;
    let pool = connect(&config).await?;

    let interrupted = close_interrupted_runs(&pool).await?;
    if interrupted > 0 {
        tracing::warn!(runs = interrupted, "catalog refresh runs were interrupted by a restart");
    }

    // Keep prices and offers fresh without anyone running the ingest by hand.
    let refresher = Refresher::new(pool.clone(), config.mercadona_warehouse.clone());
    match schedule {
        None => tracing::info!("scheduled catalog refresh is off"),
        Some(schedule) => {
            if let Some(next) = schedule.next_after(chrono::Utc::now()) {
                tracing::info!(next_run = %next.to_rfc3339(), cron = %schedule.pattern, tz = %schedule.tz, "catalog refresh scheduled");
            }
            let empty: bool = sqlx::query_scalar("select not exists(select 1 from products)").fetch_one(&pool).await?;
            if empty {
                let r = refresher.clone();
                tokio::spawn(async move { r.run("first (empty catalog)").await });
            }
            let r = refresher.clone();
            schedule::spawn(schedule, move || {
                let r = r.clone();
                async move { r.run("scheduled").await }
            });
        }
    }
    if let Some(schedule) = tracked_schedule {
        if let Some(next) = schedule.next_after(chrono::Utc::now()) {
            tracing::info!(next_run = %next.to_rfc3339(), cron = %schedule.pattern, tz = %schedule.tz, "tracked products refresh scheduled");
        }
        let r = refresher.clone();
        schedule::spawn(schedule, move || {
            let r = r.clone();
            async move { r.run_tracked("scheduled").await }
        });
    }

    let addr = SocketAddr::from(([0, 0, 0, 0], config.port));
    let state = AppState::new(config, pool, None);
    tokio::spawn(photos::keep_clean(state.photos.clone(), state.db.clone()));
    let app = router(state);
    let listener = tokio::net::TcpListener::bind(addr).await.with_context(|| format!("cannot listen on {addr}"))?;
    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        port = addr.port(),
        log_level = %listacompra_api::logging::level_from_env(),
        "server listening"
    );
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("server shutting down");
}

async fn ingest(args: &[String]) -> anyhow::Result<bool> {
    let tracked = args.iter().any(|a| a == "--tracked");
    let mut positional = args.iter().filter(|a| !a.starts_with("--"));
    let which = positional.next().map(String::as_str).unwrap_or("all");
    let mut config = Config::from_env()?;
    if let Some(w) = positional.next() {
        config.mercadona_warehouse = w.clone();
    }
    let sources: Vec<_> =
        all_sources(&config.mercadona_warehouse).into_iter().filter(|s| which == "all" || s.id() == which).collect();
    if sources.is_empty() {
        eprintln!("Unknown source {which:?}. Available: {}, all", SOURCE_IDS.join(", "));
        return Ok(false);
    }
    let pool = connect(&config).await?;
    let results = if tracked {
        run_tracked_refresh(&pool, sources, Trigger::Manual).await?
    } else {
        run_ingest(&pool, sources, Trigger::Manual, true).await?
    };
    Ok(results.iter().all(|r| r.ok))
}

/// Rebuild the shared category tree and diet flags without downloading the catalogs again.
async fn refresh_derived() -> anyhow::Result<()> {
    let config = Config::from_env()?;
    let pool = connect(&config).await?;
    categories::refresh_categories(&pool).await?;
    diet::refresh_diet(&pool).await?;
    Ok(())
}

/// GET /health on the local port with a plain socket, so the image needs no curl.
fn healthcheck() -> ExitCode {
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.trim().parse().ok()).unwrap_or(3000);
    let check = || -> std::io::Result<bool> {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(3))?;
        s.set_read_timeout(Some(Duration::from_secs(3)))?;
        s.write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
        let mut buf = Vec::new();
        s.take(64 * 1024).read_to_end(&mut buf)?;
        let text = String::from_utf8_lossy(&buf);
        Ok(text.starts_with("HTTP/1.1 200") && text.contains(r#""ok":true"#))
    };
    match check() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => {
            eprintln!("unhealthy: unexpected response");
            ExitCode::FAILURE
        }
        Err(e) => {
            eprintln!("unhealthy: {e}");
            ExitCode::FAILURE
        }
    }
}
