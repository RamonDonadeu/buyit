pub mod google;
pub mod passwords;
pub mod service;
pub mod tokens;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::http::AppState;

/// The Bearer access token's user, if valid. Handlers call `require()` after the body has been
/// read, so a malformed JSON body is reported before a missing token (Fastify's order).
pub struct MaybeUser(Option<Uuid>);

impl MaybeUser {
    pub fn require(self) -> ApiResult<Uuid> {
        self.0.ok_or_else(ApiError::unauthorized)
    }
}

impl FromRequestParts<AppState> for MaybeUser {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let user = parts
            .headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .and_then(|t| tokens::verify_access_token(t, &state.config.jwt_secret))
            .and_then(|sub| Uuid::parse_str(&sub).ok());
        Ok(MaybeUser(user))
    }
}
