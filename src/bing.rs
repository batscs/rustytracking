//! Bing Webmaster Tools: API-key sync of search traffic, queries, pages,
//! crawl statistics, and inbound link counts into SQLite.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::{OptionalExtension, params};
use serde_json::Value;
use tokio::sync::Notify;

use crate::db::{self, now_ms};
use crate::error::AppError;
use crate::search::norm_path;
use crate::state::AppState;

/// Settings key (table `setting`).
pub const KEY_API_KEY: &str = "bing_api_key";

const SYNC_EVERY_MS: i64 = 20 * 3_600_000;
const RETRY_AFTER_ERROR_MS: i64 = 3 * 3_600_000;

/// Shared between the sync task and the API.
#[derive(Default)]
pub struct BingControl {
    pub wake: Notify,
    pub running: AtomicBool,
}

#[derive(Clone, Debug)]
pub struct BingSiteInfo {
    pub url: String,
    pub verified: bool,
}

pub fn load_api_key(conn: &rusqlite::Connection) -> rusqlite::Result<Option<String>> {
    Ok(db::get_kv(conn, "setting", KEY_API_KEY)?.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))
}

fn api_base() -> String {
    std::env::var("BING_API_BASE").unwrap_or_else(|_| "https://ssl.bing.com/webmaster/api.svc/json".into())
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(60)))
        .http_status_as_error(false)
        .build()
        .into()
}

fn url_encode(s: &str) -> String {
    percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
}

fn read_bing_json(mut resp: ureq::http::Response<ureq::Body>) -> Result<Value, String> {
    let status = resp.status().as_u16();
    let bytes = resp
        .body_mut()
        .with_config()
        .limit(32 * 1024 * 1024)
        .read_to_vec()
        .map_err(|e| format!("Bing response could not be read: {e}"))?;
    let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    if status >= 400 {
        let msg = v["Message"]
            .as_str()
            .or_else(|| v["message"].as_str())
            .or_else(|| v["error"]["message"].as_str())
            .unwrap_or("request failed");
        return Err(format!("Bing ({status}): {msg}"));
    }
    if let Some(code) = v.get("ErrorCode").and_then(Value::as_i64)
        && code != 0
    {
        let msg = v["Message"].as_str().unwrap_or("API error");
        return Err(format!("Bing ({code}): {msg}"));
    }
    Ok(v.get("d").cloned().unwrap_or(v))
}

fn get_json(api_key: &str, method: &str, site_url: Option<&str>) -> Result<Value, String> {
    let base = api_base();
    let mut url = format!("{base}/{method}?apikey={}", url_encode(api_key));
    if let Some(site) = site_url {
        url.push_str("&siteUrl=");
        url.push_str(&url_encode(site));
    }
    let resp = agent()
        .get(&url)
        .header("Accept", "application/json")
        .call()
        .map_err(|e| format!("Bing request failed: {e}"))?;
    read_bing_json(resp)
}

/// Parses Bing WCF dates (`/Date(1700000000000-0800)/`, `/Date(1700000000000)/`) or ISO dates into `YYYY-MM-DD`.
pub fn parse_bing_date(raw: &str) -> Option<String> {
    let s = raw.trim();
    if let Some(inner) = s.strip_prefix("/Date(").and_then(|r| r.strip_suffix(")/")) {
        let digits = inner
            .split(['+', '-'])
            .next()
            .filter(|p| !p.is_empty())
            .or_else(|| if inner.starts_with('-') { Some(inner) } else { None })?;
        let ms: i64 = digits.parse().ok()?;
        let dt: DateTime<Utc> = DateTime::from_timestamp_millis(ms)?;
        return Some(dt.format("%Y-%m-%d").to_string());
    }
    if s.len() >= 10 && NaiveDate::parse_from_str(&s[..10], "%Y-%m-%d").is_ok() {
        return Some(s[..10].to_string());
    }
    None
}

fn num_f64(v: &Value, keys: &[&str]) -> f64 {
    for k in keys {
        if let Some(x) = v.get(*k) {
            if let Some(f) = x.as_f64() {
                return f;
            }
            if let Some(i) = x.as_i64() {
                return i as f64;
            }
        }
    }
    0.0
}

fn num_i64(v: &Value, keys: &[&str]) -> i64 {
    for k in keys {
        if let Some(x) = v.get(*k) {
            if let Some(i) = x.as_i64() {
                return i;
            }
            if let Some(f) = x.as_f64() {
                return f.round() as i64;
            }
        }
    }
    0
}

fn str_any<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|k| v.get(*k).and_then(Value::as_str)).map(str::trim).filter(|s| !s.is_empty())
}

pub fn list_sites(api_key: &str) -> Result<Vec<BingSiteInfo>, String> {
    let v = get_json(api_key, "GetUserSites", None)?;
    let arr = v.as_array().cloned().unwrap_or_default();
    let mut out = Vec::new();
    for item in arr {
        if let Some(url) = str_any(&item, &["Url", "url", "SiteUrl", "siteUrl"]) {
            let verified = item
                .get("IsVerified")
                .or_else(|| item.get("isVerified"))
                .and_then(Value::as_bool)
                .unwrap_or(true);
            out.push(BingSiteInfo { url: url.to_string(), verified });
        }
    }
    out.sort_by(|a, b| a.url.cmp(&b.url));
    Ok(out)
}

#[derive(Clone)]
struct DailyRow {
    date: String,
    clicks: f64,
    impressions: f64,
}

#[derive(Clone)]
struct StatRow {
    date: String,
    key: String,
    clicks: f64,
    impressions: f64,
    click_pos: f64,
    imp_pos: f64,
}

#[derive(Clone)]
struct CrawlRow {
    date: String,
    crawled_pages: i64,
    crawl_errors: i64,
    in_index: i64,
    in_links: i64,
    blocked_by_robots: i64,
    code_2xx: i64,
    code_3xx: i64,
    code_4xx: i64,
    code_5xx: i64,
}

fn parse_daily(v: &Value) -> Vec<DailyRow> {
    let Some(arr) = v.as_array() else { return Vec::new() };
    let mut map: HashMap<String, (f64, f64)> = HashMap::new();
    for item in arr {
        let Some(date) = str_any(item, &["Date", "date"]).and_then(parse_bing_date) else { continue };
        let clicks = num_f64(item, &["Clicks", "clicks"]);
        let impressions = num_f64(item, &["Impressions", "impressions"]);
        let e = map.entry(date).or_insert((0.0, 0.0));
        e.0 += clicks;
        e.1 += impressions;
    }
    map.into_iter().map(|(date, (clicks, impressions))| DailyRow { date, clicks, impressions }).collect()
}

fn parse_stats(v: &Value, is_page: bool) -> Vec<StatRow> {
    let Some(arr) = v.as_array() else { return Vec::new() };
    let mut map: HashMap<(String, String), (f64, f64, f64, f64)> = HashMap::new();
    for item in arr {
        let Some(date) = str_any(item, &["Date", "date"]).and_then(parse_bing_date) else { continue };
        let raw_key = if is_page {
            str_any(item, &["Page", "page", "Url", "url", "Query", "query"])
        } else {
            str_any(item, &["Query", "query"])
        };
        let Some(raw_key) = raw_key else { continue };
        let key = if is_page { norm_path(raw_key) } else { raw_key.to_string() };
        let clicks = num_f64(item, &["Clicks", "clicks"]);
        let impressions = num_f64(item, &["Impressions", "impressions"]);
        let click_pos = num_f64(item, &["AvgClickPosition", "avgClickPosition", "ClickPosition"]);
        let imp_pos = num_f64(item, &["AvgImpressionPosition", "avgImpressionPosition", "ImpressionPosition"]);
        let e = map.entry((date, key)).or_insert((0.0, 0.0, 0.0, 0.0));
        let prev_c = e.0;
        let prev_i = e.1;
        e.0 += clicks;
        e.1 += impressions;
        // Weight average position by clicks/impressions when collapsing duplicate paths.
        e.2 = if e.0 > 0.0 { (e.2 * prev_c + click_pos * clicks) / e.0 } else { click_pos };
        e.3 = if e.1 > 0.0 { (e.3 * prev_i + imp_pos * impressions) / e.1 } else { imp_pos };
    }
    map.into_iter()
        .map(|((date, key), (clicks, impressions, click_pos, imp_pos))| StatRow {
            date,
            key,
            clicks,
            impressions,
            click_pos,
            imp_pos,
        })
        .collect()
}

fn parse_crawl(v: &Value) -> Vec<CrawlRow> {
    let Some(arr) = v.as_array() else { return Vec::new() };
    let mut out = Vec::new();
    for item in arr {
        let Some(date) = str_any(item, &["Date", "date"]).and_then(parse_bing_date) else { continue };
        out.push(CrawlRow {
            date,
            crawled_pages: num_i64(item, &["CrawledPages", "crawledPages"]),
            crawl_errors: num_i64(item, &["CrawlErrors", "crawlErrors"]),
            in_index: num_i64(item, &["InIndex", "inIndex"]),
            in_links: num_i64(item, &["InLinks", "inLinks"]),
            blocked_by_robots: num_i64(item, &["BlockedByRobotsTxt", "BlockedByRobots", "blockedByRobotsTxt"]),
            code_2xx: num_i64(item, &["Code2xx", "code2xx"]),
            code_3xx: num_i64(item, &["Code3xx", "code3xx"]),
            code_4xx: num_i64(item, &["Code4xx", "code4xx"]),
            code_5xx: num_i64(item, &["Code5xx", "code5xx"]),
        });
    }
    out
}

fn extract_domain(raw: &str) -> String {
    let s = raw.trim();
    if let Ok(u) = url::Url::parse(s)
        && let Some(h) = u.host_str()
    {
        return h.trim_start_matches("www.").to_ascii_lowercase();
    }
    s.trim_start_matches("https://")
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap_or(s)
        .trim_start_matches("www.")
        .to_ascii_lowercase()
}

fn parse_backlinks(v: &Value) -> Vec<(String, i64)> {
    let items: &[Value] = if let Some(a) = v.as_array() {
        a
    } else if let Some(a) = v.get("Links").or_else(|| v.get("Details")).and_then(Value::as_array) {
        a
    } else {
        return Vec::new();
    };
    let mut map: HashMap<String, i64> = HashMap::new();
    for item in items {
        let Some(raw) = str_any(item, &["Domain", "domain", "Url", "url", "SourceUrl", "sourceUrl"]) else { continue };
        let dom = extract_domain(raw);
        if dom.is_empty() {
            continue;
        }
        let cnt = num_i64(item, &["Count", "count", "LinkCount", "Links", "links"]).max(1);
        *map.entry(dom).or_insert(0) += cnt;
    }
    let mut out: Vec<(String, i64)> = map.into_iter().collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    out
}

async fn sync_site(state: &AppState, api_key: &str, wid: i64, site_url: &str) -> Result<(), String> {
    let (key, su) = (api_key.to_string(), site_url.to_string());
    let fetched = tokio::task::spawn_blocking(move || -> Result<_, String> {
        let daily = parse_daily(&get_json(&key, "GetRankAndTrafficStats", Some(&su))?);
        let queries = parse_stats(&get_json(&key, "GetQueryStats", Some(&su))?, false);
        let pages = parse_stats(&get_json(&key, "GetPageStats", Some(&su))?, true);
        let crawl = get_json(&key, "GetCrawlStats", Some(&su)).ok().map(|v| parse_crawl(&v)).unwrap_or_default();
        let backlinks = get_json(&key, "GetLinkCounts", Some(&su)).ok().map(|v| parse_backlinks(&v));
        Ok((daily, queries, pages, crawl, backlinks))
    })
    .await
    .map_err(|e| e.to_string())??;

    let (daily, queries, pages, crawl, backlinks) = fetched;
    let site_check = site_url.to_string();
    let max_date = daily
        .iter()
        .map(|d| d.date.as_str())
        .chain(queries.iter().map(|q| q.date.as_str()))
        .max()
        .map(str::to_string);

    state
        .db
        .run(move |conn| {
            let current: Option<String> = conn
                .query_row("SELECT site_url FROM bing_site WHERE website_id = ?1", [wid], |r| r.get(0))
                .optional()?;
            if current.as_deref() != Some(site_check.as_str()) {
                return Ok(());
            }
            let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            for d in &daily {
                tx.execute(
                    "INSERT OR REPLACE INTO bing_daily (website_id, date, clicks, impressions) VALUES (?1, ?2, ?3, ?4)",
                    params![wid, d.date, d.clicks, d.impressions],
                )?;
            }
            for q in &queries {
                tx.execute(
                    "INSERT OR REPLACE INTO bing_query (website_id, date, query, clicks, impressions, click_pos, imp_pos)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![wid, q.date, q.key, q.clicks, q.impressions, q.click_pos, q.imp_pos],
                )?;
            }
            for p in &pages {
                tx.execute(
                    "INSERT OR REPLACE INTO bing_page (website_id, date, page, clicks, impressions, click_pos, imp_pos)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![wid, p.date, p.key, p.clicks, p.impressions, p.click_pos, p.imp_pos],
                )?;
            }
            for c in &crawl {
                tx.execute(
                    "INSERT OR REPLACE INTO bing_crawl
                     (website_id, date, crawled_pages, crawl_errors, in_index, in_links, blocked_by_robots, code_2xx, code_3xx, code_4xx, code_5xx)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                    params![
                        wid,
                        c.date,
                        c.crawled_pages,
                        c.crawl_errors,
                        c.in_index,
                        c.in_links,
                        c.blocked_by_robots,
                        c.code_2xx,
                        c.code_3xx,
                        c.code_4xx,
                        c.code_5xx
                    ],
                )?;
            }
            if let Some(links) = &backlinks {
                tx.execute("DELETE FROM bing_backlink WHERE website_id = ?1", [wid])?;
                for (dom, cnt) in links {
                    tx.execute(
                        "INSERT OR REPLACE INTO bing_backlink (website_id, domain, count) VALUES (?1, ?2, ?3)",
                        params![wid, dom, cnt],
                    )?;
                }
            }
            tx.execute(
                "UPDATE bing_site SET synced_at = ?2, data_until = coalesce(?3, data_until), error = NULL WHERE website_id = ?1",
                params![wid, now_ms(), max_date],
            )?;
            tx.commit()?;
            Ok(())
        })
        .await
        .map_err(|e: AppError| e.to_string())
}

pub fn spawn(state: AppState) {
    tokio::spawn(async move {
        loop {
            let jobs: Option<(String, Vec<(i64, String, Option<i64>, bool)>)> = state
                .db
                .run(|conn| {
                    let Some(key) = load_api_key(conn)? else { return Ok(None) };
                    let mut st = conn.prepare(
                        "SELECT b.website_id, b.site_url, b.synced_at, b.error IS NOT NULL
                         FROM bing_site b JOIN website w ON w.id = b.website_id
                         WHERE w.deleted_at IS NULL",
                    )?;
                    let rows = st
                        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
                        .collect::<Result<Vec<_>, _>>()?;
                    Ok(Some((key, rows)))
                })
                .await
                .unwrap_or(None);

            if let Some((api_key, sites)) = jobs {
                let now = now_ms();
                let due: Vec<(i64, String)> = sites
                    .into_iter()
                    .filter(|(_, _, synced_at, has_err)| match synced_at {
                        None => true,
                        Some(t) => now - t >= if *has_err { RETRY_AFTER_ERROR_MS } else { SYNC_EVERY_MS },
                    })
                    .map(|(wid, url, _, _)| (wid, url))
                    .collect();

                if !due.is_empty() {
                    state.bing.running.store(true, Ordering::Relaxed);
                    for (wid, site_url) in due {
                        if let Err(err) = sync_site(&state, &api_key, wid, &site_url).await {
                            tracing::warn!("bing sync failed for {site_url}: {err}");
                            let _ = state
                                .db
                                .run(move |conn| {
                                    conn.execute(
                                        "UPDATE bing_site SET synced_at = ?2, error = ?3 WHERE website_id = ?1",
                                        params![wid, now_ms(), err],
                                    )?;
                                    Ok(())
                                })
                                .await;
                        }
                    }
                    state.bing.running.store(false, Ordering::Relaxed);
                }
            }

            tokio::select! {
                _ = state.bing.wake.notified() => {},
                _ = tokio::time::sleep(Duration::from_secs(3600)) => {},
            }
        }
    });
}
