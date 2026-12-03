//! Fixed-window rate limiting per client IP, one counter set per route (like the per-route
//! `@fastify/rate-limit` config the TypeScript API used).

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{ConnectInfo, Request, State};
use axum::http::HeaderValue;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use super::client_ip::TrustProxy;
use crate::error::ApiError;

/// Above this many tracked IPs, expired windows are swept on insert (bounds memory).
const SWEEP_AT: usize = 10_000;

pub struct RateLimit {
    max: u32,
    window: Duration,
    trust: TrustProxy,
    hits: Mutex<HashMap<IpAddr, (Instant, u32)>>,
}

pub enum Decision {
    Allowed { remaining: u32, reset: Duration },
    Limited { reset: Duration },
}

impl RateLimit {
    pub fn per_minute(max: u32, trust: TrustProxy) -> Arc<Self> {
        Arc::new(RateLimit { max, window: Duration::from_secs(60), trust, hits: Mutex::new(HashMap::new()) })
    }

    pub fn check(&self, ip: IpAddr, now: Instant) -> Decision {
        let mut hits = self.hits.lock().unwrap_or_else(|e| e.into_inner());
        if hits.len() >= SWEEP_AT && !hits.contains_key(&ip) {
            hits.retain(|_, (start, _)| now.duration_since(*start) < self.window);
        }
        let entry = hits.entry(ip).or_insert((now, 0));
        if now.duration_since(entry.0) >= self.window {
            *entry = (now, 0);
        }
        let reset = self.window.saturating_sub(now.duration_since(entry.0));
        if entry.1 >= self.max {
            return Decision::Limited { reset };
        }
        entry.1 += 1;
        Decision::Allowed { remaining: self.max - entry.1, reset }
    }
}

pub async fn middleware(State(limit): State<Arc<RateLimit>>, req: Request, next: Next) -> Response {
    let peer = req.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip());
    let ip = limit.trust.client_ip(peer, req.headers()).unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
    let secs = |d: Duration| HeaderValue::from(d.as_secs_f64().ceil() as u64);
    match limit.check(ip, Instant::now()) {
        Decision::Limited { reset } => {
            tracing::warn!(path = req.uri().path(), "rate limit hit");
            let mut res = ApiError::new(429, "rate_limited").into_response();
            let h = res.headers_mut();
            h.insert("x-ratelimit-limit", HeaderValue::from(limit.max));
            h.insert("x-ratelimit-remaining", HeaderValue::from(0));
            h.insert("x-ratelimit-reset", secs(reset));
            h.insert("retry-after", secs(reset));
            res
        }
        Decision::Allowed { remaining, reset } => {
            let mut res = next.run(req).await;
            let h = res.headers_mut();
            h.insert("x-ratelimit-limit", HeaderValue::from(limit.max));
            h.insert("x-ratelimit-remaining", HeaderValue::from(remaining));
            h.insert("x-ratelimit-reset", secs(reset));
            res
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_each_ip_within_the_window() {
        let rl = RateLimit::per_minute(2, TrustProxy::None);
        let a: IpAddr = "1.1.1.1".parse().unwrap();
        let b: IpAddr = "2.2.2.2".parse().unwrap();
        let t0 = Instant::now();
        assert!(matches!(rl.check(a, t0), Decision::Allowed { remaining: 1, .. }));
        assert!(matches!(rl.check(a, t0), Decision::Allowed { remaining: 0, .. }));
        assert!(matches!(rl.check(a, t0), Decision::Limited { .. }));
        assert!(matches!(rl.check(b, t0), Decision::Allowed { .. }));
        assert!(matches!(rl.check(a, t0 + Duration::from_secs(61)), Decision::Allowed { remaining: 1, .. }));
    }
}
