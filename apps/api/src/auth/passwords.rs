use argon2::password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;

/// argon2id, 19 MiB, 2 passes, 1 lane: the same as `@node-rs/argon2`'s defaults, so new hashes look
/// like the ones the Node API wrote. Verification reads the parameters from each hash.
fn hasher() -> Argon2<'static> {
    Argon2::default()
}

fn hash_blocking(password: &str) -> String {
    let salt = SaltString::generate(&mut OsRng);
    hasher().hash_password(password.as_bytes(), &salt).expect("argon2 hashing cannot fail").to_string()
}

fn verify_blocking(hashed: &str, password: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hashed) else { return false };
    Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok()
}

/// Hashing is CPU-bound: run it off the async workers.
pub async fn hash_password(password: &str) -> String {
    let password = password.to_string();
    tokio::task::spawn_blocking(move || hash_blocking(&password)).await.expect("hash task panicked")
}

pub async fn verify_password(hashed: &str, password: &str) -> bool {
    let (hashed, password) = (hashed.to_string(), password.to_string());
    tokio::task::spawn_blocking(move || verify_blocking(&hashed, &password)).await.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn verifies_correct_and_rejects_wrong_passwords() {
        let h = hash_password("correct horse").await;
        assert!(h.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"));
        assert!(verify_password(&h, "correct horse").await);
        assert!(!verify_password(&h, "wrong").await);
        assert!(!verify_password("not a hash", "x").await);
    }

    #[test]
    fn verifies_a_hash_written_by_the_node_api() {
        // `await hash('password123')` with @node-rs/argon2 2.x defaults.
        let node = "$argon2id$v=19$m=19456,t=2,p=1$dDla5fiDYIsCPvXdYJA3kw$SUcjQhJFALQnQnRirFWYHzWXwJZ1wotEu+6ajaKY2RE";
        assert!(verify_blocking(node, "password123"));
        assert!(!verify_blocking(node, "password124"));
    }

}
