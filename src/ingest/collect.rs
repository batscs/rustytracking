//! `POST /api/send` and `POST /api/batch` — wire compatible with Umami's tracker.

use std::net::{IpAddr, SocketAddr};

use axum::Json;
use axum::body::Bytes;
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, TimeZone, Utc};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{EVENT_TYPE_CUSTOM, EVENT_TYPE_PAGEVIEW, EventRow, SessionRow, WriteOp, flatten_data, opt_trunc, truncate, ua};
use crate::crypto::{self, visit_int};
use crate::state::{AppState, WebsiteInfo};

/// Upper bound of unapproved discovered websites, so a public endpoint cannot be used
/// to create unlimited websites while discovery mode is on.
const MAX_PENDING_WEBSITES: i64 = 50;

/// "Discover website IDs" mode: an unknown (but well-formed) website ID is registered as a
/// pending website and its data is stored right away, so nothing is lost until an admin
/// approves or dismisses it in Settings.
async fn discover_website(state: &AppState, raw_id: &str, hostname: Option<String>) -> Option<WebsiteInfo> {
    if !state.discover_enabled() {
        return None;
    }
    let id = uuid::Uuid::parse_str(raw_id.trim()).ok()?.to_string();
    let _guard = state.discover_lock.lock().await;
    if let Some(w) = state.website(&id) {
        return Some(w);
    }
    let host = hostname
        .map(|h| truncate(h.trim().trim_start_matches("www.").to_ascii_lowercase().as_str(), 100))
        .filter(|h| !h.is_empty());
    let wid = id.clone();
    let created = state
        .db
        .run(move |conn| {
            let pending: i64 =
                conn.query_row("SELECT count(*) FROM website WHERE pending = 1 AND deleted_at IS NULL", [], |r| r.get(0))?;
            if pending >= MAX_PENDING_WEBSITES {
                return Ok(false);
            }
            // A dismissed website keeps its (soft-deleted) row, so it is not rediscovered.
            let n = conn.execute(
                "INSERT OR IGNORE INTO website (website_id, name, domain, pending, created_at) VALUES (?1, ?2, ?3, 1, ?4)",
                rusqlite::params![wid, host.clone().unwrap_or_else(|| "Discovered website".into()), host, crate::db::now_ms()],
            )?;
            Ok(n == 1)
        })
        .await
        .ok()?;
    if created {
        tracing::info!("discovered new website id {id}");
        state.reload_websites().await.ok()?;
    }
    state.website(&id)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
struct CacheToken {
    #[serde(rename = "websiteId")]
    website_id: String,
    #[serde(rename = "sessionId")]
    session_id: String,
    #[serde(rename = "visitId")]
    visit_id: String,
    iat: i64,
    #[serde(default)]
    t: String,
}

const CACHE_TYPE: &str = "c";

enum Outcome {
    Ok { cache: String, session_id: String, visit_id: String },
    Ignored(Value),
    Error(StatusCode, Value),
}

fn str_field(p: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    match p.get(key)? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

/// Resolves the client IP for security-sensitive endpoints (such as `/api/auth/login`).
///
/// Proxy headers (`X-Forwarded-For`, `X-Real-IP`, or an explicit `CLIENT_IP_HEADER`) are
/// only trusted when the TCP peer is a local/private reverse proxy (such as Traefik,
/// Caddy or nginx on a Docker network) or `CLIENT_IP_HEADER` was explicitly configured.
/// `X-Forwarded-For` is scanned right-to-left for the first public IP so client-prepended
/// values and unstripped vendor headers (`True-Client-IP`, `CF-Connecting-IP`, …) cannot
/// spoof the caller's address.
pub(crate) fn trusted_client_ip(state: &AppState, headers: &HeaderMap, peer: Option<SocketAddr>) -> Option<IpAddr> {
    let peer_ip = peer.map(|p| normalize_ip(p.ip()));
    let via_local_proxy = peer_ip.is_none_or(|ip| !crate::favicon::is_public(&ip));
    if !via_local_proxy && state.config.client_ip_header.is_none() {
        return peer_ip;
    }
    if let Some(h) = &state.config.client_ip_header
        && let Some(ip) = rightmost_ip(headers, h.as_str())
    {
        return Some(ip);
    }
    if via_local_proxy {
        if let Some(ip) = rightmost_ip(headers, "x-forwarded-for") {
            return Some(ip);
        }
        if let Some(v) = headers.get("x-real-ip").and_then(|v| v.to_str().ok())
            && let Some(ip) = parse_ip(v)
        {
            return Some(ip);
        }
    }
    peer_ip
}

/// Picks the rightmost public IP across all occurrences of `header` (falling back to the
/// rightmost valid IP when all hops are private, e.g. on an internal network).
fn rightmost_ip(headers: &HeaderMap, header: &str) -> Option<IpAddr> {
    let mut parsed: Vec<IpAddr> = Vec::new();
    for val in headers.get_all(header) {
        let Ok(s) = val.to_str() else { continue };
        for part in s.split(',') {
            if let Some(ip) = parse_ip(part) {
                parsed.push(ip);
            }
        }
    }
    parsed
        .iter()
        .rev()
        .copied()
        .find(crate::favicon::is_public)
        .or_else(|| parsed.last().copied())
}

pub(crate) fn client_ip(state: &AppState, headers: &HeaderMap, peer: Option<SocketAddr>) -> Option<IpAddr> {
    let peer_ip = peer.map(|p| normalize_ip(p.ip()));
    let via_local_proxy = peer_ip.is_none_or(|ip| !crate::favicon::is_public(&ip));
    if !via_local_proxy && state.config.client_ip_header.is_none() {
        return peer_ip;
    }
    if let Some(h) = &state.config.client_ip_header
        && let Some(ip) = rightmost_ip(headers, h.as_str())
    {
        return Some(ip);
    }
    // Behind a local reverse proxy: check Cloudflare's header, then standard proxy headers.
    if let Some(v) = headers.get("cf-connecting-ip").and_then(|v| v.to_str().ok())
        && let Some(ip) = parse_ip(v)
    {
        return Some(ip);
    }
    if let Some(ip) = rightmost_ip(headers, "x-forwarded-for") {
        return Some(ip);
    }
    for name in ["x-real-ip", "forwarded"] {
        let Some(v) = headers.get(name).and_then(|v| v.to_str().ok()) else { continue };
        let candidate = if name == "forwarded" {
            v.rsplit([';', ',']).find_map(|p| p.trim().strip_prefix("for=")).unwrap_or("")
        } else {
            v
        };
        if let Some(ip) = parse_ip(candidate) {
            return Some(ip);
        }
    }
    peer_ip
}

fn normalize_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(ip),
        v4 => v4,
    }
}

fn parse_ip(raw: &str) -> Option<IpAddr> {
    let s = raw.trim().trim_matches('"');
    if let Ok(ip) = s.parse::<IpAddr>() {
        return Some(normalize_ip(ip));
    }
    if let Ok(sa) = s.parse::<SocketAddr>() {
        return Some(normalize_ip(sa.ip()));
    }
    let s = s.trim_start_matches('[');
    let s = s.split(']').next().unwrap_or(s);
    s.parse::<IpAddr>().ok().map(normalize_ip)
}

fn ip_blocked(state: &AppState, ip: Option<IpAddr>) -> bool {
    let Some(ip) = ip else { return false };
    state.config.ignore_ips.iter().any(|net| net.contains(&ip))
        || state.config.ignore_ips_exact.iter().any(|s| s == &ip.to_string())
}

fn decode_uri(s: &str) -> String {
    percent_decode_str(s).decode_utf8().map(|c| c.into_owned()).unwrap_or_else(|_| s.to_string())
}

fn strip_www(h: &str) -> String {
    h.strip_prefix("www.").unwrap_or(h).to_string()
}

fn origin_host(headers: &HeaderMap) -> Option<String> {
    let origin = headers.get("origin").and_then(|v| v.to_str().ok())?;
    if origin == "null" {
        return None;
    }
    url::Url::parse(origin).ok()?.host_str().map(str::to_string)
}

async fn process(
    state: &AppState,
    headers: &HeaderMap,
    peer: Option<SocketAddr>,
    kind: &str,
    payload: &serde_json::Map<String, Value>,
    cache_header: Option<&str>,
) -> Outcome {
    let Some(website_uuid) = str_field(payload, "website") else {
        return Outcome::Error(StatusCode::BAD_REQUEST, json!({ "error": { "message": "Missing website." } }));
    };
    let website = match state.website(&website_uuid) {
        // Unapproved discovered websites only collect while discovery mode is on.
        Some(w) if w.pending && !state.discover_enabled() => {
            return Outcome::Error(StatusCode::BAD_REQUEST, json!({ "error": { "message": "Website not found." } }));
        }
        Some(w) => w,
        None => match discover_website(state, &website_uuid, str_field(payload, "hostname")).await {
            Some(w) => w,
            None => {
                return Outcome::Error(StatusCode::BAD_REQUEST, json!({ "error": { "message": "Website not found." } }));
            }
        },
    };

    match kind {
        "event" | "identify" | "engage" => {}
        // Performance, errors and replays are intentionally not supported; accept and drop them
        // so Umami trackers configured with those features keep working.
        _ => return Outcome::Ignored(json!({ "ok": true })),
    }

    let hostname = opt_trunc(str_field(payload, "hostname").as_deref(), 100);

    // Optional domain allow-list for leaked website ids.
    if !website.allowed_domains.is_empty() {
        let host_ok = hostname.as_deref().map(|h| website.host_allowed(h)).unwrap_or(false);
        let origin_ok = origin_host(headers).map(|h| website.host_allowed(&h)).unwrap_or(true);
        if !host_ok || !origin_ok {
            return Outcome::Error(StatusCode::FORBIDDEN, json!({ "disabled": true }));
        }
    }

    let user_agent = str_field(payload, "userAgent")
        .or_else(|| headers.get("user-agent").and_then(|v| v.to_str().ok()).map(str::to_string))
        .unwrap_or_default();

    if !state.config.disable_bot_check && ua::is_bot(&user_agent) {
        return Outcome::Ignored(json!({ "beep": "boop" }));
    }
    // Real browsers always have a recognizable browser or OS. Clients with neither are
    // scripted (monitoring, screenshot or prerender services with a custom user agent) and
    // would otherwise show up as one "visitor" with thousands of views.
    if !state.config.disable_bot_check
        && str_field(payload, "browser").is_none()
        && str_field(payload, "os").is_none()
        && ua::browser_name(&user_agent).is_none()
        && ua::os_name(&user_agent).is_none()
    {
        ua::log_unknown(&user_agent);
        return Outcome::Ignored(json!({ "beep": "boop" }));
    }

    let ip = str_field(payload, "ip").and_then(|s| parse_ip(&s)).or_else(|| client_ip(state, headers, peer));
    if ip_blocked(state, ip) {
        return Outcome::Error(StatusCode::FORBIDDEN, json!({ "error": { "message": "Forbidden" } }));
    }

    let now = Utc::now();
    let historical = payload.get("timestamp").and_then(Value::as_f64);
    let created_at: DateTime<Utc> = historical
        .and_then(|t| Utc.timestamp_millis_opt((t * 1000.0) as i64).single())
        .unwrap_or(now);

    let screen = opt_trunc(str_field(payload, "screen").as_deref(), 11);
    let language = opt_trunc(str_field(payload, "language").as_deref(), 35);
    let distinct_id = opt_trunc(str_field(payload, "id").as_deref(), 50);
    let location = if str_field(payload, "ip").is_some() {
        state.geo.lookup(ip, &HeaderMap::new())
    } else {
        state.geo.lookup(ip, headers)
    };
    let browser = str_field(payload, "browser").or_else(|| ua::browser_name(&user_agent).map(str::to_string));
    let os = str_field(payload, "os").or_else(|| ua::os_name(&user_agent).map(str::to_string));
    let device = str_field(payload, "device").unwrap_or_else(|| ua::device(&user_agent, screen.as_deref()).to_string());

    // ----- Session & visit (same derivation as Umami) -----
    let cache: Option<CacheToken> = cache_header
        .and_then(|h| state.secrets.verify::<CacheToken>(h))
        .filter(|c| c.t == CACHE_TYPE && c.website_id.eq_ignore_ascii_case(&website.uuid));

    let ip_str = ip.map(|i| i.to_string()).unwrap_or_default();
    let base_salt = crypto::session_salt(state.config.salt_rotation.as_deref(), created_at);
    let session_salt = match (state.config.enable_client_salt, str_field(payload, "salt")) {
        (true, Some(s)) if !s.is_empty() => crypto::hash(&[&base_salt, &s]),
        _ => base_salt,
    };
    let visit_salt = crypto::visit_salt(created_at);
    let fingerprint_session = state.secrets.uuid(&[&website.uuid, &ip_str, &user_agent, &session_salt, ""]).to_string();
    let mut session_id = match &distinct_id {
        Some(d) => state.secrets.uuid(&[&website.uuid, &ip_str, &user_agent, &session_salt, d]).to_string(),
        None => fingerprint_session.clone(),
    };
    // A visitor who identifies mid-session keeps their anonymous session.
    if let Some(c) = &cache
        && distinct_id.is_some() && c.session_id == fingerprint_session {
            session_id = fingerprint_session.clone();
        }
    let session_drift = cache.as_ref().map(|c| c.session_id != session_id).unwrap_or(false);
    let now_s = now.timestamp();
    let mut visit_id = cache
        .as_ref()
        .map(|c| c.visit_id.clone())
        .unwrap_or_else(|| state.secrets.uuid(&[&session_id, &visit_salt]).to_string());
    let mut iat = cache.as_ref().map(|c| c.iat).unwrap_or(now_s);
    if session_drift || (historical.is_none() && now_s - iat > 1800) {
        visit_id = state.secrets.uuid(&[&session_id, &visit_salt]).to_string();
        iat = now_s;
    }
    let visit_uuid = uuid::Uuid::parse_str(&visit_id).unwrap_or_else(|_| uuid::Uuid::new_v4());

    let bot_flag = payload
        .get("bot")
        .is_some_and(|v| v == &Value::Bool(true) || v.as_i64() == Some(1) || v.as_str() == Some("true"));

    let session = SessionRow {
        uuid: session_id.clone(),
        website: website.id,
        browser: opt_trunc(browser.as_deref(), 20),
        os: opt_trunc(os.as_deref(), 20),
        device: opt_trunc(Some(&device), 20),
        screen,
        language,
        country: opt_trunc(location.country.as_deref(), 2),
        region: opt_trunc(location.region.as_deref(), 20),
        city: opt_trunc(location.city.as_deref(), 50),
        distinct_id: distinct_id.clone(),
        bot: bot_flag,
        created_at: created_at.timestamp_millis(),
    };

    let op = if kind == "event" {
        let base = format!("https://{}", hostname.as_deref().unwrap_or("localhost"));
        let base_url = url::Url::parse(&base).unwrap_or_else(|_| url::Url::parse("https://localhost").unwrap());
        let raw_url = str_field(payload, "url").unwrap_or_else(|| "/".into());
        let current = base_url.join(&raw_url).unwrap_or_else(|_| base_url.clone());

        let mut url_path = if current.path() == "/undefined" {
            String::new()
        } else {
            format!("{}{}", current.path(), current.fragment().map(|f| format!("#{f}")).unwrap_or_default())
        };
        if state.config.remove_trailing_slash && url_path.len() > 1 {
            let (p, frag) = match url_path.find('#') {
                Some(i) => (url_path[..i].to_string(), url_path[i..].to_string()),
                None => (url_path.clone(), String::new()),
            };
            if p.len() > 1 && p.ends_with('/') {
                url_path = format!("{}{}", p.trim_end_matches('/'), frag);
            }
        }
        let url_query = current.query().unwrap_or("").to_string();
        let url_domain = strip_www(current.host_str().unwrap_or(""));
        let param = |name: &str| {
            current.query_pairs().find(|(k, _)| k == name).map(|(_, v)| truncate(&v, 255)).filter(|v| !v.is_empty())
        };

        let mut referrer_path = None;
        let mut referrer_query = None;
        let mut referrer_domain = None;
        if let Some(referrer) = str_field(payload, "referrer").filter(|r| !r.is_empty()) {
            let event_domain = hostname.as_deref().map(strip_www).unwrap_or_else(|| url_domain.clone());
            let ref_base = url::Url::parse(&format!("https://{event_domain}")).unwrap_or(base_url.clone());
            if let Ok(r) = ref_base.join(&referrer) {
                referrer_path = Some(decode_uri(r.path()));
                referrer_query = r.query().map(str::to_string).filter(|q| !q.is_empty());
                let d = strip_www(r.host_str().unwrap_or(""));
                if d != event_domain && !d.is_empty() {
                    referrer_domain = Some(d);
                }
            }
        }

        let name = opt_trunc(str_field(payload, "name").as_deref(), 50);
        let title = str_field(payload, "title").map(|t| decode_uri(&t));
        let data = payload.get("data").map(flatten_data).unwrap_or_default();

        WriteOp::Event {
            event: EventRow {
                website: website.id,
                visit: visit_int(&visit_uuid),
                created_at: created_at.timestamp_millis(),
                event_type: if name.is_some() { EVENT_TYPE_CUSTOM } else { EVENT_TYPE_PAGEVIEW },
                url_path: truncate(&decode_uri(&url_path), 500),
                url_query: opt_trunc(Some(&url_query), 500),
                referrer_path: opt_trunc(referrer_path.as_deref(), 500),
                referrer_query: opt_trunc(referrer_query.as_deref(), 500),
                referrer_domain: opt_trunc(referrer_domain.as_deref(), 500),
                page_title: opt_trunc(title.as_deref(), 500),
                hostname: hostname.clone().or_else(|| Some(url_domain.clone()).filter(|d| !d.is_empty())),
                event_name: name,
                tag: opt_trunc(str_field(payload, "tag").as_deref(), 50),
                utm: [param("utm_source"), param("utm_medium"), param("utm_campaign"), param("utm_content"), param("utm_term")],
                click_ids: [param("gclid"), param("fbclid"), param("msclkid"), param("ttclid"), param("li_fat_id"), param("twclid")],
            },
            session,
            data,
        }
    } else if kind == "engage" {
        if bot_flag {
            return Outcome::Ignored(json!({ "ok": true }));
        }
        WriteOp::Engage { session }
    } else {
        let data = payload.get("data").map(flatten_data).unwrap_or_default();
        WriteOp::Identify { session, data }
    };

    if state.writer.send(op).await.is_err() {
        return Outcome::Error(StatusCode::SERVICE_UNAVAILABLE, json!({ "error": { "message": "Shutting down" } }));
    }

    let token = state.secrets.sign(&CacheToken {
        website_id: website.uuid.clone(),
        session_id: session_id.clone(),
        visit_id: visit_id.clone(),
        iat,
        t: CACHE_TYPE.into(),
    });
    Outcome::Ok { cache: token, session_id, visit_id }
}

fn parse_body(body: &Bytes) -> Option<Value> {
    serde_json::from_slice(body).ok()
}

fn split(v: &Value) -> Option<(&str, &serde_json::Map<String, Value>)> {
    let kind = v.get("type")?.as_str()?;
    let payload = v.get("payload")?.as_object()?;
    Some((kind, payload))
}

pub async fn send(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let Some(v) = parse_body(&body) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": { "message": "Invalid JSON." } }))).into_response();
    };
    let Some((kind, payload)) = split(&v) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": { "message": "Invalid payload." } }))).into_response();
    };
    let cache = headers.get("x-umami-cache").and_then(|v| v.to_str().ok()).map(str::to_string);
    match process(&state, &headers, Some(peer), kind, payload, cache.as_deref()).await {
        Outcome::Ok { cache, session_id, visit_id } => {
            Json(json!({ "cache": cache, "sessionId": session_id, "visitId": visit_id })).into_response()
        }
        Outcome::Ignored(v) => Json(v).into_response(),
        Outcome::Error(status, v) => (status, Json(v)).into_response(),
    }
}

/// Umami's batch endpoint: an array of `{ type, payload }` objects.
pub async fn batch(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let Some(Value::Array(items)) = parse_body(&body) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": { "message": "Expected an array." } }))).into_response();
    };
    let size = items.len();
    let mut processed = 0;
    let mut errors = Vec::new();
    let cache: Option<String> = headers.get("x-umami-cache").and_then(|v| v.to_str().ok()).map(str::to_string);
    for (index, item) in items.iter().take(1000).enumerate() {
        let Some((kind, payload)) = split(item) else {
            errors.push(json!({ "index": index, "response": { "message": "Invalid payload." } }));
            continue;
        };
        match process(&state, &headers, Some(peer), kind, payload, cache.as_deref()).await {
            Outcome::Ok { .. } => processed += 1,
            Outcome::Ignored(_) => processed += 1,
            Outcome::Error(_, v) => errors.push(json!({ "index": index, "response": v })),
        }
    }
    Json(json!({ "size": size, "processed": processed, "errors": errors.len(), "details": errors }))
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn resolve_from(peer: &str, headers: &[(&str, &str)], custom_header: Option<&str>) -> Option<IpAddr> {
        let peer_addr: SocketAddr = peer.parse().unwrap();
        let peer_ip = normalize_ip(peer_addr.ip());
        let mut map = HeaderMap::new();
        for (k, v) in headers {
            map.append(axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(), HeaderValue::from_str(v).unwrap());
        }
        let via_local_proxy = !crate::favicon::is_public(&peer_ip);
        if !via_local_proxy && custom_header.is_none() {
            return Some(peer_ip);
        }
        if let Some(h) = custom_header
            && let Some(ip) = rightmost_ip(&map, h)
        {
            return Some(ip);
        }
        if via_local_proxy {
            if let Some(ip) = rightmost_ip(&map, "x-forwarded-for") {
                return Some(ip);
            }
            if let Some(v) = map.get("x-real-ip").and_then(|v| v.to_str().ok())
                && let Some(ip) = parse_ip(v)
            {
                return Some(ip);
            }
        }
        Some(peer_ip)
    }

    #[test]
    fn direct_public_peer_ignores_spoofed_headers() {
        let ip = resolve_from(
            "198.51.100.7:54321",
            &[("x-forwarded-for", "1.2.3.4"), ("true-client-ip", "5.6.7.8"), ("cf-connecting-ip", "9.9.9.9")],
            None,
        );
        assert_eq!(ip, Some("198.51.100.7".parse().unwrap()));
    }

    #[test]
    fn traefik_peer_takes_rightmost_public_xff_and_ignores_vendor_headers() {
        // Attacker sends forged True-Client-IP, CF-Connecting-IP and prepended XFF;
        // Traefik (172.18.0.2) appends/sets the real client IP at the right end.
        let ip = resolve_from(
            "172.18.0.2:41234",
            &[
                ("true-client-ip", "1.1.1.1"),
                ("cf-connecting-ip", "8.8.8.8"),
                ("x-forwarded-for", "9.9.9.9, 203.0.113.42"),
            ],
            None,
        );
        assert_eq!(ip, Some("203.0.113.42".parse().unwrap()));

        // Multi-hop internal proxy (Traefik -> internal nginx -> rustytracking) skips private hops.
        let hop = resolve_from("172.18.0.3:41234", &[("x-forwarded-for", "203.0.113.42, 172.18.0.2")], None);
        assert_eq!(hop, Some("203.0.113.42".parse().unwrap()));
    }
}
