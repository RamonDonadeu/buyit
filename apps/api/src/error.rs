use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

/// Error with an HTTP status and a stable machine-readable code (sent as `{ "error": code }`).
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    /// Validation details, sent as `issues` with `invalid_input`.
    pub issues: Option<Value>,
}

impl ApiError {
    pub fn new(status: u16, code: &'static str) -> Self {
        ApiError { status: StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), code, issues: None }
    }
    pub fn not_found() -> Self {
        Self::new(404, "not_found")
    }
    pub fn unauthorized() -> Self {
        Self::new(401, "unauthorized")
    }
    pub fn internal() -> Self {
        Self::new(500, "internal_error")
    }
    pub fn invalid_input(issues: Vec<Value>) -> Self {
        ApiError { status: StatusCode::BAD_REQUEST, code: "invalid_input", issues: Some(Value::Array(issues)) }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = match self.issues {
            Some(issues) => json!({ "error": self.code, "issues": issues }),
            None => json!({ "error": self.code }),
        };
        (self.status, Json(body)).into_response()
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        tracing::error!(err = %e, "database query failed");
        ApiError::internal()
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        tracing::error!(err = format!("{e:#}"), "request failed");
        ApiError::internal()
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

/// True for a Postgres unique-constraint violation.
pub fn is_unique_violation(e: &sqlx::Error) -> bool {
    matches!(e, sqlx::Error::Database(d) if d.code().as_deref() == Some("23505"))
}
