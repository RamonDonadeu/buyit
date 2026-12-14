use base64::Engine;
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const ACCESS_TTL_SECS: i64 = 15 * 60;
pub const REFRESH_TTL_DAYS: i64 = 60;
/// How long a rotated refresh token is still accepted (see `AuthService::refresh`).
pub const REFRESH_REUSE_GRACE_SECS: i64 = 60;

#[derive(Serialize, Deserialize)]
struct Claims {
    sub: String,
    iat: i64,
    exp: i64,
}

pub fn sign_access_token(user_id: &str, secret: &str) -> String {
    let now = chrono::Utc::now().timestamp();
    let claims = Claims { sub: user_id.to_string(), iat: now, exp: now + ACCESS_TTL_SECS };
    jsonwebtoken::encode(&Header::new(Algorithm::HS256), &claims, &EncodingKey::from_secret(secret.as_bytes()))
        .expect("HS256 signing cannot fail")
}

/// The user id (`sub`) of a valid, unexpired HS256 access token.
pub fn verify_access_token(token: &str, secret: &str) -> Option<String> {
    let mut v = Validation::new(Algorithm::HS256);
    v.leeway = 0;
    v.validate_aud = false;
    v.set_required_spec_claims(&["exp", "sub"]);
    jsonwebtoken::decode::<Claims>(token, &DecodingKey::from_secret(secret.as_bytes()), &v)
        .ok()
        .map(|d| d.claims.sub)
}

/// Opaque refresh token: the raw value goes to the client, only its hash is stored.
pub fn new_refresh_token() -> (String, String) {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let token = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
    let hash = hash_token(&token);
    (token, hash)
}

pub fn hash_token(token: &str) -> String {
    crate::db::hex(&Sha256::digest(token.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";

    #[test]
    fn access_token_round_trips_the_user_id() {
        let t = sign_access_token("user-1", SECRET);
        assert_eq!(verify_access_token(&t, SECRET).as_deref(), Some("user-1"));
    }

    #[test]
    fn rejects_a_token_signed_with_another_secret() {
        let t = sign_access_token("user-1", SECRET);
        assert_eq!(verify_access_token(&t, &"y".repeat(40)), None);
    }

    #[test]
    fn rejects_an_expired_token() {
        let claims = Claims { sub: "u".into(), iat: 1, exp: 2 };
        let t = jsonwebtoken::encode(&Header::default(), &claims, &EncodingKey::from_secret(SECRET.as_bytes())).unwrap();
        assert_eq!(verify_access_token(&t, SECRET), None);
    }

    #[test]
    fn accepts_a_token_issued_by_the_node_api() {
        // Signed by jose (`new SignJWT({}).setProtectedHeader({ alg: 'HS256' })...`): no "typ" header.
        let header = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(br#"{"alg":"HS256"}"#);
        let exp = chrono::Utc::now().timestamp() + 600;
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(format!(r#"{{"sub":"user-9","iat":{},"exp":{exp}}}"#, exp - 900));
        let signing_input = format!("{header}.{payload}");
        let sig = jsonwebtoken::crypto::sign(signing_input.as_bytes(), &EncodingKey::from_secret(SECRET.as_bytes()), Algorithm::HS256).unwrap();
        let token = format!("{signing_input}.{sig}");
        assert_eq!(verify_access_token(&token, SECRET).as_deref(), Some("user-9"));
    }

    #[test]
    fn refresh_token_stores_only_a_matching_hash() {
        let (token, hash) = new_refresh_token();
        assert_eq!(hash, hash_token(&token));
        assert!(!hash.contains(&token));
        assert_eq!(token.len(), 43);
    }
}
