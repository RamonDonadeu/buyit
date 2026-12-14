//! Needs Postgres (DATABASE_URL).

mod common;

use std::sync::Arc;

use axum::http::StatusCode;
use common::TestApp;
use listacompra_api::auth::google::{GoogleProfile, GoogleVerifier};
use serde_json::json;
use uuid::Uuid;

fn email() -> String {
    format!("{}@test.dev", Uuid::new_v4())
}

#[tokio::test]
async fn health() {
    let app = TestApp::new().await;
    let res = app.call("GET", "/health", None, None).await;
    assert_eq!((res.status, res.body), (StatusCode::OK, json!({ "ok": true })));
}

#[tokio::test]
async fn registers_logs_in_and_reads_me() {
    let app = TestApp::new().await;
    let email = email();
    let reg = app
        .call("POST", "/auth/register", None, Some(json!({ "email": email.to_uppercase(), "password": "password123", "name": " Ana " })))
        .await;
    assert_eq!(reg.status, StatusCode::CREATED);
    let keys: Vec<&str> = reg.body.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(keys, ["user", "accessToken", "refreshToken"]);
    assert_eq!(reg.body["user"]["email"], email.as_str());
    assert_eq!(reg.body["user"]["name"], "Ana");
    assert_eq!(reg.body["user"]["plan"], "free");
    assert_eq!(reg.body["user"]["avatarUrl"], serde_json::Value::Null);

    let dup = app.call("POST", "/auth/register", None, Some(json!({ "email": email, "password": "password123", "name": "B" }))).await;
    assert_eq!((dup.status, dup.body), (StatusCode::CONFLICT, json!({ "error": "email_taken" })));

    let login = app.call("POST", "/auth/login", None, Some(json!({ "email": email, "password": "password123" }))).await;
    assert_eq!(login.status, StatusCode::OK);
    let token = login.body["accessToken"].as_str().unwrap();
    let me = app.get("/me", token).await;
    assert_eq!(me.body, reg.body["user"]);

    let wrong = app.call("POST", "/auth/login", None, Some(json!({ "email": email, "password": "nope" }))).await;
    assert_eq!((wrong.status, wrong.body), (StatusCode::UNAUTHORIZED, json!({ "error": "invalid_credentials" })));
    let unknown = app.call("POST", "/auth/login", None, Some(json!({ "email": "x-".to_string() + &email, "password": "nope" }))).await;
    assert_eq!(unknown.status, StatusCode::UNAUTHORIZED);

    assert_eq!(app.get("/me", "garbage").await.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn validates_register_input() {
    let app = TestApp::new().await;
    for body in [
        json!({ "email": "nope", "password": "password123", "name": "A" }),
        json!({ "email": email(), "password": "short", "name": "A" }),
        json!({ "email": email(), "password": "password123", "name": "   " }),
        json!({ "email": email(), "password": "password123" }),
    ] {
        let res = app.call("POST", "/auth/register", None, Some(body)).await;
        assert_eq!(res.status, StatusCode::BAD_REQUEST);
        assert_eq!(res.body["error"], "invalid_input");
        assert!(res.body["issues"].is_array());
    }
    let no_body = app.call("POST", "/auth/register", None, None).await;
    assert_eq!(no_body.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn refresh_tokens_are_single_use_and_logout_revokes_them() {
    let app = TestApp::new().await;
    let reg = app
        .call("POST", "/auth/register", None, Some(json!({ "email": email(), "password": "password123", "name": "R" })))
        .await
        .body;
    let first = reg["refreshToken"].as_str().unwrap();
    let rotated = app.call("POST", "/auth/refresh", None, Some(json!({ "refreshToken": first }))).await;
    assert_eq!(rotated.status, StatusCode::OK);
    let second = rotated.body["refreshToken"].as_str().unwrap();
    assert_ne!(first, second);
    assert_eq!(app.get("/me", rotated.body["accessToken"].as_str().unwrap()).await.status, StatusCode::OK);

    // The client may never have received the rotation's answer: the old token works for a short while.
    let retried = app.call("POST", "/auth/refresh", None, Some(json!({ "refreshToken": first }))).await;
    assert_eq!(retried.status, StatusCode::OK);
    assert_ne!(retried.body["refreshToken"], json!(second));

    sqlx::query("update refresh_tokens set replaced_at = now() - interval '2 minutes' where token_hash = $1")
        .bind(listacompra_api::auth::tokens::hash_token(first))
        .execute(&app.db)
        .await
        .unwrap();
    let reused = app.call("POST", "/auth/refresh", None, Some(json!({ "refreshToken": first }))).await;
    assert_eq!((reused.status, reused.body), (StatusCode::UNAUTHORIZED, json!({ "error": "invalid_token" })));

    let out = app.call("POST", "/auth/logout", None, Some(json!({ "refreshToken": second }))).await;
    assert_eq!(out.status, StatusCode::NO_CONTENT);
    let after = app.call("POST", "/auth/refresh", None, Some(json!({ "refreshToken": second }))).await;
    assert_eq!(after.status, StatusCode::UNAUTHORIZED);

    // An expired token is rejected (and stays revoked).
    let third = app
        .call("POST", "/auth/login", None, Some(json!({ "email": reg["user"]["email"], "password": "password123" })))
        .await
        .body["refreshToken"]
        .as_str()
        .unwrap()
        .to_string();
    sqlx::query("update refresh_tokens set expires_at = now() - interval '1 minute' where token_hash = $1")
        .bind(listacompra_api::auth::tokens::hash_token(&third))
        .execute(&app.db)
        .await
        .unwrap();
    let expired = app.call("POST", "/auth/refresh", None, Some(json!({ "refreshToken": third }))).await;
    assert_eq!(expired.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn rate_limits_credential_routes_per_ip() {
    let app = TestApp::with(&[("AUTH_RATE_LIMIT", "2"), ("TRUST_PROXY", "1")], None).await;
    let login = |ip: &'static str| {
        let app = &app;
        async move {
            app.request(
                "POST",
                "/auth/login",
                &[("content-type", "application/json"), ("x-forwarded-for", ip)],
                Some(r#"{"email":"nobody@test.dev","password":"x"}"#),
            )
            .await
        }
    };
    // Without a socket peer (in-process requests) the proxy chain cannot be trusted, so every
    // request counts against the same fallback address.
    assert_eq!(login("1.1.1.1").await.status, StatusCode::UNAUTHORIZED);
    let second = login("2.2.2.2").await;
    assert_eq!(second.status, StatusCode::UNAUTHORIZED);
    assert_eq!(second.headers.get("x-ratelimit-remaining").unwrap(), "0");
    let limited = login("3.3.3.3").await;
    assert_eq!((limited.status, limited.body.clone()), (StatusCode::TOO_MANY_REQUESTS, json!({ "error": "rate_limited" })));
    assert!(limited.headers.get("retry-after").is_some());
    // Other routes are not limited.
    let reg = app.call("POST", "/auth/register", None, Some(json!({ "email": email(), "password": "password123", "name": "L" }))).await;
    assert_eq!(reg.status, StatusCode::CREATED);
}

#[tokio::test]
async fn signs_in_with_google_and_links_existing_accounts() {
    let sub = Uuid::new_v4().to_string();
    let mail = email();
    let (s, m) = (sub.clone(), mail.clone());
    let verifier: GoogleVerifier = Arc::new(move |token: String| {
        let (s, m) = (s.clone(), m.clone());
        Box::pin(async move {
            (token == "valid-google-token").then(|| GoogleProfile {
                sub: s,
                email: m.to_uppercase(),
                name: "Gina".into(),
                picture: Some("https://pic".into()),
            })
        })
    });
    let app = TestApp::with(&[], Some(verifier)).await;

    // An existing password account with the same email gets linked.
    let reg = app.call("POST", "/auth/register", None, Some(json!({ "email": mail, "password": "password123", "name": "Local" }))).await;
    let g = app.call("POST", "/auth/google", None, Some(json!({ "idToken": "valid-google-token" }))).await;
    assert_eq!(g.status, StatusCode::OK);
    assert_eq!(g.body["user"]["id"], reg.body["user"]["id"]);
    assert_eq!(g.body["user"]["name"], "Local");
    assert_eq!(g.body["user"]["avatarUrl"], "https://pic");

    let again = app.call("POST", "/auth/google", None, Some(json!({ "idToken": "valid-google-token" }))).await;
    assert_eq!(again.body["user"]["id"], reg.body["user"]["id"]);

    let bad = app.call("POST", "/auth/google", None, Some(json!({ "idToken": "forged-token-123" }))).await;
    assert_eq!((bad.status, bad.body), (StatusCode::UNAUTHORIZED, json!({ "error": "invalid_token" })));

    // A Google-only account cannot log in with a password.
    let sub2 = Uuid::new_v4().to_string();
    let mail2 = email();
    let (s2, m2) = (sub2.clone(), mail2.clone());
    let only_google: GoogleVerifier = Arc::new(move |_| {
        let (s, m) = (s2.clone(), m2.clone());
        Box::pin(async move { Some(GoogleProfile { sub: s, email: m, name: "G".into(), picture: None }) })
    });
    let app2 = TestApp::with(&[], Some(only_google)).await;
    let created = app2.call("POST", "/auth/google", None, Some(json!({ "idToken": "anything-long" }))).await;
    assert_eq!(created.body["user"]["email"], mail2.as_str());
    let pw = app2.call("POST", "/auth/login", None, Some(json!({ "email": mail2, "password": "password123" }))).await;
    assert_eq!((pw.status, pw.body), (StatusCode::BAD_REQUEST, json!({ "error": "use_google" })));
}

#[tokio::test]
async fn unknown_routes_answer_like_fastify() {
    let app = TestApp::new().await;
    let res = app.call("GET", "/nope", None, None).await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    assert_eq!(res.body, json!({ "message": "Route GET:/nope not found", "error": "Not Found", "statusCode": 404 }));
    assert_eq!(app.call("PUT", "/lists", None, None).await.status, StatusCode::NOT_FOUND);
}
