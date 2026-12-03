//! Google ID token verification (what `google-auth-library`'s `verifyIdToken` did): RS256
//! signature against Google's published keys, audience in GOOGLE_CLIENT_IDS, Google as issuer,
//! not expired (5 min clock skew), and a verified email.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::RwLock;

const CERTS_URL: &str = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS: [&str; 2] = ["accounts.google.com", "https://accounts.google.com"];
const CLOCK_SKEW_SECS: u64 = 300;
const MAX_TOKEN_LIFETIME_SECS: i64 = 86_400;

#[derive(Clone, Debug, PartialEq)]
pub struct GoogleProfile {
    pub sub: String,
    pub email: String,
    pub name: String,
    pub picture: Option<String>,
}

pub type BoxFut<T> = Pin<Box<dyn Future<Output = T> + Send>>;
/// Verifies an ID token; `None` when it is not a valid Google sign-in for this app.
pub type GoogleVerifier = Arc<dyn Fn(String) -> BoxFut<Option<GoogleProfile>> + Send + Sync>;

#[derive(Deserialize)]
struct Jwks {
    keys: Vec<Jwk>,
}

#[derive(Deserialize)]
struct Jwk {
    kid: String,
    n: String,
    e: String,
}

struct KeyCache {
    keys: HashMap<String, DecodingKey>,
    expires: Instant,
}

struct Verifier {
    client_ids: Vec<String>,
    http: reqwest::Client,
    cache: RwLock<Option<KeyCache>>,
}

pub fn google_verifier(client_ids: Vec<String>) -> GoogleVerifier {
    let v = Arc::new(Verifier {
        client_ids,
        http: reqwest::Client::builder().timeout(Duration::from_secs(10)).build().expect("http client"),
        cache: RwLock::new(None),
    });
    Arc::new(move |token| {
        let v = v.clone();
        Box::pin(async move { v.verify(&token).await })
    })
}

impl Verifier {
    async fn verify(&self, token: &str) -> Option<GoogleProfile> {
        if self.client_ids.is_empty() {
            return None;
        }
        let kid = jsonwebtoken::decode_header(token).ok()?.kid?;
        let key = self.key(&kid).await?;
        let mut v = Validation::new(Algorithm::RS256);
        v.leeway = CLOCK_SKEW_SECS;
        v.set_audience(&self.client_ids);
        v.set_issuer(&ISSUERS);
        v.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
        let claims = jsonwebtoken::decode::<Value>(token, &key, &v).ok()?.claims;
        profile_from_claims(&claims)
    }

    async fn key(&self, kid: &str) -> Option<DecodingKey> {
        if let Some(c) = self.cache.read().await.as_ref()
            && c.expires > Instant::now()
            && let Some(k) = c.keys.get(kid)
        {
            return Some(k.clone());
        }
        let fresh = match self.fetch_keys().await {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(err = %e, "google certificate fetch failed");
                return None;
            }
        };
        let key = fresh.keys.get(kid).cloned();
        *self.cache.write().await = Some(fresh);
        key
    }

    async fn fetch_keys(&self) -> anyhow::Result<KeyCache> {
        let res = self.http.get(CERTS_URL).send().await?.error_for_status()?;
        let max_age = res
            .headers()
            .get("cache-control")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(',').find_map(|p| p.trim().strip_prefix("max-age=")?.parse::<u64>().ok()))
            .unwrap_or(3600);
        let jwks: Jwks = serde_json::from_slice(&res.bytes().await?)?;
        let keys = jwks
            .keys
            .into_iter()
            .filter_map(|k| Some((k.kid, DecodingKey::from_rsa_components(&k.n, &k.e).ok()?)))
            .collect();
        Ok(KeyCache { keys, expires: Instant::now() + Duration::from_secs(max_age) })
    }
}

fn profile_from_claims(c: &Value) -> Option<GoogleProfile> {
    let (iat, exp) = (c.get("iat").and_then(Value::as_i64), c.get("exp").and_then(Value::as_i64));
    if let (Some(iat), Some(exp)) = (iat, exp) {
        let now = chrono::Utc::now().timestamp();
        if exp - iat > MAX_TOKEN_LIFETIME_SECS || now + (CLOCK_SKEW_SECS as i64) < iat {
            return None;
        }
    }
    let verified = match c.get("email_verified") {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s == "true",
        _ => false,
    };
    let sub = c.get("sub").and_then(Value::as_str).filter(|s| !s.is_empty())?;
    let email = c.get("email").and_then(Value::as_str).filter(|s| !s.is_empty())?;
    if !verified {
        return None;
    }
    let name = c
        .get("name")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| email.split('@').next().unwrap_or_default().to_string());
    Some(GoogleProfile {
        sub: sub.to_string(),
        email: email.to_string(),
        name,
        picture: c.get("picture").and_then(Value::as_str).map(str::to_string),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn builds_a_profile_from_verified_claims() {
        let p = profile_from_claims(&json!({ "sub": "1", "email": "ana@gmail.com", "email_verified": true })).unwrap();
        assert_eq!(p.name, "ana");
        assert_eq!(p.picture, None);
        assert!(profile_from_claims(&json!({ "sub": "1", "email": "a@b.c", "email_verified": false })).is_none());
        assert!(profile_from_claims(&json!({ "sub": "1", "email": "a@b.c", "email_verified": "true" })).is_some());
        assert!(profile_from_claims(&json!({ "email": "a@b.c", "email_verified": true })).is_none());
    }

    #[tokio::test]
    async fn rejects_everything_without_client_ids() {
        let v = google_verifier(vec![]);
        assert!(v("a.b.c".into()).await.is_none());
    }
}
