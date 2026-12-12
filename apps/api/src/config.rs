use anyhow::{anyhow, bail, Context};

use crate::http::client_ip::TrustProxy;

#[derive(Clone, Debug)]
pub struct Config {
    pub port: u16,
    pub database_url: String,
    pub jwt_secret: String,
    pub google_client_ids: Vec<String>,
    /// `*` or a comma-separated list of allowed origins.
    pub cors_origins: String,
    /// Max requests per minute per IP on login/register/google/refresh (brute-force protection).
    pub auth_rate_limit: u32,
    /// When to refresh the supermarket catalogs (cron syntax), or "off".
    pub ingest_cron: String,
    pub ingest_tz: String,
    /// When to refresh only the prices of products people use (cron syntax), or "off".
    pub ingest_tracked_cron: String,
    /// Mercadona price zone (mad1, bcn1, vlc1...).
    pub mercadona_warehouse: String,
    /// Which proxies may tell us the client IP through X-Forwarded-For.
    pub trust_proxy: TrustProxy,
    pub db_pool_size: u32,
    /// Directory where recipe photos are stored.
    pub photos_dir: String,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> anyhow::Result<Self> {
        let var = |k: &str| get(k).filter(|v| !v.is_empty());
        let num = |k: &str, default: u64| -> anyhow::Result<u64> {
            match var(k) {
                None => Ok(default),
                Some(v) => v.trim().parse::<u64>().with_context(|| format!("{k} must be a number")),
            }
        };

        let database_url = var("DATABASE_URL").ok_or_else(|| anyhow!("DATABASE_URL is required"))?;
        let jwt_secret = var("JWT_SECRET").ok_or_else(|| anyhow!("JWT_SECRET is required"))?;
        if jwt_secret.encode_utf16().count() < 32 {
            bail!("JWT_SECRET must be at least 32 characters");
        }
        let auth_rate_limit = num("AUTH_RATE_LIMIT", 10)?;
        if auth_rate_limit < 1 {
            bail!("AUTH_RATE_LIMIT must be at least 1");
        }
        let db_pool_size = num("DB_POOL_SIZE", 5)?.max(1);

        Ok(Config {
            port: u16::try_from(num("PORT", 3000)?).context("PORT out of range")?,
            database_url,
            jwt_secret,
            google_client_ids: var("GOOGLE_CLIENT_IDS")
                .unwrap_or_default()
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect(),
            cors_origins: var("CORS_ORIGINS").unwrap_or_else(|| "*".into()),
            auth_rate_limit: auth_rate_limit.min(u32::MAX as u64) as u32,
            ingest_cron: var("INGEST_CRON").unwrap_or_else(|| "0 6 * * *".into()),
            ingest_tz: var("INGEST_TZ").unwrap_or_else(|| "Europe/Madrid".into()),
            ingest_tracked_cron: var("INGEST_TRACKED_CRON").unwrap_or_else(|| "off".into()),
            mercadona_warehouse: var("MERCADONA_WAREHOUSE").unwrap_or_else(|| "mad1".into()),
            trust_proxy: TrustProxy::parse(&var("TRUST_PROXY").unwrap_or_default())?,
            db_pool_size: db_pool_size.min(100) as u32,
            photos_dir: var("PHOTOS_DIR").unwrap_or_else(|| "data/photos".into()),
        })
    }
}

/// Loads `KEY=value` lines from `.env` in the working directory without overriding real env vars
/// (the Node API ran with `--env-file=.env`).
pub fn load_dotenv() {
    let Ok(text) = std::fs::read_to_string(".env") else { return };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else { continue };
        let k = k.trim().trim_start_matches("export ").trim();
        let mut v = v.trim();
        if v.len() >= 2 && ((v.starts_with('"') && v.ends_with('"')) || (v.starts_with('\'') && v.ends_with('\''))) {
            v = &v[1..v.len() - 1];
        }
        if std::env::var_os(k).is_none() {
            // Safe: called at startup before any other thread exists.
            unsafe { std::env::set_var(k, v) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn cfg(pairs: &[(&str, &str)]) -> anyhow::Result<Config> {
        let map: HashMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        Config::from_lookup(|k| map.get(k).cloned())
    }

    #[test]
    fn applies_defaults() {
        let c = cfg(&[("DATABASE_URL", "postgres://x"), ("JWT_SECRET", &"x".repeat(32))]).unwrap();
        assert_eq!(c.port, 3000);
        assert_eq!(c.auth_rate_limit, 10);
        assert_eq!(c.ingest_cron, "0 6 * * *");
        assert_eq!(c.ingest_tz, "Europe/Madrid");
        assert_eq!(c.ingest_tracked_cron, "off");
        assert_eq!(c.cors_origins, "*");
        assert_eq!(c.photos_dir, "data/photos");
        assert!(c.google_client_ids.is_empty());
    }

    #[test]
    fn rejects_a_short_jwt_secret() {
        assert!(cfg(&[("DATABASE_URL", "postgres://x"), ("JWT_SECRET", "short")]).is_err());
    }

    #[test]
    fn splits_google_client_ids() {
        let c = cfg(&[
            ("DATABASE_URL", "postgres://x"),
            ("JWT_SECRET", &"x".repeat(40)),
            ("GOOGLE_CLIENT_IDS", " a , b,,"),
        ])
        .unwrap();
        assert_eq!(c.google_client_ids, vec!["a", "b"]);
    }
}
