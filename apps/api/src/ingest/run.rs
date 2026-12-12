//! Catalog refresh runs, recorded in `ingest_runs`:
//!   running ──▶ succeeded (every store ok) | partial (some failed) | failed (all failed / crashed)
//!   running ──(API restarted mid-run)──▶ interrupted

use std::time::Instant;

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::PgPool;

use super::categories::refresh_categories;
use super::consum::Consum;
use super::dia::Dia;
use super::diet::refresh_diet;
use super::mercadona::Mercadona;
use super::store::{ensure_store, save_prices, save_products, tracked_external_ids};
use super::types::StoreSource;
use crate::http::iso;

/// Every store this API knows how to ingest, fresh for one run.
pub fn all_sources(mercadona_warehouse: &str) -> Vec<Box<dyn StoreSource>> {
    vec![Box::new(Mercadona::new(mercadona_warehouse)), Box::new(Consum::new()), Box::new(Dia::new())]
}

pub const SOURCE_IDS: [&str; 3] = ["mercadona", "consum", "dia"];

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IngestResult {
    pub store: String,
    pub ok: bool,
    pub products: u64,
    pub price_changes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Trigger {
    Schedule,
    Manual,
}

impl Trigger {
    fn as_str(self) -> &'static str {
        match self {
            Trigger::Schedule => "schedule",
            Trigger::Manual => "manual",
        }
    }
}

/// Every store ok → succeeded; some → partial; none (or nothing ran) → failed.
pub fn run_status(results: &[IngestResult]) -> &'static str {
    let ok = results.iter().filter(|r| r.ok).count();
    if !results.is_empty() && ok == results.len() {
        "succeeded"
    } else if ok > 0 {
        "partial"
    } else {
        "failed"
    }
}

/// Downloads each store's catalog into the DB, recording the run in ingest_runs
/// (running → succeeded | partial | failed). One store failing never stops the others.
/// `refresh_derived` rebuilds the shared categories and diet flags afterwards (slow; tests skip it).
pub async fn run_ingest(
    db: &PgPool,
    sources: Vec<Box<dyn StoreSource>>,
    trigger: Trigger,
    refresh_derived: bool,
) -> anyhow::Result<Vec<IngestResult>> {
    record_run(db, trigger, Mode::Full, ingest_sources(db, sources, refresh_derived)).await
}

/// Refreshes only the prices of products people use (see `tracked_external_ids`), one request
/// per product, recorded in ingest_runs with mode "tracked". For stores whose full catalog is too
/// expensive to download every day.
pub async fn run_tracked_refresh(
    db: &PgPool,
    sources: Vec<Box<dyn StoreSource>>,
    trigger: Trigger,
) -> anyhow::Result<Vec<IngestResult>> {
    record_run(db, trigger, Mode::Tracked, refresh_tracked(db, sources)).await
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mode {
    /// The whole catalog.
    Full,
    /// Only the products people use.
    Tracked,
}

impl Mode {
    fn as_str(self) -> &'static str {
        match self {
            Mode::Full => "full",
            Mode::Tracked => "tracked",
        }
    }
}

async fn record_run(
    db: &PgPool,
    trigger: Trigger,
    mode: Mode,
    work: impl std::future::Future<Output = anyhow::Result<Vec<IngestResult>>>,
) -> anyhow::Result<Vec<IngestResult>> {
    let run_id: i64 = sqlx::query_scalar("insert into ingest_runs (trigger, mode) values ($1, $2) returning id")
        .bind(trigger.as_str())
        .bind(mode.as_str())
        .fetch_one(db)
        .await?;
    let started = Instant::now();
    let outcome = crate::logging::with_context("job_id", format!("ingest-{run_id}"), async {
        tracing::info!(run_id, trigger = trigger.as_str(), mode = mode.as_str(), "catalog refresh run started");
        let outcome = work.await;
        let duration_ms = started.elapsed().as_millis() as u64;
        match &outcome {
            Ok(results) => tracing::info!(run_id, status = run_status(results), duration_ms, "catalog refresh run finished"),
            Err(e) => tracing::error!(run_id, err = %e, duration_ms, "catalog refresh run failed"),
        }
        outcome
    })
    .await;
    match outcome {
        Ok(results) => {
            sqlx::query("update ingest_runs set status = $2, finished_at = now(), results = $3 where id = $1")
                .bind(run_id)
                .bind(run_status(&results))
                .bind(serde_json::to_value(&results)?)
                .execute(db)
                .await?;
            Ok(results)
        }
        Err(e) => {
            let _ = sqlx::query("update ingest_runs set status = 'failed', finished_at = now(), results = $2 where id = $1")
                .bind(run_id)
                .bind(json!({ "error": e.to_string() }))
                .execute(db)
                .await;
            Err(e)
        }
    }
}

async fn ingest_sources(
    db: &PgPool,
    sources: Vec<Box<dyn StoreSource>>,
    refresh_derived: bool,
) -> anyhow::Result<Vec<IngestResult>> {
    let mut results = Vec::with_capacity(sources.len());
    for mut source in sources {
        let id = source.id().to_string();
        ensure_store(db, &id, source.name()).await?;
        let mut r = IngestResult { store: id.clone(), ok: true, products: 0, price_changes: 0, error: None };
        let outcome: anyhow::Result<()> = async {
            while let Some(batch) = source.next_batch().await? {
                let n = batch.len() as u64;
                r.price_changes += save_products(db, &id, batch).await?;
                r.products += n;
            }
            Ok(())
        }
        .await;
        match outcome {
            Ok(()) => tracing::info!(store = %id, products = r.products, price_changes = r.price_changes, "store catalog ingested"),
            Err(e) => {
                r.ok = false;
                r.error = Some(e.to_string());
                tracing::error!(store = %id, products = r.products, err = %e, "store catalog ingest failed");
            }
        }
        results.push(r);
    }
    if refresh_derived {
        // Diet rules use the shared categories, so categories go first.
        let derived = async {
            refresh_categories(db).await?;
            refresh_diet(db).await
        };
        if let Err(e) = derived.await {
            tracing::error!(err = %e, "category and diet refresh failed");
        }
    }
    Ok(results)
}

async fn refresh_tracked(db: &PgPool, sources: Vec<Box<dyn StoreSource>>) -> anyhow::Result<Vec<IngestResult>> {
    let mut results = Vec::with_capacity(sources.len());
    for mut source in sources {
        let id = source.id().to_string();
        let mut r = IngestResult { store: id.clone(), ok: true, products: 0, price_changes: 0, error: None };
        let outcome: anyhow::Result<usize> = async {
            let ids = tracked_external_ids(db, &id).await?;
            let products = source.fetch_products(&ids).await?;
            r.products = products.len() as u64;
            r.price_changes = save_prices(db, &id, products).await?;
            Ok(ids.len())
        }
        .await;
        match outcome {
            Ok(tracked) => tracing::info!(
                store = %id,
                tracked,
                refreshed = r.products,
                price_changes = r.price_changes,
                "tracked products refreshed"
            ),
            Err(e) => {
                r.ok = false;
                r.error = Some(e.to_string());
                tracing::error!(store = %id, err = %e, "tracked products refresh failed");
            }
        }
        results.push(r);
    }
    Ok(results)
}

/// Called when the API starts. A scheduled run still "running" lived in the previous API process,
/// so it was cut short: close it as "interrupted". Manual runs (CLI) may legitimately be going on
/// in another process; only those stuck for 6+ hours are closed.
pub async fn close_interrupted_runs(db: &PgPool) -> sqlx::Result<u64> {
    Ok(sqlx::query(
        "update ingest_runs set status = 'interrupted', finished_at = now()
         where status = 'running' and (trigger = 'schedule' or started_at < now() - interval '6 hours')",
    )
    .execute(db)
    .await?
    .rows_affected())
}

#[derive(Serialize, sqlx::FromRow, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IngestRun {
    pub id: i64,
    pub trigger: String,
    pub mode: String,
    pub status: String,
    #[serde(with = "iso")]
    pub started_at: DateTime<Utc>,
    #[serde(with = "iso::option")]
    pub finished_at: Option<DateTime<Utc>>,
    pub results: Option<Value>,
}

pub async fn recent_runs(db: &PgPool, limit: i64) -> sqlx::Result<Vec<IngestRun>> {
    sqlx::query_as::<_, IngestRun>(
        "select id, trigger, mode, status, started_at, finished_at, results from ingest_runs
         order by started_at desc, id desc limit $1",
    )
    .bind(limit)
    .fetch_all(db)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(ok: bool) -> IngestResult {
        IngestResult { store: "s".into(), ok, products: 0, price_changes: 0, error: None }
    }

    #[test]
    fn maps_store_outcomes_to_the_run_status() {
        assert_eq!(run_status(&[r(true), r(true)]), "succeeded");
        assert_eq!(run_status(&[r(true), r(false)]), "partial");
        assert_eq!(run_status(&[r(false), r(false)]), "failed");
        assert_eq!(run_status(&[]), "failed");
    }

    #[test]
    fn serializes_results_like_the_node_api() {
        let mut failed = r(false);
        failed.error = Some("boom".into());
        assert_eq!(
            serde_json::to_value([r(true), failed]).unwrap(),
            json!([
                { "store": "s", "ok": true, "products": 0, "priceChanges": 0 },
                { "store": "s", "ok": false, "products": 0, "priceChanges": 0, "error": "boom" }
            ])
        );
    }
}
