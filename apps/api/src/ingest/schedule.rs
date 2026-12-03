use std::future::Future;
use std::sync::Arc;

use anyhow::Context;
use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use croner::Cron;
use tokio::task::JoinHandle;

/// A cron pattern (5 fields, or 6 with seconds) evaluated in a time zone.
pub struct Schedule {
    pub pattern: String,
    pub tz: Tz,
    cron: Cron,
}

impl Schedule {
    /// `None` when disabled with "off" / empty.
    pub fn parse(pattern: &str, timezone: &str) -> anyhow::Result<Option<Schedule>> {
        let pattern = pattern.trim();
        if pattern.is_empty() || pattern == "off" {
            return Ok(None);
        }
        let tz: Tz = timezone.parse().map_err(|e| anyhow::anyhow!("invalid INGEST_TZ {timezone:?}: {e}"))?;
        let cron = Cron::new(pattern)
            .with_seconds_optional()
            .parse()
            .with_context(|| format!("invalid INGEST_CRON pattern {pattern:?}"))?;
        Ok(Some(Schedule { pattern: pattern.to_string(), tz, cron }))
    }

    pub fn next_after(&self, t: DateTime<Utc>) -> Option<DateTime<Utc>> {
        self.cron.find_next_occurrence(&t.with_timezone(&self.tz), false).ok().map(|d| d.with_timezone(&Utc))
    }
}

/// Runs `job` at every occurrence of the schedule. The job is awaited before the next occurrence
/// is computed, so a run still going when the next one is due makes that one skip, never overlap.
pub fn spawn<F, Fut>(schedule: Schedule, job: F) -> JoinHandle<()>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let job = Arc::new(job);
    tokio::spawn(async move {
        loop {
            let Some(next) = schedule.next_after(Utc::now()) else {
                tracing::warn!(cron = %schedule.pattern, "catalog refresh schedule has no next run");
                return;
            };
            let wait = (next - Utc::now()).to_std().unwrap_or_default();
            tokio::time::sleep(wait).await;
            job().await;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    #[test]
    fn is_disabled_with_off() {
        assert!(Schedule::parse("off", "Europe/Madrid").unwrap().is_none());
        assert!(Schedule::parse("", "Europe/Madrid").unwrap().is_none());
    }

    #[test]
    fn computes_the_next_daily_run_in_madrid_time() {
        let s = Schedule::parse("0 6 * * *", "Europe/Madrid").unwrap().unwrap();
        let next = s.next_after(Utc::now()).unwrap();
        assert_eq!(next.with_timezone(&s.tz).hour(), 6);
        assert_eq!(next.with_timezone(&s.tz).minute(), 0);
        assert!(next > Utc::now());
    }

    #[test]
    fn rejects_an_invalid_pattern_or_zone() {
        assert!(Schedule::parse("every day", "Europe/Madrid").is_err());
        assert!(Schedule::parse("0 6 * * *", "Mars/Olympus").is_err());
    }

    #[tokio::test]
    async fn runs_the_job_and_never_overlaps_a_run_that_is_still_going() {
        let running = Arc::new(AtomicUsize::new(0));
        let max_concurrent = Arc::new(AtomicUsize::new(0));
        let runs = Arc::new(AtomicUsize::new(0));
        // Fires every second; each run takes 1.5 s, so the next tick must be skipped.
        let s = Schedule::parse("* * * * * *", "Europe/Madrid").unwrap().unwrap();
        let (r, m, n) = (running.clone(), max_concurrent.clone(), runs.clone());
        let handle = spawn(s, move || {
            let (r, m, n) = (r.clone(), m.clone(), n.clone());
            async move {
                let now = r.fetch_add(1, Ordering::SeqCst) + 1;
                n.fetch_add(1, Ordering::SeqCst);
                m.fetch_max(now, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(1500)).await;
                r.fetch_sub(1, Ordering::SeqCst);
            }
        });
        tokio::time::sleep(Duration::from_millis(4200)).await;
        handle.abort();
        assert!(runs.load(Ordering::SeqCst) >= 1);
        assert_eq!(max_concurrent.load(Ordering::SeqCst), 1);
    }
}
