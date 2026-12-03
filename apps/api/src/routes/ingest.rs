use axum::extract::State;
use axum::Json;

use crate::auth::MaybeUser;
use crate::error::ApiResult;
use crate::http::AppState;
use crate::ingest::run::{recent_runs, IngestRun};

/// Catalog refresh status: last runs with their state (running / succeeded / partial / failed / interrupted).
pub async fn runs(State(s): State<AppState>, user: MaybeUser) -> ApiResult<Json<Vec<IngestRun>>> {
    user.require()?;
    Ok(Json(recent_runs(&s.db, 10).await?))
}
