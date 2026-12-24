//! Website analytics endpoints: stats, pageviews series, metrics, realtime, etc.
//! Response shapes follow Umami's API.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::{Path, Query, State};
use rusqlite::params_from_iter;
use rusqlite::types::Value as SqlValue;
use serde_json::{Value, json};

use super::auth::{AuthUser, iso};
use super::filters::{Filters, column_for};
use super::websites::website_for;
use crate::error::{ApiResult, AppError};
use crate::state::AppState;

type Q = Query<HashMap<String, String>>;

/// Excludes custom events (2) — matches Umami's `event_type NOT IN (2, 5)`.
const VIEWS: &str = " AND e.event_type != 2";

pub fn stats_query(conn: &rusqlite::Connection, website: i64, f: &Filters) -> rusqlite::Result<Value> {
    let mut params = Vec::new();
    let from = f.from_where(website, false, "", &mut params);
    let sql = format!(
        "SELECT coalesce(sum(c), 0), count(DISTINCT session_id), count(*),
                coalesce(sum(CASE WHEN c = 1 AND has_custom = 0 THEN 1 ELSE 0 END), 0),
                coalesce(sum((max_t - min_t) / 1000), 0)
         FROM (
           SELECT e.session_id, e.visit_id,
             sum(CASE WHEN e.event_type != 2 THEN 1 ELSE 0 END) AS c,
             min(CASE WHEN e.event_type != 2 THEN e.created_at END) AS min_t,
             max(CASE WHEN e.event_type != 2 THEN e.created_at END) AS max_t,
             max(CASE WHEN e.event_type = 2 AND is_404_event(e.event_name) = 0 THEN 1 ELSE 0 END) AS has_custom
           {from}
           GROUP BY e.session_id, e.visit_id
           HAVING c > 0
         )"
    );
    conn.query_row(&sql, params_from_iter(params.iter()), |r| {
        Ok(json!({
            "pageviews": r.get::<_, i64>(0)?,
            "visitors": r.get::<_, i64>(1)?,
            "visits": r.get::<_, i64>(2)?,
            "bounces": r.get::<_, i64>(3)?,
            "totaltime": r.get::<_, i64>(4)?,
        }))
    })
}

pub async fn stats(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), true)?;
    let (cs, ce) = f.compare_range();
    let cf = f.with_range(cs, ce);
    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let mut data = stats_query(conn, wid, &f)?;
            let comparison = stats_query(conn, wid, &cf)?;
            data["comparison"] = comparison;
            Ok(data)
        })
        .await?;
    Ok(Json(out))
}

pub fn series(conn: &rusqlite::Connection, website: i64, f: &Filters) -> rusqlite::Result<(Vec<Value>, Vec<Value>)> {
    let mut params = vec![SqlValue::Text(f.unit.clone()), SqlValue::Text(f.tz.clone())];
    let from = f.from_where(website, false, VIEWS, &mut params);
    let sql = format!("SELECT tzb(e.created_at, ?, ?) AS x, count(*), count(DISTINCT e.session_id) {from} GROUP BY x ORDER BY x");
    let mut stmt = conn.prepare(&sql)?;
    let mut pageviews = Vec::new();
    let mut sessions = Vec::new();
    let mut rows = stmt.query(params_from_iter(params.iter()))?;
    while let Some(r) = rows.next()? {
        let x: String = r.get(0)?;
        pageviews.push(json!({ "x": x, "y": r.get::<_, i64>(1)? }));
        sessions.push(json!({ "x": x, "y": r.get::<_, i64>(2)? }));
    }
    Ok((pageviews, sessions))
}

pub async fn pageviews(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), true)?;
    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let (pageviews, sessions) = series(conn, wid, &f)?;
            if f.compare.is_some() {
                let (cs, ce) = f.compare_range();
                let (cp, csess) = series(conn, wid, &f.with_range(cs, ce))?;
                return Ok(json!({
                    "pageviews": pageviews, "sessions": sessions,
                    "startDate": iso(f.start), "endDate": iso(f.end),
                    "compare": { "pageviews": cp, "sessions": csess, "startDate": iso(cs), "endDate": iso(ce) }
                }));
            }
            Ok(json!({ "pageviews": pageviews, "sessions": sessions }))
        })
        .await?;
    Ok(Json(out))
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

const SESSION_TYPES: [&str; 9] = ["browser", "os", "device", "screen", "language", "country", "region", "city", "distinctId"];

fn metric_rows(conn: &rusqlite::Connection, sql: &str, params: &[SqlValue], with_country: bool) -> rusqlite::Result<Vec<Value>> {
    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt.query(params_from_iter(params.iter()))?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let x: Option<String> = r.get(0)?;
        let y: i64 = r.get(1)?;
        if with_country {
            out.push(json!({ "x": x, "y": y, "country": r.get::<_, Option<String>>(2)? }));
        } else {
            out.push(json!({ "x": x, "y": y }));
        }
    }
    Ok(out)
}

pub fn metrics_query(conn: &rusqlite::Connection, website: i64, kind: &str, f: &Filters, limit: i64, offset: i64) -> Result<Vec<Value>, AppError> {
    let mut params = Vec::new();
    let page = format!(" LIMIT {limit} OFFSET {offset}");

    if kind == "channel" {
        return Ok(channel_metrics(conn, website, f)?);
    }

    if SESSION_TYPES.contains(&kind) {
        let (column, _) = column_for(kind).unwrap();
        let col = if kind == "language" { "lower(substr(s.language, 1, 2))".to_string() } else { format!("s.{column}") };
        let with_country = kind == "region" || kind == "city";
        let from = f.from_where(website, true, VIEWS, &mut params);
        let sql = format!(
            "SELECT {col} AS x, count(DISTINCT e.session_id) AS y{} {from} AND {col} != ''
             GROUP BY x{} ORDER BY y DESC, x{page}",
            if with_country { ", s.country" } else { "" },
            if with_country { ", s.country" } else { "" },
        );
        return Ok(metric_rows(conn, &sql, &params, with_country)?);
    }

    if kind == "event" {
        let from = f.from_where(website, false, " AND e.event_type = 2", &mut params);
        let sql = format!("SELECT e.event_name AS x, count(*) AS y {from} AND e.event_name != '' GROUP BY x ORDER BY y DESC, x{page}");
        return Ok(metric_rows(conn, &sql, &params, false)?);
    }

    if kind == "entry" || kind == "exit" {
        let agg = if kind == "entry" { "min" } else { "max" };
        let from = f.from_where(website, false, " AND e.event_type = 1", &mut params);
        let sql = format!(
            "SELECT x, count(DISTINCT session_id) AS y FROM (
               SELECT e.session_id, e.visit_id, {agg}(e.created_at), e.url_path AS x {from}
               GROUP BY e.session_id, e.visit_id
             ) WHERE x != '' GROUP BY x ORDER BY y DESC, x{page}"
        );
        return Ok(metric_rows(conn, &sql, &params, false)?);
    }

    let col = match kind {
        "fullPath" => "CASE WHEN coalesce(e.url_query, '') != '' THEN e.url_path || '?' || e.url_query ELSE e.url_path END".to_string(),
        _ => match column_for(kind) {
            Some((c, false)) => format!("e.{c}"),
            _ => return Err(AppError::bad_request(format!("Unknown metric type: {kind}"))),
        },
    };
    let from = f.from_where(website, false, VIEWS, &mut params);
    let sql = format!("SELECT {col} AS x, count(DISTINCT e.session_id) AS y {from} AND {col} != '' GROUP BY x ORDER BY y DESC, x{page}");
    Ok(metric_rows(conn, &sql, &params, false)?)
}

pub async fn metrics(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let mut f = Filters::parse(&q, Some(&website), true)?;
    let kind = q.get("type").cloned().ok_or_else(|| AppError::bad_request("Missing type"))?;
    let limit = q.get("limit").and_then(|v| v.parse().ok()).unwrap_or(500i64).clamp(1, 10_000);
    let offset = q.get("offset").and_then(|v| v.parse().ok()).unwrap_or(0i64).max(0);
    if let Some(search) = f.search.clone()
        && let Some((column, session)) = column_for(&kind) {
            f.conds.push(super::filters::Cond {
                column,
                session,
                op: super::filters::Op::Contains,
                values: vec![search],
            });
        }
    let wid = website.id;
    let out = state.db.run(move |conn| metrics_query(conn, wid, &kind, &f, limit, offset)).await?;
    Ok(Json(Value::Array(out)))
}

// --- Channels (same rules as Umami's getChannelMetrics) ---

const SEARCH_DOMAINS: &[&str] = &["baidu.com", "bing.com", "duckduckgo.com", "ecosia.org", "google.", "msn.com", "search.brave.com", "yandex."];
const SOCIAL_DOMAINS: &[&str] = &[
    "bsky.app", "facebook.com", "fb.com", "ig.com", "instagram.com", "linkedin.", "news.ycombinator.com", "pinterest.", "reddit.",
    "snapchat.", "t.co", "threads.net", "tiktok.", "twitter.com", "x.com",
];
const LLM_DOMAINS: &[&str] = &["chatgpt.com", "claude.ai", "copilot.microsoft.com", "gemini.google.com", "meta.ai", "perplexity.ai"];
const SHOPPING_DOMAINS: &[&str] = &[
    "alibaba.com", "aliexpress.com", "amazon.", "bestbuy.com", "ebay.com", "etsy.com", "newegg.com", "target.com", "walmart.com",
];
const EMAIL_DOMAINS: &[&str] = &["gmail.", "hotmail.", "mail.yahoo.", "outlook.", "proton.me", "protonmail."];
const VIDEO_DOMAINS: &[&str] = &["twitch.", "youtube."];
const PAID_AD_PARAMS: &[&str] = &[
    "ad_id=", "aid=", "dclid=", "epik=", "gclid=", "li_fat_id=", "msclkid=", "ob_click_id=", "pc_id=", "rdt_cid=", "scid=", "ttclid=",
    "twclid=", "utm_medium=cpc", "utm_medium=paid", "utm_medium=paid_social", "utm_source=google",
];

fn has_any(value: &str, list: &[&str]) -> bool {
    !value.is_empty() && list.iter().any(|d| value.contains(d))
}

pub fn classify_channel(referrer: &str, query: &str, medium: &str, source: &str, hostname: &str) -> &'static str {
    let medium_l = medium.to_ascii_lowercase();
    let source_l = source.to_ascii_lowercase();
    let paid = medium_l.starts_with('p') || medium_l.contains("ppc") || medium_l.contains("retargeting") || medium_l.contains("paid");
    let pick = |paid_v: &'static str, organic_v: &'static str| if paid { paid_v } else { organic_v };
    let host = hostname.strip_prefix("www.").unwrap_or(hostname);
    if referrer.is_empty() && query.is_empty() {
        "direct"
    } else if has_any(query, PAID_AD_PARAMS) {
        "paidAds"
    } else if ["referral", "app", "link"].iter().any(|m| medium_l.contains(m)) {
        "referral"
    } else if medium_l.contains("affiliate") {
        "affiliate"
    } else if medium_l.contains("sms") || source_l.contains("sms") {
        "sms"
    } else if has_any(referrer, LLM_DOMAINS) {
        "llm"
    } else if has_any(referrer, SEARCH_DOMAINS) || medium_l.contains("organic") {
        pick("paidSearch", "organicSearch")
    } else if has_any(referrer, SOCIAL_DOMAINS) {
        pick("paidSocial", "organicSocial")
    } else if has_any(referrer, EMAIL_DOMAINS) || medium_l.contains("mail") {
        "email"
    } else if has_any(referrer, SHOPPING_DOMAINS) || medium_l.contains("shop") {
        pick("paidShopping", "organicShopping")
    } else if has_any(referrer, VIDEO_DOMAINS) || medium_l.contains("video") {
        pick("paidVideo", "organicVideo")
    } else if !referrer.is_empty() && referrer != host {
        "referral"
    } else {
        ""
    }
}

/// Calls `each(session, channel, referrer)` once per visit; the visit's first event decides.
fn visit_channels(
    conn: &rusqlite::Connection,
    website: i64,
    f: &Filters,
    mut each: impl FnMut(i64, &'static str, &str),
) -> rusqlite::Result<()> {
    let mut params = Vec::new();
    let from = f.from_where(website, false, VIEWS, &mut params);
    let sql = format!(
        "SELECT e.session_id, min(e.created_at), coalesce(e.referrer_domain, ''), coalesce(e.url_query, ''),
                coalesce(e.utm_medium, ''), coalesce(e.utm_source, ''), coalesce(e.hostname, '')
         {from} GROUP BY e.session_id, e.visit_id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query(params_from_iter(params.iter()))?;
    while let Some(r) = rows.next()? {
        let sid: i64 = r.get(0)?;
        let referrer: String = r.get(2)?;
        let query: String = r.get(3)?;
        let medium: String = r.get(4)?;
        let source: String = r.get(5)?;
        let hostname: String = r.get(6)?;
        let ch = classify_channel(&referrer, &query, &medium, &source, &hostname);
        each(sid, if ch.is_empty() { "direct" } else { ch }, &referrer);
    }
    Ok(())
}

/// Registrable domain of a referrer, so `l.instagram.com` and `m.facebook.com` count for
/// their website: `shop.example.co.uk` → `example.co.uk`, Android apps (`com.google.android.gm`)
/// → `google.com`.
pub fn source_site(referrer: &str) -> String {
    let host = referrer.trim().to_ascii_lowercase();
    let host = host.split(':').next().unwrap_or("").trim_matches('.');
    if host.parse::<std::net::IpAddr>().is_ok() {
        return host.to_string();
    }
    let p: Vec<&str> = host.split('.').collect();
    if p.len() > 2 && matches!(p[0], "com" | "org" | "net") {
        return format!("{}.{}", p[1], p[0]);
    }
    let two_part_tld = p.len() > 2
        && p[p.len() - 1].len() == 2
        && matches!(p[p.len() - 2], "co" | "com" | "org" | "net" | "ac" | "gov" | "edu");
    let keep = if two_part_tld { 3 } else { 2 };
    p[p.len().saturating_sub(keep)..].join(".")
}

/// Visitors per channel and website they came from. Nothing is listed by name here: any
/// website that shows up in the data gets its own row under the channel it belongs to.
pub fn source_metrics(conn: &rusqlite::Connection, website: i64, f: &Filters) -> rusqlite::Result<HashMap<(String, String), i64>> {
    let mut sets: HashMap<(String, String), HashSet<i64>> = HashMap::new();
    visit_channels(conn, website, f, |sid, channel, referrer| {
        if !referrer.is_empty() {
            sets.entry((channel.to_string(), source_site(referrer))).or_default().insert(sid);
        }
    })?;
    Ok(sets.into_iter().map(|(k, v)| (k, v.len() as i64)).collect())
}

fn channel_metrics(conn: &rusqlite::Connection, website: i64, f: &Filters) -> rusqlite::Result<Vec<Value>> {
    let mut sets: HashMap<&'static str, HashSet<i64>> = HashMap::new();
    visit_channels(conn, website, f, |sid, channel, _| {
        sets.entry(channel).or_default().insert(sid);
    })?;
    let mut out: Vec<(&str, usize)> = sets.into_iter().map(|(k, v)| (k, v.len())).collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    Ok(out.into_iter().map(|(x, y)| json!({ "x": x, "y": y })).collect())
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

pub async fn active(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(mut q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let now = crate::db::now_ms();
    let since = now - 5 * 60_000;
    q.insert("startAt".into(), since.to_string());
    q.insert("endAt".into(), now.to_string());
    let f = Filters::parse(&q, Some(&website), true)?;
    let wid = website.id;
    let visitors: i64 = state
        .db
        .run(move |conn| {
            let mut params = Vec::new();
            let from = f.from_where(wid, false, "", &mut params);
            Ok(conn.query_row(
                &format!("SELECT count(DISTINCT e.session_id) {from}"),
                params_from_iter(params.iter()),
                |r| r.get(0),
            )?)
        })
        .await?;
    Ok(Json(json!({ "visitors": visitors })))
}

pub async fn daterange(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let wid = website.id;
    let reset = website.reset_at.unwrap_or(0);
    let (min, max): (Option<i64>, Option<i64>) = state
        .db
        .run(move |conn| {
            Ok(conn.query_row(
                "SELECT min(created_at), max(created_at) FROM website_event WHERE website_id = ?1 AND created_at >= ?2",
                rusqlite::params![wid, reset],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .await?;
    Ok(Json(json!({ "startDate": min.map(iso), "endDate": max.map(iso) })))
}

/// Distinct values for a column (used by the filter UI).
pub async fn values(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), false)?;
    let kind = q.get("type").cloned().unwrap_or_default();
    let (column, session) = column_for(&kind).ok_or_else(|| AppError::bad_request("Unknown type"))?;
    let wid = website.id;
    let search = f.search.clone();
    let out = state
        .db
        .run(move |conn| {
            let col = format!("{}.{column}", if session { "s" } else { "e" });
            let mut params = Vec::new();
            let from = f.from_where(wid, session, "", &mut params);
            let search_sql = match &search {
                Some(s) => {
                    params.push(SqlValue::Text(format!("%{s}%")));
                    format!(" AND {col} LIKE ?")
                }
                None => String::new(),
            };
            let sql = format!(
                "SELECT {col} AS v, count(*) AS n {from} AND coalesce({col}, '') != ''{search_sql} GROUP BY v ORDER BY n DESC LIMIT 100"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(params_from_iter(params.iter()), |r| Ok(json!({ "value": r.get::<_, String>(0)? })))?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(Value::Array(out)))
}

// ---------------------------------------------------------------------------
// Realtime (last 30 minutes)
// ---------------------------------------------------------------------------

pub async fn realtime(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(mut q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let now = crate::db::now_ms();
    let start = (now / 60_000) * 60_000 - 30 * 60_000;
    q.insert("startAt".into(), start.to_string());
    q.insert("endAt".into(), now.to_string());
    q.insert("unit".into(), "minute".into());
    let f = Filters::parse(&q, Some(&website), true)?;
    let wid = website.id;

    let out = state
        .db
        .run(move |conn| {
            let (pageviews, sessions) = series(conn, wid, &f)?;

            // Unique visitors in the window (the per-minute series would double count).
            let mut vparams = Vec::new();
            let vfrom = f.from_where(wid, false, VIEWS, &mut vparams);
            let unique_visitors: i64 = conn.query_row(
                &format!("SELECT count(DISTINCT e.session_id) {vfrom}"),
                params_from_iter(vparams.iter()),
                |r| r.get(0),
            )?;

            let mut params = Vec::new();
            let from = f.from_where(wid, true, "", &mut params);
            let sql = format!(
                "SELECT s.session_id, e.event_name, e.created_at, s.browser, s.os, s.device, s.country, e.url_path,
                        e.referrer_domain, e.hostname
                 {from} ORDER BY e.created_at DESC LIMIT 100"
            );
            let mut stmt = conn.prepare(&sql)?;
            let mut rows = stmt.query(params_from_iter(params.iter()))?;
            let mut activity = Vec::new();
            while let Some(r) = rows.next()? {
                activity.push((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    r.get::<_, Option<String>>(9)?,
                ));
            }

            let mut countries: HashMap<String, i64> = HashMap::new();
            let mut urls: HashMap<String, i64> = HashMap::new();
            let mut referrers: HashMap<String, i64> = HashMap::new();
            let mut uniques = HashSet::new();
            let mut events = Vec::new();
            let mut event_count = 0;
            for (sid, name, created, browser, os, device, country, path, referrer, hostname) in activity.into_iter().rev() {
                let base = json!({
                    "sessionId": sid, "eventName": name, "createdAt": iso(created), "browser": browser, "os": os,
                    "device": device, "country": country, "urlPath": path, "referrerDomain": referrer, "hostname": hostname,
                });
                if uniques.insert(sid.clone()) {
                    if let Some(c) = &country {
                        *countries.entry(c.clone()).or_default() += 1;
                    }
                    let mut s = base.clone();
                    s["__type"] = json!("session");
                    events.push(s);
                }
                *urls.entry(path.clone()).or_default() += 1;
                if let Some(r) = &referrer {
                    *referrers.entry(r.clone()).or_default() += 1;
                }
                if name.is_some() {
                    event_count += 1;
                }
                let mut ev = base;
                ev["__type"] = json!(if name.is_some() { "event" } else { "pageview" });
                events.push(ev);
            }
            events.reverse();

            let total = |v: &Vec<Value>| v.iter().map(|p| p["y"].as_i64().unwrap_or(0)).sum::<i64>();
            Ok(json!({
                "countries": countries,
                "urls": urls,
                "referrers": referrers,
                "events": events,
                "series": { "views": pageviews, "visitors": sessions },
                "totals": {
                    "views": total(&pageviews),
                    "visitors": unique_visitors,
                    "events": event_count,
                    "countries": countries.len(),
                },
                "timestamp": crate::db::now_ms(),
            }))
        })
        .await?;
    Ok(Json(out))
}

#[cfg(test)]
mod tests {
    use super::source_site;

    #[test]
    fn referrers_are_grouped_by_website() {
        for (referrer, site) in [
            ("l.instagram.com", "instagram.com"),
            ("m.facebook.com", "facebook.com"),
            ("facebook.com", "facebook.com"),
            ("m.twitch.tv", "twitch.tv"),
            ("com.google.android.googlequicksearchbox", "google.com"),
            ("shop.example.co.uk", "example.co.uk"),
            ("Some-New-Network.social", "some-new-network.social"),
            ("192.168.0.10", "192.168.0.10"),
            ("localhost:3000", "localhost"),
        ] {
            assert_eq!(source_site(referrer), site);
        }
    }
}
