//! The real client IP behind reverse proxies, for rate limiting.
//!
//! `X-Forwarded-For` is only believed as far as `TRUST_PROXY` allows: the chain is read from the
//! right (the address that connected to us, then what each trusted proxy says it saw) and the
//! first hop that is not trusted is the client. Whatever a client writes into the header itself
//! ends up to the left of that and is ignored, so the result cannot be spoofed.

use std::net::IpAddr;

use anyhow::{bail, Context};
use axum::http::HeaderMap;
use ipnet::IpNet;

#[derive(Clone, Debug, Default, PartialEq)]
pub enum TrustProxy {
    /// Use the socket peer address (no proxy in front).
    #[default]
    None,
    /// Exactly this many proxies in front of the API (e.g. 2 for Traefik → nginx → API).
    Hops(usize),
    /// Proxies whose addresses fall in these networks are trusted, however many there are.
    Networks(Vec<IpNet>),
}

impl TrustProxy {
    /// `""`/`false`/`0` → none; a number → that many hops; otherwise comma-separated IPs/CIDRs.
    pub fn parse(raw: &str) -> anyhow::Result<Self> {
        let raw = raw.trim();
        match raw {
            "" | "false" | "0" => return Ok(TrustProxy::None),
            "true" => bail!("TRUST_PROXY=true would trust any client; use a hop count or the proxies' CIDRs"),
            _ => {}
        }
        if let Ok(n) = raw.parse::<usize>() {
            return Ok(TrustProxy::Hops(n));
        }
        let nets = raw
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                s.parse::<IpNet>()
                    .or_else(|_| s.parse::<IpAddr>().map(IpNet::from))
                    .with_context(|| format!("TRUST_PROXY: invalid address or network {s:?}"))
            })
            .collect::<anyhow::Result<Vec<_>>>()?;
        Ok(TrustProxy::Networks(nets))
    }

    pub fn client_ip(&self, peer: Option<IpAddr>, headers: &HeaderMap) -> Option<IpAddr> {
        let peer = peer.map(|p| p.to_canonical());
        if *self == TrustProxy::None {
            return peer;
        }
        let forwarded: Vec<&str> = headers
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();

        let mut current = peer?;
        for (hops, entry) in forwarded.iter().rev().enumerate() {
            let trusted = match self {
                TrustProxy::None => false,
                TrustProxy::Hops(n) => hops < *n,
                TrustProxy::Networks(nets) => nets.iter().any(|n| n.contains(&current)),
            };
            if !trusted {
                break;
            }
            let Some(next) = parse_forwarded(entry) else { break };
            current = next;
        }
        Some(current)
    }
}

fn parse_forwarded(s: &str) -> Option<IpAddr> {
    if let Ok(ip) = s.parse::<IpAddr>() {
        return Some(ip.to_canonical());
    }
    // "1.2.3.4:5678" or "[::1]:5678"
    s.parse::<std::net::SocketAddr>().ok().map(|a| a.ip().to_canonical())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn headers(xff: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-for", HeaderValue::from_str(xff).unwrap());
        h
    }
    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn ignores_the_header_without_trusted_proxies() {
        let t = TrustProxy::parse("").unwrap();
        assert_eq!(t.client_ip(Some(ip("9.9.9.9")), &headers("1.1.1.1")), Some(ip("9.9.9.9")));
    }

    #[test]
    fn counts_hops_from_the_right() {
        // client 8.8.8.8 → Traefik 172.18.0.2 → nginx 172.18.0.3 → API
        let t = TrustProxy::parse("2").unwrap();
        let h = headers("8.8.8.8, 172.18.0.2");
        assert_eq!(t.client_ip(Some(ip("172.18.0.3")), &h), Some(ip("8.8.8.8")));
        // A client-supplied header lands on the left and is ignored.
        let spoofed = headers("6.6.6.6, 8.8.8.8, 172.18.0.2");
        assert_eq!(t.client_ip(Some(ip("172.18.0.3")), &spoofed), Some(ip("8.8.8.8")));
    }

    #[test]
    fn trusts_proxies_by_network() {
        let t = TrustProxy::parse("172.16.0.0/12, 10.0.0.0/8").unwrap();
        let h = headers("6.6.6.6, 8.8.8.8, 172.18.0.2");
        assert_eq!(t.client_ip(Some(ip("172.18.0.3")), &h), Some(ip("8.8.8.8")));
        // A direct connection from outside is never rewritten by its own header.
        assert_eq!(t.client_ip(Some(ip("8.8.8.8")), &headers("1.2.3.4")), Some(ip("8.8.8.8")));
    }

    #[test]
    fn rejects_trusting_everyone() {
        assert!(TrustProxy::parse("true").is_err());
        assert!(TrustProxy::parse("nope").is_err());
    }
}
