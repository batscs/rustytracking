//! Brute-force and DoS protection for `POST /api/auth/login`.
//!
//! Three layers work together without allowing an attacker to lock out a legitimate admin:
//! 1. Per-(IP, user) and per-IP fixed windows (15 min): blocks single-source guessing
//!    after 5 tries on one account or 10 tries across accounts. IPv6 addresses are
//!    grouped by `/64` prefix so rotating interface IDs within one allocation does not help.
//! 2. Per-username short burst window (60 s): caps distributed multi-IP attacks to at most
//!    8 failed guesses per minute globally, without ever causing a 15-minute lockout.
//!    IPs that have previously signed in to that account bypass this global burst cap.
//! 3. Bounded concurrency + bounded memory: at most 4 password hashes run at once, and the
//!    tracking table never grows past `MAX_KEYS` even under a random-key flood.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tokio::sync::{Semaphore, SemaphorePermit};

const IP_WINDOW: Duration = Duration::from_secs(15 * 60);
const USER_WINDOW: Duration = Duration::from_secs(60);
const KNOWN_GOOD_TTL: Duration = Duration::from_secs(30 * 24 * 3600);

const MAX_PER_IP_USER: u32 = 5;
const MAX_PER_IP: u32 = 10;
const MAX_PER_USER_BURST: u32 = 8;

const MAX_KEYS: usize = 10_000;
const MAX_KNOWN_GOOD: usize = 256;
const MAX_CONCURRENT_VERIFY: usize = 4;

#[derive(Clone, Copy)]
struct Entry {
    fails: u32,
    since: Instant,
    window: Duration,
}

struct State {
    entries: HashMap<String, Entry>,
    known_good: HashMap<(String, String), Instant>,
}

pub struct LoginGuard {
    state: Mutex<State>,
    verify_slots: Semaphore,
}

impl Default for LoginGuard {
    fn default() -> Self {
        Self {
            state: Mutex::new(State {
                entries: HashMap::new(),
                known_good: HashMap::new(),
            }),
            verify_slots: Semaphore::new(MAX_CONCURRENT_VERIFY),
        }
    }
}

/// Normalizes an IP into a rate-limit bucket: IPv4 `/32` or IPv6 `/64` (except loopback).
pub fn ip_bucket(raw: &str) -> String {
    let trimmed = raw.trim();
    let Ok(ip) = trimmed.parse::<IpAddr>() else {
        return trimmed.chars().take(64).collect();
    };
    match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return v4.to_string();
            }
            if v6.is_loopback() {
                return "::1".into();
            }
            let s = v6.segments();
            format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
        }
    }
}

fn norm_user(username: &str) -> String {
    username.trim().to_lowercase().chars().take(128).collect()
}

fn ip_only_key(bucket: &str) -> String {
    format!("ip:{bucket}")
}

fn ip_user_key(bucket: &str, user: &str) -> String {
    format!("ipu:{bucket}|{user}")
}

fn user_burst_key(user: &str) -> String {
    format!("usr:{user}")
}

fn bump(entries: &mut HashMap<String, Entry>, key: String, window: Duration, now: Instant) {
    if !entries.contains_key(&key) && entries.len() >= MAX_KEYS {
        entries.retain(|_, e| now.saturating_duration_since(e.since) < e.window);
        if entries.len() >= MAX_KEYS {
            // Still full under an active flood: drop a single-hit probe or the oldest bucket.
            let victim = entries
                .iter()
                .find(|(_, e)| e.fails <= 1)
                .or_else(|| entries.iter().min_by_key(|(_, e)| e.since))
                .map(|(k, _)| k.clone());
            if let Some(k) = victim {
                entries.remove(&k);
            }
        }
    }
    let e = entries.entry(key).or_insert(Entry { fails: 0, since: now, window });
    if now.saturating_duration_since(e.since) >= e.window {
        *e = Entry { fails: 0, since: now, window };
    }
    e.fails = e.fails.saturating_add(1);
}

impl LoginGuard {
    /// Bounds concurrent password hashing so a login flood cannot starve worker threads.
    pub async fn acquire_verify(&self) -> Result<SemaphorePermit<'_>, u64> {
        tokio::time::timeout(Duration::from_secs(2), self.verify_slots.acquire())
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or(2)
    }

    /// Seconds until the next attempt is allowed, or `None` if allowed right now.
    pub fn blocked(&self, ip: &str, username: &str) -> Option<u64> {
        self.blocked_at(ip, username, Instant::now())
    }

    pub fn failed(&self, ip: &str, username: &str) {
        self.failed_at(ip, username, Instant::now());
    }

    pub fn succeeded(&self, ip: &str, username: &str) {
        self.succeeded_at(ip, username, Instant::now());
    }

    fn blocked_at(&self, ip: &str, username: &str, now: Instant) -> Option<u64> {
        let bucket = ip_bucket(ip);
        let user = norm_user(username);
        let st = self.state.lock().unwrap();

        let check = |key: &str, max: u32| -> Option<u64> {
            let e = st.entries.get(key)?;
            let left = e.window.saturating_sub(now.saturating_duration_since(e.since));
            (e.fails >= max && !left.is_zero()).then(|| left.as_secs().max(1))
        };

        let mut wait = check(&ip_only_key(&bucket), MAX_PER_IP);
        if !user.is_empty() {
            wait = wait.max(check(&ip_user_key(&bucket, &user), MAX_PER_IP_USER));

            let trusted = !bucket.is_empty()
                && st
                    .known_good
                    .get(&(bucket, user.clone()))
                    .is_some_and(|t| now.saturating_duration_since(*t) < KNOWN_GOOD_TTL);
            if !trusted {
                wait = wait.max(check(&user_burst_key(&user), MAX_PER_USER_BURST));
            }
        }
        wait
    }

    fn failed_at(&self, ip: &str, username: &str, now: Instant) {
        let bucket = ip_bucket(ip);
        let user = norm_user(username);
        let mut st = self.state.lock().unwrap();
        if !bucket.is_empty() {
            bump(&mut st.entries, ip_only_key(&bucket), IP_WINDOW, now);
        }
        if !user.is_empty() {
            if !bucket.is_empty() {
                bump(&mut st.entries, ip_user_key(&bucket, &user), IP_WINDOW, now);
            }
            bump(&mut st.entries, user_burst_key(&user), USER_WINDOW, now);
        }
    }

    fn succeeded_at(&self, ip: &str, username: &str, now: Instant) {
        let bucket = ip_bucket(ip);
        let user = norm_user(username);
        let mut st = self.state.lock().unwrap();
        st.entries.remove(&ip_only_key(&bucket));
        st.entries.remove(&ip_user_key(&bucket, &user));
        // Intentionally keep `usr:<user>` so an admin login does not reset an ongoing distributed attack.
        if !bucket.is_empty() && !user.is_empty() {
            if st.known_good.len() >= MAX_KNOWN_GOOD {
                st.known_good.retain(|_, t| now.saturating_duration_since(*t) < KNOWN_GOOD_TTL);
                if st.known_good.len() >= MAX_KNOWN_GOOD
                    && let Some(oldest) = st.known_good.iter().min_by_key(|(_, t)| *t).map(|(k, _)| k.clone())
                {
                    st.known_good.remove(&oldest);
                }
            }
            st.known_good.insert((bucket, user), now);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_ip_and_ip_user_after_limits() {
        let g = LoginGuard::default();
        let t0 = Instant::now();
        // 5 failures on one user from one IP blocks that (IP, user) pair,
        // while a different IP is still allowed.
        for _ in 0..MAX_PER_IP_USER {
            assert!(g.blocked_at("1.2.3.4", "admin", t0).is_none());
            g.failed_at("1.2.3.4", "admin", t0);
        }
        assert!(g.blocked_at("1.2.3.4", "admin", t0).is_some());
        assert!(g.blocked_at("5.6.7.8", "admin", t0).is_none());
        assert!(g.blocked_at("1.2.3.4", "admin", t0 + IP_WINDOW).is_none());

        // 10 failures across distinct usernames blocks the IP altogether.
        for i in 0..MAX_PER_IP {
            g.failed_at("9.9.9.9", &format!("u{i}"), t0);
        }
        assert!(g.blocked_at("9.9.9.9", "anyone", t0).is_some());
    }

    #[test]
    fn groups_ipv6_by_64_subnet() {
        let g = LoginGuard::default();
        let t0 = Instant::now();
        for i in 0..MAX_PER_IP_USER {
            g.failed_at(&format!("2001:db8:abcd:1234::{i:x}"), "admin", t0);
        }
        assert!(g.blocked_at("2001:db8:abcd:1234:ffff:ffff:ffff:ffff", "admin", t0).is_some());
        assert!(g.blocked_at("2001:db8:abcd:5678::1", "admin", t0).is_none());
    }

    #[test]
    fn distributed_attack_cannot_lock_out_known_admin_ip_and_recovers_in_60s() {
        let g = LoginGuard::default();
        let t0 = Instant::now();
        // Admin signed in once from their office IP.
        g.succeeded_at("84.150.10.20", "admin", t0);

        // Botnet sends failures from many distinct IPs.
        for i in 0..MAX_PER_USER_BURST {
            g.failed_at(&format!("10.0.0.{i}"), "Admin", t0);
        }
        // Unknown IPs are throttled for at most 60s ...
        let wait = g.blocked_at("10.0.1.99", "admin", t0).expect("unknown IP throttled");
        assert!(wait <= USER_WINDOW.as_secs());
        // ... while the admin's known IP is NOT locked out!
        assert!(g.blocked_at("84.150.10.20", "admin", t0).is_none());
        // And after 60s even a brand-new IP for the admin works again.
        assert!(g.blocked_at("10.0.1.99", "admin", t0 + USER_WINDOW).is_none());
    }

    #[test]
    fn caps_memory_under_random_flood() {
        let g = LoginGuard::default();
        let t0 = Instant::now();
        for i in 0..(MAX_KEYS + 500) {
            g.failed_at(&format!("203.0.{}.{}", (i / 256) % 256, i % 256), &format!("u{i}"), t0);
        }
        assert!(g.state.lock().unwrap().entries.len() <= MAX_KEYS);
    }
}
