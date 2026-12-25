use std::time::Duration;

use sha2::{Digest, Sha256};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{ConnectOptions, Connection, PgPool};

pub async fn connect(url: &str, max_connections: u32) -> anyhow::Result<PgPool> {
    // Catalog refreshes run multi-second statements on purpose: keep their full SQL out of the logs.
    let opts: PgConnectOptions = url.parse::<PgConnectOptions>()?.log_slow_statements(log::LevelFilter::Debug, Duration::from_secs(5));
    let pool = PgPoolOptions::new()
        .max_connections(max_connections)
        .min_connections(0)
        .acquire_timeout(Duration::from_secs(10))
        .idle_timeout(Duration::from_secs(300))
        .connect_with(opts)
        .await?;
    Ok(pool)
}

/// A schema migration. `when` orders them and is what gets recorded, exactly like drizzle-kit's
/// journal (`migrations/meta/_journal.json` in the old TypeScript API), so a database migrated by
/// Drizzle is recognised as up to date.
pub struct Migration {
    pub tag: &'static str,
    pub when: i64,
    pub sql: &'static str,
}

macro_rules! migration {
    ($tag:literal, $when:literal) => {
        Migration { tag: $tag, when: $when, sql: include_str!(concat!("../migrations/", $tag, ".sql")) }
    };
}

/// Append new migrations at the end with a larger `when` (e.g. the current Unix time in ms).
pub const MIGRATIONS: &[Migration] = &[
    migration!("0000_dizzy_nightmare", 1794047516190),
    migration!("0001_fresh_the_stranger", 1794048435926),
    migration!("0002_search", 1794048438050),
    migration!("0003_favorites", 1794049951677),
    migration!("0004_regular_price", 1794051060339),
    migration!("0005_categories", 1794052524598),
    migration!("0006_diet", 1794053294771),
    migration!("0007_ingest_runs", 1794763754559),
    migration!("0008_recipes", 1796493962358),
    migration!("0009_recipe_photo", 1796495159867),
    migration!("0010_ingredient_matching", 1796496339273),
    migration!("0011_list_batches", 1796497279330),
    migration!("0012_weekly_menu", 1796498258884),
    migration!("0013_refresh_token_rotation", 1797237200013),
    migration!("0014_product_browse_index", 1798200000000),
];

const LOCK_KEY: i64 = 0x6c69_7374_6163_6f6d; // "listacom"

/// Applies pending migrations using Drizzle's bookkeeping table (`drizzle.__drizzle_migrations`):
/// every migration newer than the last recorded `created_at` runs, all in one transaction.
/// An advisory lock keeps two starting instances from migrating at the same time.
pub async fn migrate(pool: &PgPool) -> anyhow::Result<usize> {
    let mut conn = pool.acquire().await?;
    sqlx::query("select pg_advisory_lock($1)").bind(LOCK_KEY).execute(&mut *conn).await?;
    let result = apply(&mut conn).await;
    let unlock = sqlx::query("select pg_advisory_unlock($1)").bind(LOCK_KEY).execute(&mut *conn).await;
    let applied = result?;
    unlock?;
    Ok(applied)
}

async fn apply(conn: &mut sqlx::PgConnection) -> anyhow::Result<usize> {
    sqlx::query(r#"CREATE SCHEMA IF NOT EXISTS "drizzle""#).execute(&mut *conn).await?;
    sqlx::query(
        r#"CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
            id SERIAL PRIMARY KEY,
            hash text NOT NULL,
            created_at bigint
        )"#,
    )
    .execute(&mut *conn)
    .await?;
    let last: Option<i64> = sqlx::query_scalar(
        r#"select created_at from "drizzle"."__drizzle_migrations" order by created_at desc nulls last limit 1"#,
    )
    .fetch_optional(&mut *conn)
    .await?
    .flatten();

    let pending: Vec<&Migration> = MIGRATIONS.iter().filter(|m| last.is_none_or(|l| l < m.when)).collect();
    if pending.is_empty() {
        return Ok(0);
    }
    let mut tx = conn.begin().await?;
    for m in &pending {
        for stmt in m.sql.split("--> statement-breakpoint") {
            if stmt.trim().is_empty() {
                continue;
            }
            sqlx::raw_sql(stmt)
                .execute(&mut *tx)
                .await
                .map_err(|e| anyhow::anyhow!("migration {} failed: {e}", m.tag))?;
        }
        let hash = hex(&Sha256::digest(m.sql.as_bytes()));
        sqlx::query(r#"insert into "drizzle"."__drizzle_migrations" ("hash", "created_at") values ($1, $2)"#)
            .bind(hash)
            .bind(m.when)
            .execute(&mut *tx)
            .await?;
        tracing::info!(migration = m.tag, "migration applied");
    }
    tx.commit().await?;
    Ok(pending.len())
}

pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_are_ordered_and_split() {
        assert!(MIGRATIONS.windows(2).all(|w| w[0].when < w[1].when));
        assert!(MIGRATIONS.iter().all(|m| !m.sql.trim().is_empty()));
    }
}
