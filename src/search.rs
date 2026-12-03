//! Google Search Console: service-account sign-in, the nightly copy of the search data
//! into SQLite and a weekly index check of the most visited pages.
//!
//! Nothing is kept in RAM besides one access token. Every website with a property is
//! synced about once a day: the first run fetches the ~16 months Google keeps, later runs
//! only the last few days (Google revises recent numbers for a while). Data is fetched in
//! 30-day windows and each window replaces its stored rows in one transaction.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use chrono::{Days, NaiveDate, Utc};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Notify;

use crate::db::{self, now_ms};
use crate::error::AppError;
use crate::state::AppState;

/// Settings keys (table `setting`).
pub const KEY_ACCOUNT: &str = "gsc_service_account";
/// "0" turns the weekly index check off.
pub const KEY_INSPECT: &str = "gsc_inspect";

const SCOPE: &str = "https://www.googleapis.com/auth/webmasters.readonly";
const DEFAULT_TOKEN_URI: &str = "https://oauth2.googleapis.com/token";
/// Google keeps about 16 months of search data.
const HISTORY_DAYS: u64 = 486;
/// Recent days are fetched again on every sync because Google still revises them.
const REFRESH_DAYS: u64 = 5;
const WINDOW_DAYS: u64 = 30;
const ROW_LIMIT: usize = 25_000;
const SYNC_EVERY_MS: i64 = 20 * 3_600_000;
const RETRY_AFTER_ERROR_MS: i64 = 3 * 3_600_000;
const INSPECT_EVERY_MS: i64 = 7 * 86_400_000;
const INSPECT_PAGES: usize = 50;

/// Shared between the sync task and the API.
#[derive(Default)]
pub struct SearchControl {
    /// Wakes the sync task for an immediate run.
    pub wake: Notify,
    pub running: AtomicBool,
    /// (client e-mail, access token, expiry in ms)
    token: Mutex<Option<(String, String, i64)>>,
}

#[derive(Deserialize, Clone)]
pub struct ServiceAccount {
    pub client_email: String,
    private_key: String,
    #[serde(default)]
    token_uri: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
}

/// Checks an uploaded key file and returns the parsed account.
pub fn parse_account(text: &str) -> Result<ServiceAccount, String> {
    let acc: ServiceAccount = serde_json::from_str(text.trim())
        .map_err(|_| "This is not a service-account key (JSON file with client_email and private_key).".to_string())?;
    if acc.client_email.is_empty() {
        return Err("The key has no client_email.".into());
    }
    let der = key_der(&acc.private_key)?;
    ring::signature::RsaKeyPair::from_pkcs8(&der).map_err(|_| "The private key in this file cannot be read.".to_string())?;
    Ok(acc)
}

pub fn load_account(conn: &rusqlite::Connection) -> rusqlite::Result<Option<ServiceAccount>> {
    Ok(db::get_kv(conn, "setting", KEY_ACCOUNT)?.and_then(|t| serde_json::from_str(&t).ok()))
}

fn key_der(pem: &str) -> Result<Vec<u8>, String> {
    let body: String = pem.lines().filter(|l| !l.starts_with("-----")).flat_map(|l| l.trim().chars()).collect();
    STANDARD.decode(body).map_err(|_| "The private key in this file cannot be read.".to_string())
}

/// Base URL of the Search Console API (overridable for tests).
fn api_base() -> String {
    std::env::var("GSC_API_BASE").unwrap_or_else(|_| "https://searchconsole.googleapis.com".into())
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(90)))
        .http_status_as_error(false)
        .build()
        .into()
}

fn read_json(mut resp: ureq::http::Response<ureq::Body>) -> Result<Value, String> {
    let status = resp.status().as_u16();
    let bytes = resp
        .body_mut()
        .with_config()
        .limit(64 * 1024 * 1024)
        .read_to_vec()
        .map_err(|e| format!("Google response could not be read: {e}"))?;
    let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    if status >= 400 {
        let msg = v["error"]["message"]
            .as_str()
            .or_else(|| v["error_description"].as_str())
            .or_else(|| v["error"].as_str())
            .unwrap_or("request failed");
        return Err(format!("Google ({status}): {msg}"));
    }
    Ok(v)
}

fn sign_jwt(acc: &ServiceAccount, aud: &str) -> Result<String, String> {
    let now = Utc::now().timestamp();
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256","typ":"JWT"}"#);
    let claims = json!({ "iss": acc.client_email, "scope": SCOPE, "aud": aud, "iat": now, "exp": now + 3600 });
    let msg = format!("{header}.{}", URL_SAFE_NO_PAD.encode(claims.to_string()));
    let der = key_der(&acc.private_key)?;
    let kp = ring::signature::RsaKeyPair::from_pkcs8(&der).map_err(|_| "The private key cannot be read.".to_string())?;
    let mut sig = vec![0u8; kp.public().modulus_len()];
    kp.sign(&ring::signature::RSA_PKCS1_SHA256, &ring::rand::SystemRandom::new(), msg.as_bytes(), &mut sig)
        .map_err(|_| "Signing failed.".to_string())?;
    Ok(format!("{msg}.{}", URL_SAFE_NO_PAD.encode(sig)))
}

/// An access token for the account; cached until shortly before it expires. Blocking.
pub fn access_token(ctrl: &SearchControl, acc: &ServiceAccount) -> Result<String, String> {
    if let Some((email, token, exp)) = ctrl.token.lock().unwrap().as_ref()
        && *email == acc.client_email
        && *exp > now_ms() + 120_000
    {
        return Ok(token.clone());
    }
    let uri = acc.token_uri.clone().filter(|u| !u.is_empty()).unwrap_or_else(|| DEFAULT_TOKEN_URI.into());
    let jwt = sign_jwt(acc, &uri)?;
    let form = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer")
        .append_pair("assertion", &jwt)
        .finish();
    let resp = agent()
        .post(&uri)
        .header("content-type", "application/x-www-form-urlencoded")
        .send(form.as_bytes())
        .map_err(|e| format!("Google sign-in failed: {e}"))?;
    let v = read_json(resp)?;
    let token = v["access_token"].as_str().ok_or("Google sign-in returned no token")?.to_string();
    let exp = now_ms() + v["expires_in"].as_i64().unwrap_or(3600) * 1000;
    *ctrl.token.lock().unwrap() = Some((acc.client_email.clone(), token.clone(), exp));
    Ok(token)
}

pub fn forget_token(ctrl: &SearchControl) {
    *ctrl.token.lock().unwrap() = None;
}

fn get(token: &str, url: &str) -> Result<Value, String> {
    let resp = agent().get(url).header("authorization", format!("Bearer {token}")).call().map_err(|e| format!("Google request failed: {e}"))?;
    read_json(resp)
}

fn post(token: &str, url: &str, body: &Value) -> Result<Value, String> {
    let resp = agent()
        .post(url)
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .send(body.to_string().as_bytes())
        .map_err(|e| format!("Google request failed: {e}"))?;
    read_json(resp)
}

/// Properties the service account can read: (site URL, permission level).
pub fn list_properties(token: &str) -> Result<Vec<(String, String)>, String> {
    let v = get(token, &format!("{}/webmasters/v3/sites", api_base()))?;
    let mut out: Vec<(String, String)> = v["siteEntry"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|e| Some((e["siteUrl"].as_str()?.to_string(), e["permissionLevel"].as_str().unwrap_or("").to_string())))
                .filter(|(_, p)| p != "siteUnverifiedUser")
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    Ok(out)
}

fn enc(s: &str) -> String {
    percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
}

struct Row {
    keys: Vec<String>,
    clicks: i64,
    impressions: i64,
    position: f64,
}

fn query_all(token: &str, property: &str, start: NaiveDate, end: NaiveDate, dims: &[&str]) -> Result<Vec<Row>, String> {
    let url = format!("{}/webmasters/v3/sites/{}/searchAnalytics/query", api_base(), enc(property));
    let mut out = Vec::new();
    loop {
        let body = json!({
            "startDate": start.to_string(),
            "endDate": end.to_string(),
            "dimensions": dims,
            "type": "web",
            "dataState": "all",
            "rowLimit": ROW_LIMIT,
            "startRow": out.len(),
        });
        let v = post(token, &url, &body)?;
        let rows = v["rows"].as_array().cloned().unwrap_or_default();
        let n = rows.len();
        for r in rows {
            out.push(Row {
                keys: r["keys"].as_array().map(|k| k.iter().map(|x| x.as_str().unwrap_or("").to_string()).collect()).unwrap_or_default(),
                clicks: r["clicks"].as_f64().unwrap_or(0.0).round() as i64,
                impressions: r["impressions"].as_f64().unwrap_or(0.0).round() as i64,
                position: r["position"].as_f64().unwrap_or(0.0),
            });
        }
        if n < ROW_LIMIT {
            return Ok(out);
        }
    }
}

/// `https://example.com/a/b/?x=1` -> `/a/b`. Paths are compared without trailing slash.
pub fn norm_path(page: &str) -> String {
    let path = match url::Url::parse(page) {
        Ok(u) => u.path().to_string(),
        Err(_) => page.split(['?', '#']).next().unwrap_or("").to_string(),
    };
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() { "/".into() } else { trimmed.to_string() }
}

/// Sums rows with the same key (several URLs can share a path); positions weighted by impressions.
fn merge(rows: impl IntoIterator<Item = (Vec<String>, i64, i64, f64)>) -> Vec<(Vec<String>, i64, i64, f64)> {
    let mut map: HashMap<Vec<String>, (i64, i64, f64)> = HashMap::new();
    for (k, c, i, p) in rows {
        let e = map.entry(k).or_default();
        e.0 += c;
        e.1 += i;
        e.2 += p * i.max(1) as f64;
    }
    map.into_iter().map(|(k, (c, i, ps))| (k, c, i, ps / i.max(1) as f64)).collect()
}

struct Window {
    start: NaiveDate,
    end: NaiveDate,
    days: Vec<(Vec<String>, i64, i64, f64)>,
    dims: Vec<(&'static str, Vec<(Vec<String>, i64, i64, f64)>)>,
    queries: Vec<(Vec<String>, i64, i64, f64)>,
}

fn fetch_window(token: &str, property: &str, start: NaiveDate, end: NaiveDate) -> Result<Window, String> {
    let plain = |rows: Vec<Row>| rows.into_iter().map(|r| (r.keys, r.clicks, r.impressions, r.position)).collect::<Vec<_>>();
    let days = plain(query_all(token, property, start, end, &["date"])?);
    let mut dims = Vec::new();
    for dim in ["country", "device"] {
        let rows = query_all(token, property, start, end, &["date", dim])?;
        dims.push((dim, merge(rows.into_iter().map(|r| (vec![r.keys[0].clone(), r.keys.get(1).cloned().unwrap_or_default().to_ascii_lowercase()], r.clicks, r.impressions, r.position)))));
    }
    let rows = query_all(token, property, start, end, &["date", "query", "page"])?;
    let queries = merge(rows.into_iter().filter(|r| r.keys.len() == 3).map(|r| {
        let page = norm_path(&r.keys[2]);
        (vec![r.keys[0].clone(), r.keys[1].clone(), page], r.clicks, r.impressions, r.position)
    }));
    Ok(Window { start, end, days, dims, queries })
}

/// True while the sync that set `claim` still owns the site: the property was not switched
/// (or removed and added again) in the meantime, which deletes the copied data.
fn owns(conn: &rusqlite::Connection, website: i64, claim: &Claim) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM gsc_site WHERE website_id = ?1 AND property = ?2 AND attempted_at = ?3)",
        params![website, claim.property, claim.token],
        |r| r.get(0),
    )
}

#[derive(Clone)]
struct Claim {
    property: String,
    token: i64,
}

/// Stores one window; returns false (and stores nothing) when the sync no longer owns the site.
fn store_window(conn: &mut rusqlite::Connection, website: i64, claim: &Claim, w: &Window) -> rusqlite::Result<bool> {
    // Immediate: the check reads first, and a read lock cannot always be upgraded later.
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if !owns(&tx, website, claim)? {
        return Ok(false);
    }
    let (s, e) = (w.start.to_string(), w.end.to_string());
    tx.execute("DELETE FROM gsc_day WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3", params![website, s, e])?;
    tx.execute("DELETE FROM gsc_dim WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3", params![website, s, e])?;
    tx.execute("DELETE FROM gsc_query WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3", params![website, s, e])?;
    {
        let mut st = tx.prepare("INSERT OR REPLACE INTO gsc_day VALUES (?1, ?2, ?3, ?4, ?5)")?;
        for (k, c, i, p) in &w.days {
            st.execute(params![website, k[0], c, i, p])?;
        }
        let mut st = tx.prepare("INSERT OR REPLACE INTO gsc_dim VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")?;
        for (dim, rows) in &w.dims {
            for (k, c, i, p) in rows {
                st.execute(params![website, dim, k[0], k[1], c, i, p])?;
            }
        }
        let mut st = tx.prepare("INSERT OR REPLACE INTO gsc_query VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")?;
        for (k, c, i, p) in &w.queries {
            st.execute(params![website, k[0], k[1], k[2], c, i, p])?;
        }
    }
    tx.commit()?;
    Ok(true)
}

const STALE: &str = "stale";

struct Site {
    website: i64,
    name: String,
    domain: Option<String>,
    property: String,
    synced_at: Option<i64>,
    attempted_at: Option<i64>,
    inspected_at: Option<i64>,
    error: Option<String>,
}

fn load_sites(conn: &rusqlite::Connection) -> rusqlite::Result<Vec<Site>> {
    let mut st = conn.prepare(
        "SELECT g.website_id, w.name, w.domain, g.property, g.synced_at, g.attempted_at, g.inspected_at, g.error
         FROM gsc_site g JOIN website w ON w.id = g.website_id WHERE w.deleted_at IS NULL",
    )?;
    let rows = st.query_map([], |r| {
        Ok(Site {
            website: r.get(0)?,
            name: r.get(1)?,
            domain: r.get(2)?,
            property: r.get(3)?,
            synced_at: r.get(4)?,
            attempted_at: r.get(5)?,
            inspected_at: r.get(6)?,
            error: r.get(7)?,
        })
    })?;
    rows.collect()
}

pub fn spawn(state: AppState) {
    tokio::spawn(async move {
        // Let the server start first.
        tokio::time::sleep(Duration::from_secs(20)).await;
        let mut forced = false;
        loop {
            state.search.running.store(true, Ordering::Relaxed);
            run(&state, forced).await;
            state.search.running.store(false, Ordering::Relaxed);
            forced = tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(600)) => false,
                _ = state.search.wake.notified() => true,
            };
        }
    });
}

async fn run(state: &AppState, forced: bool) {
    let loaded = state.db.run(|conn| Ok((load_account(conn)?, load_sites(conn)?, db::get_kv(conn, "setting", KEY_INSPECT)?))).await;
    let Ok((Some(acc), sites, inspect)) = loaded else { return };
    let inspect_on = inspect.as_deref() != Some("0");
    let now = now_ms();
    for site in sites {
        let due = forced
            || match (site.synced_at, site.attempted_at, &site.error) {
                (_, Some(a), Some(_)) => now - a > RETRY_AFTER_ERROR_MS,
                (Some(s), _, None) => now - s > SYNC_EVERY_MS,
                _ => true,
            };
        if due {
            // Claim the site, so a sync that overlaps with a switch of the property stops
            // instead of writing old data (or skipping the history) for the new one.
            let claim = Claim { property: site.property.clone(), token: now_ms() };
            let (wid, c) = (site.website, claim.clone());
            // Also re-reads how far the data goes: the row may have been recreated since `sites` was loaded.
            let claimed = state
                .db
                .run(move |conn| {
                    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                    let until: Option<Option<String>> = tx
                        .query_row("SELECT synced_until FROM gsc_site WHERE website_id = ?1 AND property = ?2", params![wid, c.property], |r| r.get(0))
                        .optional()?;
                    if until.is_some() {
                        tx.execute("UPDATE gsc_site SET attempted_at = ?2 WHERE website_id = ?1", params![wid, c.token])?;
                    }
                    tx.commit()?;
                    Ok(until)
                })
                .await;
            let Ok(Some(synced_until)) = claimed else { continue };
            let result = sync_site(state, &acc, &site, &claim, synced_until).await;
            if matches!(&result, Err(e) if e == STALE) {
                continue;
            }
            let err = result.err();
            if let Some(e) = &err {
                tracing::warn!("search console: sync of {} failed: {e}", site.name);
            }
            let ok = err.is_none();
            let c = claim.clone();
            let _ = state
                .db
                .run(move |conn| {
                    let now = now_ms();
                    let (prop, tok) = (&c.property, c.token);
                    if ok {
                        conn.execute(
                            "UPDATE gsc_site SET synced_at = ?4, attempted_at = ?4, error = NULL WHERE website_id = ?1 AND property = ?2 AND attempted_at = ?3",
                            params![wid, prop, tok, now],
                        )?;
                    } else {
                        conn.execute(
                            "UPDATE gsc_site SET attempted_at = ?4, error = ?5 WHERE website_id = ?1 AND property = ?2 AND attempted_at = ?3",
                            params![wid, prop, tok, now, err],
                        )?;
                    }
                    Ok(())
                })
                .await;
            if !ok {
                continue;
            }
        }
        if inspect_on && site.inspected_at.is_none_or(|t| now - t > INSPECT_EVERY_MS) {
            if let Err(e) = inspect_site(state, &acc, &site).await {
                tracing::warn!("search console: index check of {} failed: {e}", site.name);
            }
        }
    }
}

async fn sync_site(state: &AppState, acc: &ServiceAccount, site: &Site, claim: &Claim, synced_until: Option<String>) -> Result<(), String> {
    let today = Utc::now().date_naive();
    let oldest = today - Days::new(HISTORY_DAYS);
    let mut start = synced_until
        .as_deref()
        .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
        .map(|d| d - Days::new(REFRESH_DAYS))
        .unwrap_or(oldest)
        .max(oldest);
    let mut latest: Option<NaiveDate> = None;
    while start <= today {
        let end = (start + Days::new(WINDOW_DAYS - 1)).min(today);
        let (ctrl_acc, property) = (acc.clone(), site.property.clone());
        let st = state.clone();
        let window = tokio::task::spawn_blocking(move || {
            let token = access_token(&st.search, &ctrl_acc)?;
            fetch_window(&token, &property, start, end)
        })
        .await
        .map_err(|e| e.to_string())??;
        if let Some(d) = window.days.iter().filter_map(|(k, ..)| NaiveDate::parse_from_str(&k[0], "%Y-%m-%d").ok()).max() {
            latest = latest.max(Some(d));
        }
        let (wid, c) = (site.website, claim.clone());
        let stored = state.db.run(move |conn| Ok(store_window(conn, wid, &c, &window)?)).await.map_err(|e| e.to_string())?;
        if !stored {
            return Err(STALE.into());
        }
        start = end + Days::new(1);
    }
    if let Some(d) = latest {
        let (wid, d, c) = (site.website, d.to_string(), claim.clone());
        state
            .db
            .run(move |conn| {
                Ok(conn.execute(
                    "UPDATE gsc_site SET synced_until = max(coalesce(synced_until, ''), ?2) WHERE website_id = ?1 AND property = ?3 AND attempted_at = ?4",
                    params![wid, d, c.property, c.token],
                )?)
            })
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Origin to build full page URLs from, for the URL Inspection API.
fn origin(site: &Site) -> Option<String> {
    if let Some(domain) = site.property.strip_prefix("sc-domain:") {
        let host = site.domain.clone().filter(|d| !d.is_empty()).unwrap_or_else(|| domain.to_string());
        return Some(format!("https://{host}"));
    }
    url::Url::parse(&site.property).ok().map(|u| u.origin().ascii_serialization())
}

/// Checks the index status of the most visited pages (by rustytracking page views).
async fn inspect_site(state: &AppState, acc: &ServiceAccount, site: &Site) -> Result<(), String> {
    let Some(origin) = origin(site) else { return Ok(()) };
    let wid = site.website;
    let since = now_ms() - 28 * 86_400_000;
    let pages: Vec<String> = state
        .db
        .run(move |conn| {
            let mut st = conn.prepare(
                "SELECT url_path, count(*) n FROM website_event WHERE website_id = ?1 AND created_at >= ?2 AND event_type != 2
                 GROUP BY url_path ORDER BY n DESC LIMIT 200",
            )?;
            let rows = st.query_map(params![wid, since], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await
        .map_err(|e| e.to_string())?;
    let mut seen = std::collections::HashSet::new();
    let pages: Vec<String> = pages.into_iter().map(|p| norm_path(&p)).filter(|p| seen.insert(p.clone())).take(INSPECT_PAGES).collect();
    let (acc, property, st) = (acc.clone(), site.property.clone(), state.clone());
    let property2 = site.property.clone();
    let results = tokio::task::spawn_blocking(move || -> Result<Vec<(String, String, Option<String>)>, String> {
        let token = access_token(&st.search, &acc)?;
        let url = format!("{}/v1/urlInspection/index:inspect", api_base());
        let mut out = Vec::new();
        for page in pages {
            let full = format!("{origin}{}", if page == "/" { "/" } else { page.as_str() });
            let v = post(&token, &url, &json!({ "inspectionUrl": full, "siteUrl": property }))?;
            let r = &v["inspectionResult"]["indexStatusResult"];
            let verdict = r["verdict"].as_str().unwrap_or("VERDICT_UNSPECIFIED").to_string();
            out.push((page, verdict, r["coverageState"].as_str().map(String::from)));
            std::thread::sleep(Duration::from_millis(150));
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())??;
    state
        .db
        .run(move |conn| {
            let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let now = now_ms();
            // The property may have been switched while Google was asked.
            let same: bool =
                tx.query_row("SELECT EXISTS (SELECT 1 FROM gsc_site WHERE website_id = ?1 AND property = ?2)", params![wid, property2], |r| r.get(0))?;
            if !same {
                return Ok(());
            }
            tx.execute("DELETE FROM gsc_index WHERE website_id = ?1", [wid])?;
            for (page, verdict, coverage) in &results {
                tx.execute("INSERT OR REPLACE INTO gsc_index VALUES (?1, ?2, ?3, ?4, ?5)", params![wid, page, verdict, coverage, now])?;
            }
            tx.execute("UPDATE gsc_site SET inspected_at = ?2 WHERE website_id = ?1", params![wid, now])?;
            tx.commit()?;
            Ok(())
        })
        .await
        .map_err(|e: AppError| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_pages() {
        assert_eq!(norm_path("https://example.com/"), "/");
        assert_eq!(norm_path("https://www.example.com/a/b/?x=1#y"), "/a/b");
        assert_eq!(norm_path("/c/"), "/c");
    }

    #[test]
    fn merges_rows_weighted() {
        let m = merge(vec![(vec!["a".into()], 1, 10, 2.0), (vec!["a".into()], 1, 30, 4.0)]);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].1, 2);
        assert_eq!(m[0].2, 40);
        assert!((m[0].3 - 3.5).abs() < 1e-9);
    }
}
