pub mod client_ip;
pub mod etag;
pub mod rate_limit;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, FromRequest, MatchedPath, Request};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use sqlx::PgPool;
use tower_http::catch_panic::CatchPanicLayer;
use tower_http::cors::{AllowHeaders, AllowOrigin, CorsLayer};

use crate::auth::google::{google_verifier, GoogleVerifier};
use crate::auth::service::AuthService;
use crate::config::Config;
use crate::error::ApiError;
use crate::photos::Photos;
use crate::routes;
use rate_limit::RateLimit;

/// Photos are static files: only their failures are worth a log line.
const PHOTO_ROUTE: &str = "/photos/{name}";

/// Fastify's default body limit.
const BODY_LIMIT: usize = 1024 * 1024;

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub config: Arc<Config>,
    pub auth: AuthService,
    pub verify_google: GoogleVerifier,
    pub photos: Photos,
}

impl AppState {
    pub fn new(config: Config, db: PgPool, verify_google: Option<GoogleVerifier>) -> Self {
        let verify_google = verify_google.unwrap_or_else(|| google_verifier(config.google_client_ids.clone()));
        let photos = Photos::new(&config.photos_dir);
        AppState { auth: AuthService::new(db.clone(), config.jwt_secret.clone()), db, config: Arc::new(config), verify_google, photos }
    }
}

pub fn router(state: AppState) -> Router {
    let cfg = &state.config;
    let limited = |limit: &Arc<RateLimit>| middleware::from_fn_with_state(limit.clone(), rate_limit::middleware);
    // Each credential route counts on its own, like the per-route limits of the Node API.
    let auth_limits: Vec<Arc<RateLimit>> =
        (0..4).map(|_| RateLimit::per_minute(cfg.auth_rate_limit, cfg.trust_proxy.clone())).collect();
    let join_limit = RateLimit::per_minute(10, cfg.trust_proxy.clone());

    let api = Router::new()
        .route("/health", get(|| async { Json(json!({ "ok": true })) }))
        .route("/auth/register", post(routes::auth::register).layer(limited(&auth_limits[0])))
        .route("/auth/login", post(routes::auth::login).layer(limited(&auth_limits[1])))
        .route("/auth/google", post(routes::auth::google).layer(limited(&auth_limits[2])))
        .route("/auth/refresh", post(routes::auth::refresh).layer(limited(&auth_limits[3])))
        .route("/auth/logout", post(routes::auth::logout))
        .route("/me", get(routes::auth::me))
        .route("/households", get(routes::households::list))
        .route("/households/join", post(routes::households::join).layer(limited(&join_limit)))
        .route("/households/{id}", patch(routes::households::update))
        .route("/households/{id}/invites", post(routes::households::create_invite))
        .route("/households/{id}/recipes", get(routes::recipes::list).post(routes::recipes::create))
        .route("/households/{id}/ingredients/match", post(routes::ingredients::match_all))
        .route("/households/{id}/ingredients/choices", axum::routing::put(routes::ingredients::save_choices))
        .route("/households/{id}/ingredients/send", post(routes::ingredients::send))
        .route("/households/{id}/recipe-costs", get(routes::costs::household))
        .route("/recipes/{id}/cost", get(routes::costs::recipe))
        .route("/households/{id}/menu", get(routes::menu::read).post(routes::menu::add))
        .route("/households/{id}/menu/diners", axum::routing::put(routes::menu::set_diners))
        .route("/households/{id}/menu/ingredients", get(routes::menu::ingredients))
        .route("/households/{id}/menu/copy", post(routes::menu::copy_previous_week))
        .route("/menu/{id}", patch(routes::menu::reorder).delete(routes::menu::remove))
        .route("/recipes/{id}", get(routes::recipes::detail).put(routes::recipes::update).delete(routes::recipes::remove))
        .route("/recipes/{id}/photo", axum::routing::put(routes::recipes::set_photo).delete(routes::recipes::remove_photo))
        .route(PHOTO_ROUTE, get(routes::recipes::photo))
        .route("/lists", get(routes::lists::list).post(routes::lists::create))
        .route("/lists/{id}", get(routes::lists::detail).patch(routes::lists::rename).delete(routes::lists::remove))
        .route("/lists/{id}/items", post(routes::lists::add_item))
        .route("/lists/{id}/checked", delete(routes::lists::clear_checked))
        .route("/lists/{id}/uncheck-all", post(routes::lists::uncheck_all))
        .route("/items/{id}", patch(routes::lists::update_item).delete(routes::lists::delete_item))
        .route("/stores", get(routes::products::stores))
        .route("/categories", get(routes::products::categories))
        .route("/products/search", get(routes::products::search))
        .route("/favorites/ids", get(routes::products::favorite_ids))
        .route("/favorites/{product_id}", axum::routing::put(routes::products::add_favorite).delete(routes::products::remove_favorite))
        .route("/ingest/runs", get(routes::ingest::runs))
        .route_layer(middleware::from_fn(expose_matched_path))
        .fallback(not_found)
        .method_not_allowed_fallback(not_found)
        .with_state(state.clone());

    api.layer(DefaultBodyLimit::max(BODY_LIMIT))
        .layer(cors(&state.config.cors_origins))
        .layer(middleware::from_fn(preflight_no_content))
        .layer(CatchPanicLayer::custom(|panic: Box<dyn std::any::Any + Send>| {
            let err = panic
                .downcast_ref::<String>()
                .map(String::as_str)
                .or_else(|| panic.downcast_ref::<&str>().copied())
                .unwrap_or("unknown panic payload");
            tracing::error!(err, "request handler panicked");
            ApiError::internal().into_response()
        }))
        .layer(middleware::from_fn(log_request))
}

fn cors(origins: &str) -> CorsLayer {
    let origin = if origins.trim() == "*" {
        AllowOrigin::mirror_request()
    } else {
        AllowOrigin::list(origins.split(',').map(str::trim).filter(|s| !s.is_empty()).filter_map(|s| HeaderValue::from_str(s).ok()))
    };
    CorsLayer::new()
        .allow_origin(origin)
        .allow_methods([Method::GET, Method::HEAD, Method::POST, Method::PATCH, Method::PUT, Method::DELETE])
        .allow_headers(AllowHeaders::mirror_request())
        .expose_headers([header::ETAG])
}

/// Answer CORS preflights with 204 like @fastify/cors (tower-http uses 200).
async fn preflight_no_content(req: Request, next: Next) -> Response {
    let preflight = req.method() == Method::OPTIONS && req.headers().contains_key(header::ACCESS_CONTROL_REQUEST_METHOD);
    let mut res = next.run(req).await;
    if preflight && res.status() == StatusCode::OK {
        *res.status_mut() = StatusCode::NO_CONTENT;
    }
    res
}

async fn not_found(method: Method, uri: axum::http::Uri) -> Response {
    let body = json!({
        "message": format!("Route {}:{} not found", method, uri.path()),
        "error": "Not Found",
        "statusCode": 404,
    });
    (StatusCode::NOT_FOUND, Json(body)).into_response()
}

/// Hands the matched route template to the request log, which runs outside the router.
async fn expose_matched_path(req: Request, next: Next) -> Response {
    let path = req.extensions().get::<MatchedPath>().cloned();
    let mut res = next.run(req).await;
    if let Some(p) = path {
        res.extensions_mut().insert(p);
    }
    res
}

/// One line per request (route template, never ids or query strings), tagged with a request id.
async fn log_request(req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let request_id = req
        .headers()
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty() && v.len() <= 64 && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
    let started = Instant::now();
    crate::logging::with_context("request_id", request_id, async move {
        let res = next.run(req).await;
        let status = res.status().as_u16();
        let duration_ms = started.elapsed().as_millis() as u64;
        let route = res.extensions().get::<MatchedPath>().map_or("unmatched", |p| p.as_str());
        if route != "/health" && !(route == PHOTO_ROUTE && status < 400) {
            if status >= 500 {
                tracing::error!(method = %method, route, status, duration_ms, "request failed");
            } else {
                tracing::info!(method = %method, route, status, duration_ms, "request handled");
            }
        }
        res
    })
    .await
}

/// The request body as JSON: `None` when empty or not declared as JSON (so validation reports
/// it), `400 invalid_json` when it does not parse.
pub struct JsonBody(pub Option<Value>);

impl<S: Send + Sync> FromRequest<S> for JsonBody {
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        let is_json = req
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.split(';').next().unwrap_or("").trim().eq_ignore_ascii_case("application/json"));
        let bytes = Bytes::from_request(req, state).await.map_err(|e| {
            if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
                ApiError::new(413, "payload_too_large")
            } else {
                ApiError::new(400, "invalid_input")
            }
        })?;
        if !is_json || bytes.is_empty() {
            return Ok(JsonBody(None));
        }
        serde_json::from_slice(&bytes).map(|v| JsonBody(Some(v))).map_err(|_| ApiError::new(400, "invalid_json"))
    }
}

/// Query string as key → first value.
pub fn query_map(raw: Option<&str>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for (k, v) in form_urlencoded::parse(raw.unwrap_or("").as_bytes()) {
        map.entry(k.into_owned()).or_insert_with(|| v.into_owned());
    }
    map
}

/// Timestamps as JavaScript's `Date.toISOString()` wrote them (milliseconds, `Z`).
pub mod iso {
    use chrono::{DateTime, Utc};
    use serde::Serializer;

    pub fn format(t: &DateTime<Utc>) -> String {
        t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
    }

    pub fn serialize<S: Serializer>(t: &DateTime<Utc>, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&format(t))
    }

    pub mod option {
        use super::*;
        pub fn serialize<S: Serializer>(t: &Option<DateTime<Utc>>, s: S) -> Result<S::Ok, S::Error> {
            match t {
                Some(t) => s.serialize_str(&format(t)),
                None => s.serialize_none(),
            }
        }
    }
}

/// A 204 No Content response.
pub fn no_content() -> Response {
    StatusCode::NO_CONTENT.into_response()
}
