//! Website favicons for the dashboard.
//!
//! The server fetches the icon from the website's own domain and caches it on disk, so
//! the dashboard never sends tracked domains to a third-party favicon service.
//! Only approved websites with a configured domain are fetched, and private/loopback
//! addresses are refused, so the endpoint cannot be used to probe the internal network.

use std::net::{IpAddr, ToSocketAddrs};
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use rusqlite::OptionalExtension;

use crate::state::AppState;

const MAX_BYTES: u64 = 256 * 1024;
const FRESH_OK: Duration = Duration::from_secs(7 * 86400);
const FRESH_MISSING: Duration = Duration::from_secs(86400);

static FETCH_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) fn is_public(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || (o[0] == 100 && (o[1] & 0xc0) == 64) // CGNAT
                || o[0] == 0)
        }
        IpAddr::V6(v6) => {
            let s = v6.segments()[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s & 0xfe00) == 0xfc00
                || (s & 0xffc0) == 0xfe80
                || v6.to_ipv4_mapped().map(|v4| !is_public(&IpAddr::V4(v4))).unwrap_or(false))
        }
    }
}

fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host.contains('.')
        && host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

/// Resolves the URL's host and refuses anything that is not a public address.
fn check_url(url: &url::Url) -> bool {
    if url.scheme() != "https" && url.scheme() != "http" {
        return false;
    }
    let Some(host) = url.host_str() else { return false };
    if !valid_host(host) {
        return false;
    }
    let port = url.port_or_known_default().unwrap_or(443);
    match (host, port).to_socket_addrs() {
        Ok(addrs) => {
            let addrs: Vec<_> = addrs.collect();
            !addrs.is_empty() && addrs.iter().all(|a| is_public(&a.ip()))
        }
        Err(_) => false,
    }
}

struct Fetched {
    bytes: Vec<u8>,
    content_type: String,
    final_url: url::Url,
}

/// GET with manual redirects (each hop is checked) and a size limit.
fn get(agent: &ureq::Agent, start: url::Url) -> Option<Fetched> {
    let mut url = start;
    for _ in 0..4 {
        if !check_url(&url) {
            return None;
        }
        let mut resp = agent.get(url.as_str()).header("User-Agent", "rustytracking-favicon/1.0").call().ok()?;
        let status = resp.status().as_u16();
        if (300..400).contains(&status) {
            let loc = resp.headers().get("location")?.to_str().ok()?;
            url = url.join(loc).ok()?;
            continue;
        }
        if status != 200 {
            return None;
        }
        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let bytes = resp.body_mut().with_config().limit(MAX_BYTES).read_to_vec().ok()?;
        return Some(Fetched { bytes, content_type, final_url: url });
    }
    None
}

/// Finds `<link rel="...icon..." href="...">` candidates in a page, best first.
fn icon_links(html: &str, base: &url::Url) -> Vec<url::Url> {
    let mut found: Vec<(i32, url::Url)> = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(i) = lower[pos..].find("<link") {
        let start = pos + i;
        let end = lower[start..].find('>').map(|e| start + e).unwrap_or(lower.len());
        let tag = &html[start..end];
        let tag_l = &lower[start..end];
        pos = end;
        let attr = |name: &str| -> Option<String> {
            let key = format!("{name}=");
            let idx = tag_l.find(&key)? + key.len();
            let rest = &tag[idx..];
            let (quote, rest) = match rest.chars().next()? {
                q @ ('"' | '\'') => (Some(q), &rest[1..]),
                _ => (None, rest),
            };
            let value = match quote {
                Some(q) => rest.split(q).next()?,
                None => rest.split(|c: char| c.is_whitespace() || c == '>').next()?,
            };
            Some(value.trim().to_string())
        };
        let Some(rel) = attr("rel").map(|r| r.to_ascii_lowercase()) else { continue };
        if !rel.split_whitespace().any(|r| r == "icon" || r == "apple-touch-icon") {
            continue;
        }
        let Some(href) = attr("href") else { continue };
        if href.starts_with("data:") {
            continue;
        }
        let Ok(u) = base.join(&href) else { continue };
        let href_l = href.to_ascii_lowercase();
        let score = if href_l.ends_with(".svg") {
            0
        } else if rel.contains("apple-touch-icon") {
            1
        } else if href_l.ends_with(".png") {
            2
        } else {
            3
        };
        found.push((score, u));
    }
    found.sort_by_key(|(s, _)| *s);
    found.into_iter().map(|(_, u)| u).collect()
}

fn looks_like_image(f: &Fetched) -> Option<String> {
    let b = &f.bytes;
    if b.is_empty() {
        return None;
    }
    if b.starts_with(b"\x89PNG") {
        return Some("image/png".into());
    }
    if b.starts_with(&[0, 0, 1, 0]) {
        return Some("image/x-icon".into());
    }
    if b.starts_with(b"GIF8") {
        return Some("image/gif".into());
    }
    if b.starts_with(&[0xff, 0xd8]) {
        return Some("image/jpeg".into());
    }
    if b.len() > 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        return Some("image/webp".into());
    }
    let head = String::from_utf8_lossy(&b[..b.len().min(512)]).to_ascii_lowercase();
    if head.contains("<svg") {
        return Some("image/svg+xml".into());
    }
    if f.content_type.starts_with("image/") && f.content_type != "image/svg+xml" {
        return Some(f.content_type.clone());
    }
    None
}

fn fetch_icon(domain: &str) -> Option<(Vec<u8>, String)> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(6)))
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .into();
    let home = url::Url::parse(&format!("https://{domain}/")).ok()?;
    let mut candidates = Vec::new();
    if let Some(page) = get(&agent, home.clone()) {
        let html = String::from_utf8_lossy(&page.bytes);
        candidates.extend(icon_links(&html, &page.final_url));
    }
    candidates.push(home.join("/favicon.ico").ok()?);
    for c in candidates.into_iter().take(4) {
        if let Some(f) = get(&agent, c) {
            if let Some(ct) = looks_like_image(&f) {
                return Some((f.bytes, ct));
            }
        }
    }
    None
}

fn cache_paths(state: &AppState, id: &str) -> (PathBuf, PathBuf) {
    let dir = state.config.data_dir.join("favicons");
    (dir.join(format!("{id}.bin")), dir.join(format!("{id}.type")))
}

fn fresh(path: &std::path::Path, max: Duration) -> bool {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .map(|age| age < max)
        .unwrap_or(false)
}

fn serve(bytes: Vec<u8>, content_type: &str) -> Response {
    (
        [
            (header::CONTENT_TYPE, HeaderValue::from_str(content_type).unwrap_or(HeaderValue::from_static("image/x-icon"))),
            (header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=86400")),
            // SVG icons must never run scripts in the dashboard origin.
            (header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox")),
            (header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")),
        ],
        bytes,
    )
        .into_response()
}

pub async fn favicon(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let Some(website) = state.website(&id).filter(|w| !w.pending) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let uuid = website.uuid.clone();
    let (bin, typ) = cache_paths(&state, &uuid);

    let ok_cached = fresh(&bin, FRESH_OK);
    if ok_cached {
        if let (Ok(b), Ok(t)) = (std::fs::read(&bin), std::fs::read_to_string(&typ)) {
            if !b.is_empty() {
                return serve(b, t.trim());
            }
        }
    }
    // Empty cache file = remembered miss.
    if fresh(&bin, FRESH_MISSING) && std::fs::metadata(&bin).map(|m| m.len() == 0).unwrap_or(false) {
        return StatusCode::NOT_FOUND.into_response();
    }

    let wid = website.id;
    let domain: Option<String> = state
        .db
        .run(move |conn| {
            Ok(conn
                .query_row("SELECT domain FROM website WHERE id = ?1", [wid], |r| r.get::<_, Option<String>>(0))
                .optional()?
                .flatten())
        })
        .await
        .ok()
        .flatten()
        .map(|d| d.trim().trim_end_matches('/').to_ascii_lowercase());
    let Some(domain) = domain.filter(|d| valid_host(d)) else {
        return StatusCode::NOT_FOUND.into_response();
    };

    fetch_and_cache(bin, typ, domain).await
}

async fn fetch_and_cache(bin: PathBuf, typ: PathBuf, domain: String) -> Response {
    let _guard = FETCH_LOCK.lock().await;
    // Another request may have filled the cache while we waited.
    if fresh(&bin, FRESH_OK) {
        if let (Ok(b), Ok(t)) = (std::fs::read(&bin), std::fs::read_to_string(&typ)) {
            if !b.is_empty() {
                return serve(b, t.trim());
            }
        }
    }
    let result = tokio::task::spawn_blocking(move || fetch_icon(&domain)).await.ok().flatten();
    let _ = std::fs::create_dir_all(bin.parent().unwrap());
    match result {
        Some((bytes, ct)) => {
            let _ = std::fs::write(&bin, &bytes);
            let _ = std::fs::write(&typ, &ct);
            serve(bytes, &ct)
        }
        None => {
            let _ = std::fs::write(&bin, b"");
            StatusCode::NOT_FOUND.into_response()
        }
    }
}

/// Icon of a referrer domain (e.g. on "where visitors come from"). Only domains that
/// actually appear as a referrer are fetched, so the endpoint is no open fetcher.
pub async fn referrer_favicon(State(state): State<AppState>, Path(domain): Path<String>) -> Response {
    let mut d = domain.trim().trim_end_matches('/').to_ascii_lowercase();
    if !valid_host(&d) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let raw = d.clone();
    // Link wrappers such as l.instagram.com or lm.facebook.com use the main site's icon.
    for p in ["www.", "l.", "lm.", "m.", "out.", "t."] {
        if let Some(rest) = d.strip_prefix(p) && rest.contains('.') {
            d = rest.to_string();
            break;
        }
    }
    let (bin, typ) = cache_paths(&state, &format!("ref-{d}"));
    if fresh(&bin, FRESH_OK) && let (Ok(b), Ok(t)) = (std::fs::read(&bin), std::fs::read_to_string(&typ)) && !b.is_empty() {
        return serve(b, t.trim());
    }
    if fresh(&bin, FRESH_MISSING) && std::fs::metadata(&bin).map(|m| m.len() == 0).unwrap_or(false) {
        return StatusCode::NOT_FOUND.into_response();
    }
    // Reports group by site: facebook.com may only be known as m.facebook.com.
    let known = state
        .db
        .run(move |conn| Ok(conn.query_row("SELECT EXISTS (SELECT 1 FROM website_event WHERE referrer_domain = ?1 OR referrer_domain LIKE '%.' || ?1)", [raw], |r| r.get::<_, bool>(0))?))
        .await
        .unwrap_or(false);
    if !known {
        return StatusCode::NOT_FOUND.into_response();
    }
    fetch_and_cache(bin, typ, d).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_icons() {
        let base = url::Url::parse("https://example.com/blog/").unwrap();
        let html = r#"<head><link rel="stylesheet" href="a.css"><link rel="icon" type="image/png" href="/fav.png">
            <link href='/icon.svg' rel='icon'><link rel="apple-touch-icon" href="touch.png"></head>"#;
        let links: Vec<String> = icon_links(html, &base).into_iter().map(|u| u.to_string()).collect();
        assert_eq!(links[0], "https://example.com/icon.svg");
        assert_eq!(links[1], "https://example.com/blog/touch.png");
        assert_eq!(links[2], "https://example.com/fav.png");
    }

    #[test]
    fn blocks_private() {
        assert!(!is_public(&"127.0.0.1".parse().unwrap()));
        assert!(!is_public(&"10.1.2.3".parse().unwrap()));
        assert!(!is_public(&"100.64.0.1".parse().unwrap()));
        assert!(!is_public(&"::1".parse().unwrap()));
        assert!(is_public(&"1.1.1.1".parse().unwrap()));
    }
}
