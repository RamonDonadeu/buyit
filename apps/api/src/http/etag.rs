//! Conditional GET: a client that polls sends back the validator of what it has and gets an empty 304
//! while nothing changed. The caller checks access first; these only compare and build responses.

use axum::http::header::{CACHE_CONTROL, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use sha2::{Digest, Sha256};

use crate::db::hex;

/// Weak from the start: compressing proxies weaken strong validators anyway.
pub fn weak(hash: Sha256) -> String {
    format!("W/\"{}\"", hex(&hash.finalize()[..16]))
}

pub fn is_conditional(headers: &HeaderMap) -> bool {
    headers.contains_key(IF_NONE_MATCH)
}

/// Weak comparison, as If-None-Match asks for.
pub fn matches(headers: &HeaderMap, tag: &str) -> bool {
    let opaque = |t: &str| t.trim().trim_start_matches("W/").to_string();
    headers
        .get_all(IF_NONE_MATCH)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|t| opaque(t) == opaque(tag))
}

pub fn not_modified(tag: &str) -> Response {
    tagged(StatusCode::NOT_MODIFIED, tag)
}

/// `no-store` because the data is private and a validator alone would invite HTTP caches to keep it.
pub fn tagged(res: impl IntoResponse, tag: &str) -> Response {
    ([(ETAG, tag), (CACHE_CONTROL, "no-store")], res).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_weakly_and_accepts_lists() {
        let with = |v: &'static str| HeaderMap::from_iter([(IF_NONE_MATCH, v.parse().unwrap())]);
        assert!(matches(&with("W/\"a\""), "W/\"a\""));
        assert!(matches(&with("\"a\""), "W/\"a\""));
        assert!(matches(&with("\"b\", W/\"a\""), "W/\"a\""));
        assert!(!matches(&with("W/\"b\""), "W/\"a\""));
        assert!(!matches(&with("*"), "W/\"a\""));
        assert!(!matches(&HeaderMap::new(), "W/\"a\""));
    }
}
