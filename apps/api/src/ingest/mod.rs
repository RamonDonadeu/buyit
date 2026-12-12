pub mod categories;
pub mod consum;
pub mod dia;
pub mod diet;
pub mod mercadona;
pub mod run;
pub mod schedule;
pub mod store;
pub mod types;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use sqlx::PgPool;

use run::{all_sources, run_ingest, Trigger};

/// Background catalog refreshes inside the API process (schedule and first-start ingest).
/// Only one runs at a time: a refresh due while another is going is skipped.
#[derive(Clone)]
pub struct Refresher {
    db: PgPool,
    warehouse: String,
    running: Arc<AtomicBool>,
}

impl Refresher {
    pub fn new(db: PgPool, warehouse: String) -> Self {
        Refresher { db, warehouse, running: Arc::new(AtomicBool::new(false)) }
    }

    /// Runs a full refresh (all stores, then categories and diet flags) unless one is going on.
    pub async fn run(&self, reason: &str) {
        if self.running.swap(true, Ordering::SeqCst) {
            tracing::warn!(reason, "catalog refresh skipped: another one is still running");
            return;
        }
        let started = Instant::now();
        tracing::info!(reason, "catalog refresh started");
        if let Err(e) = run_ingest(&self.db, all_sources(&self.warehouse), Trigger::Schedule, true).await {
            tracing::error!(reason, err = %e, duration_ms = started.elapsed().as_millis() as u64, "catalog refresh crashed");
        }
        self.running.store(false, Ordering::SeqCst);
    }
}
