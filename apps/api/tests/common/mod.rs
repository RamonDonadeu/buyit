//! Integration test helpers: the real router against the Postgres in DATABASE_URL (default: the
//! local docker-compose database), driven in-process.
#![allow(dead_code)]

use axum::body::Body;
use axum::http::{HeaderMap, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use listacompra_api::auth::google::GoogleVerifier;
use listacompra_api::config::Config;
use listacompra_api::db;
use listacompra_api::http::{router, AppState};
use serde_json::Value;
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

pub fn database_url() -> String {
    std::env::var("DATABASE_URL").unwrap_or_else(|_| "postgres://listacompra:listacompra@localhost:5432/listacompra".into())
}

/// A scratch directory shared by one test binary.
pub fn photos_dir() -> String {
    std::env::temp_dir().join(format!("photos-{}", std::process::id())).to_string_lossy().into_owned()
}

pub async fn pool() -> PgPool {
    let pool = db::connect(&database_url(), 5).await.expect("test database reachable (see DATABASE_URL)");
    db::migrate(&pool).await.expect("migrations");
    pool
}

pub fn config(extra: &[(&str, &str)]) -> Config {
    let url = database_url();
    let mut vars: Vec<(String, String)> = vec![
        ("DATABASE_URL".into(), url),
        ("JWT_SECRET".into(), "test-secret-test-secret-test-secret-123".into()),
        ("AUTH_RATE_LIMIT".into(), "1000".into()),
        ("PHOTOS_DIR".into(), photos_dir()),
    ];
    vars.extend(extra.iter().map(|(k, v)| (k.to_string(), v.to_string())));
    Config::from_lookup(|k| vars.iter().rev().find(|(n, _)| n == k).map(|(_, v)| v.clone())).unwrap()
}

pub struct TestApp {
    pub router: Router,
    pub db: PgPool,
}

pub struct Res {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub body: Value,
}

impl Res {
    pub fn json(&self) -> &Value {
        &self.body
    }
}

impl TestApp {
    pub async fn new() -> Self {
        Self::with(&[], None).await
    }

    pub async fn with(extra: &[(&str, &str)], google: Option<GoogleVerifier>) -> Self {
        let db = pool().await;
        let router = router(AppState::new(config(extra), db.clone(), google));
        TestApp { router, db }
    }

    pub async fn request(&self, method: &str, uri: &str, headers: &[(&str, &str)], body: Option<&str>) -> Res {
        let mut req = Request::builder().method(Method::from_bytes(method.as_bytes()).unwrap()).uri(uri);
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        let req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
        let res = self.router.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap_or(Value::Null) };
        Res { status, headers, body }
    }

    /// A request with a binary body, returning the response body as it came.
    pub async fn bytes(&self, method: &str, uri: &str, auth: Option<&str>, body: Vec<u8>) -> (StatusCode, HeaderMap, Vec<u8>) {
        let mut req = Request::builder().method(Method::from_bytes(method.as_bytes()).unwrap()).uri(uri);
        if let Some(token) = auth {
            req = req.header("authorization", format!("Bearer {token}"));
        }
        if !body.is_empty() {
            req = req.header("content-type", "image/jpeg");
        }
        let res = self.router.clone().oneshot(req.body(Body::from(body)).unwrap()).await.unwrap();
        let (status, headers) = (res.status(), res.headers().clone());
        (status, headers, res.into_body().collect().await.unwrap().to_bytes().to_vec())
    }

    /// Request with an optional bearer token and an optional JSON payload.
    pub async fn call(&self, method: &str, uri: &str, auth: Option<&str>, payload: Option<Value>) -> Res {
        let bearer = auth.map(|t| format!("Bearer {t}"));
        let mut headers: Vec<(&str, &str)> = vec![];
        if let Some(b) = &bearer {
            headers.push(("authorization", b));
        }
        let body = payload.map(|p| p.to_string());
        if body.is_some() {
            headers.push(("content-type", "application/json"));
        }
        self.request(method, uri, &headers, body.as_deref()).await
    }

    pub async fn get(&self, uri: &str, auth: &str) -> Res {
        self.call("GET", uri, Some(auth), None).await
    }

    /// Registers a fresh user and returns its access token.
    pub async fn signup(&self, name: &str) -> String {
        let res = self
            .call(
                "POST",
                "/auth/register",
                None,
                Some(serde_json::json!({ "email": format!("{}@test.dev", Uuid::new_v4()), "password": "password123", "name": name })),
            )
            .await;
        assert_eq!(res.status, StatusCode::CREATED, "{:?}", res.body);
        res.body["accessToken"].as_str().unwrap().to_string()
    }
}
