use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;

use crate::auth::MaybeUser;
use crate::error::{ApiError, ApiResult};
use crate::http::{no_content, AppState, JsonBody};
use crate::validate::{Fields, Str};

pub async fn register(State(s): State<AppState>, JsonBody(body): JsonBody) -> ApiResult<Response> {
    let mut f = Fields::new(&body);
    let email = f.req_email("email", 254);
    let password = f.req_str("password", Str::new(8, 200));
    let name = f.req_str("name", Str::trimmed(1, 80));
    f.finish()?;
    let session = s.auth.register(&email.unwrap(), &password.unwrap(), &name.unwrap()).await?;
    Ok((StatusCode::CREATED, Json(session)).into_response())
}

pub async fn login(State(s): State<AppState>, JsonBody(body): JsonBody) -> ApiResult<Response> {
    let mut f = Fields::new(&body);
    let email = f.req_email("email", usize::MAX);
    let password = f.req_str("password", Str::new(1, 200));
    f.finish()?;
    Ok(Json(s.auth.login(&email.unwrap(), &password.unwrap()).await?).into_response())
}

pub async fn google(State(s): State<AppState>, JsonBody(body): JsonBody) -> ApiResult<Response> {
    let mut f = Fields::new(&body);
    let id_token = f.req_str("idToken", Str::new(10, usize::MAX));
    f.finish()?;
    let Some(profile) = (s.verify_google)(id_token.unwrap()).await else {
        tracing::warn!("google sign-in rejected");
        return Err(ApiError::new(401, "invalid_token"));
    };
    Ok(Json(s.auth.login_with_google(&profile).await?).into_response())
}

fn refresh_token(body: &Option<serde_json::Value>) -> ApiResult<String> {
    let mut f = Fields::new(body);
    let token = f.req_str("refreshToken", Str::new(10, usize::MAX));
    f.finish()?;
    Ok(token.unwrap())
}

pub async fn refresh(State(s): State<AppState>, JsonBody(body): JsonBody) -> ApiResult<Response> {
    let token = refresh_token(&body)?;
    Ok(Json(s.auth.refresh(&token).await?).into_response())
}

pub async fn logout(State(s): State<AppState>, JsonBody(body): JsonBody) -> ApiResult<Response> {
    let token = refresh_token(&body)?;
    s.auth.logout(&token).await?;
    Ok(no_content())
}

pub async fn me(State(s): State<AppState>, user: MaybeUser) -> ApiResult<Response> {
    let uid = user.require()?;
    let user = s.auth.get_user(uid).await?.ok_or_else(ApiError::unauthorized)?;
    Ok(Json(user).into_response())
}
