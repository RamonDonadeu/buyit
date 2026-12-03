//! One JSON object per line: `time` (ISO 8601 UTC), `level` (lowercase), `msg`, then the event's
//! fields and the `request_id` / `job_id` of the request or job being handled. `LOG_LEVEL`
//! (debug | info | warn | error, default info) sets the level.

use std::fmt;
use std::future::Future;

use serde_json::{Map, Value};
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::fmt::format::Writer;
use tracing_subscriber::fmt::{FmtContext, FormatEvent, FormatFields};
use tracing_subscriber::registry::LookupSpan;
use tracing_subscriber::EnvFilter;

tokio::task_local! {
    /// ("request_id" | "job_id", id) added to every line logged while it is in scope.
    static CONTEXT: (&'static str, String);
}

/// Runs `fut` with every log line it produces tagged with `key: id`.
pub async fn with_context<F: Future>(key: &'static str, id: String, fut: F) -> F::Output {
    CONTEXT.scope((key, id), fut).await
}

pub fn level_from_env() -> String {
    match std::env::var("LOG_LEVEL").map(|v| v.trim().to_lowercase()).as_deref() {
        Ok(l @ ("debug" | "info" | "warn" | "error")) => l.to_string(),
        _ => "info".to_string(),
    }
}

/// `to_stderr` for CLI commands, stdout for the server.
pub fn init(to_stderr: bool) {
    let level = level_from_env();
    // Library internals stay quiet unless they warn.
    let filter = EnvFilter::new(format!("{level},sqlx=warn,hyper=warn,hyper_util=warn,reqwest=warn,rustls=warn,h2=warn"));
    let builder = tracing_subscriber::fmt().with_env_filter(filter).event_format(JsonLines);
    if to_stderr {
        builder.with_writer(std::io::stderr).init();
    } else {
        builder.with_writer(std::io::stdout).init();
    }
}

struct JsonLines;

struct Fields(Map<String, Value>);

impl Visit for Fields {
    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        self.0.insert(field.name().to_string(), Value::String(format!("{value:?}")));
    }
    fn record_str(&mut self, field: &Field, value: &str) {
        self.0.insert(field.name().to_string(), Value::String(value.to_string()));
    }
    fn record_i64(&mut self, field: &Field, value: i64) {
        self.0.insert(field.name().to_string(), value.into());
    }
    fn record_u64(&mut self, field: &Field, value: u64) {
        self.0.insert(field.name().to_string(), value.into());
    }
    fn record_f64(&mut self, field: &Field, value: f64) {
        self.0.insert(field.name().to_string(), value.into());
    }
    fn record_bool(&mut self, field: &Field, value: bool) {
        self.0.insert(field.name().to_string(), value.into());
    }
}

impl<S, N> FormatEvent<S, N> for JsonLines
where
    S: Subscriber + for<'a> LookupSpan<'a>,
    N: for<'a> FormatFields<'a> + 'static,
{
    fn format_event(&self, _ctx: &FmtContext<'_, S, N>, mut w: Writer<'_>, event: &Event<'_>) -> fmt::Result {
        let mut fields = Fields(Map::new());
        event.record(&mut fields);
        let mut line = Map::new();
        line.insert("time".into(), chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string().into());
        let level = match *event.metadata().level() {
            Level::ERROR => "error",
            Level::WARN => "warn",
            Level::INFO => "info",
            Level::DEBUG => "debug",
            Level::TRACE => "trace",
        };
        line.insert("level".into(), level.into());
        let msg = fields.0.shift_remove("message").unwrap_or_else(|| event.metadata().name().into());
        line.insert("msg".into(), msg);
        let _ = CONTEXT.try_with(|(key, id)| {
            line.insert((*key).to_string(), id.clone().into());
        });
        line.extend(fields.0);
        writeln!(w, "{}", Value::Object(line))
    }
}
