//! Hashing helpers mirroring Umami's `lib/crypto.ts`, plus signed tokens.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Datelike, TimeZone, Timelike, Utc};
use hmac::{Hmac, KeyInit, Mac};
use serde::Serialize;
use serde::de::DeserializeOwned;
use sha2::{Digest, Sha256, Sha512};
use uuid::Uuid;

/// sha512 hex of the concatenated arguments (Umami `hash`).
pub fn hash(parts: &[&str]) -> String {
    let mut h = Sha512::new();
    for p in parts {
        h.update(p.as_bytes());
    }
    hex::encode(h.finalize())
}

#[derive(Clone)]
pub struct Secrets {
    /// hash(APP_SECRET), used for deterministic ids (same as Umami's `secret()`).
    pub id_secret: String,
    /// Key for signing auth and cache tokens.
    pub sign_key: Vec<u8>,
}

impl Secrets {
    pub fn new(app_secret: &str) -> Self {
        let id_secret = hash(&[app_secret]);
        let sign_key = Sha256::digest(format!("rustytracking-sign:{app_secret}").as_bytes()).to_vec();
        Secrets { id_secret, sign_key }
    }

    /// Deterministic UUID v5 over the args + secret (Umami `uuid(...args)`).
    pub fn uuid(&self, parts: &[&str]) -> Uuid {
        let mut all: Vec<&str> = parts.to_vec();
        all.push(&self.id_secret);
        let h = hash(&all);
        Uuid::new_v5(&Uuid::NAMESPACE_DNS, h.as_bytes())
    }

    pub fn sign<T: Serialize>(&self, value: &T) -> String {
        let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(value).unwrap_or_default());
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.sign_key).expect("hmac key");
        mac.update(payload.as_bytes());
        let sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        format!("{payload}.{sig}")
    }

    pub fn verify<T: DeserializeOwned>(&self, token: &str) -> Option<T> {
        let (payload, sig) = token.split_once('.')?;
        let sig = URL_SAFE_NO_PAD.decode(sig).ok()?;
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.sign_key).ok()?;
        mac.update(payload.as_bytes());
        mac.verify_slice(&sig).ok()?;
        let bytes = URL_SAFE_NO_PAD.decode(payload).ok()?;
        serde_json::from_slice(&bytes).ok()
    }
}

/// JavaScript `Date.prototype.toUTCString()` format.
fn to_utc_string(dt: DateTime<Utc>) -> String {
    dt.format("%a, %d %b %Y %H:%M:%S GMT").to_string()
}

/// Session salt following Umami's SALT_ROTATION semantics (default: monthly).
pub fn session_salt(rotation: Option<&str>, created_at: DateTime<Utc>) -> String {
    let start = |dt: DateTime<Utc>| to_utc_string(dt);
    let day = Utc
        .with_ymd_and_hms(created_at.year(), created_at.month(), created_at.day(), 0, 0, 0)
        .single()
        .unwrap_or(created_at);
    match rotation.map(|r| r.trim().to_ascii_lowercase()) {
        None => hash(&[&start(Utc.with_ymd_and_hms(created_at.year(), created_at.month(), 1, 0, 0, 0).unwrap())]),
        Some(r) if r.is_empty() || r == "month" || r == "monthly" => {
            hash(&[&start(Utc.with_ymd_and_hms(created_at.year(), created_at.month(), 1, 0, 0, 0).unwrap())])
        }
        Some(r) if r == "day" || r == "daily" => hash(&[&start(day)]),
        Some(r) if r == "week" || r == "weekly" => {
            let back = created_at.weekday().num_days_from_sunday() as i64;
            hash(&[&start(day - chrono::Duration::days(back))])
        }
        Some(_) => hash(&[rotation.unwrap_or_default()]),
    }
}

/// Visit salt: rotates every hour.
pub fn visit_salt(created_at: DateTime<Utc>) -> String {
    let hour = created_at
        .with_minute(0)
        .and_then(|d| d.with_second(0))
        .and_then(|d| d.with_nanosecond(0))
        .unwrap_or(created_at);
    hash(&[&to_utc_string(hour)])
}

/// Visits are stored as compact 64-bit integers derived from the visit UUID.
pub fn visit_int(visit: &Uuid) -> i64 {
    let b = visit.as_bytes();
    i64::from_be_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]])
}

pub fn visit_str(v: i64) -> String {
    format!("{:016x}", v as u64)
}

pub fn random_token(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::fill(&mut buf[..]);
    hex::encode(buf)
}
