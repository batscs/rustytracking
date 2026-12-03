//! Search API: Google Search Console data joined with rustytracking's own visits, plus
//! the opportunities found in it, and the admin settings for the Google connection.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::{Path, Query, State};
use chrono::{Days, NaiveDate, TimeZone};
use rusqlite::types::Value as SqlValue;
use rusqlite::{OptionalExtension, params, params_from_iter};
use serde::Deserialize;
use serde_json::{Value, json};

use super::auth::{AuthUser, iso};
use super::goals::{goal_sql, load_goals};
use super::websites::{website_admin, website_for};
use crate::db;
use crate::error::{ApiResult, AppError};
use crate::search::{self, KEY_ACCOUNT, KEY_INSPECT, norm_path};
use crate::state::AppState;

type Q = Query<HashMap<String, String>>;

// ---------------------------------------------------------------------------
// Expected click rate by position
// ---------------------------------------------------------------------------

/// Typical share of searchers who click a result at this position (organic, all devices).
/// Rough industry averages; only used to estimate what a better position or snippet is worth.
pub fn ctr_at(pos: f64) -> f64 {
    const C: [f64; 20] = [
        0.28, 0.155, 0.11, 0.08, 0.06, 0.048, 0.038, 0.031, 0.026, 0.022, 0.016, 0.013, 0.011, 0.009, 0.008, 0.007, 0.006, 0.005, 0.005, 0.004,
    ];
    let p = pos.clamp(1.0, 20.0);
    let i = p.floor() as usize;
    if i >= 20 {
        return C[19];
    }
    C[i - 1] + (C[i] - C[i - 1]) * (p - i as f64)
}

// ---------------------------------------------------------------------------
// Aggregation helpers
// ---------------------------------------------------------------------------

#[derive(Default, Clone, Copy)]
struct Agg {
    clicks: i64,
    impressions: i64,
    pos_w: f64,
}

impl Agg {
    fn add(&mut self, c: i64, i: i64, pos_w: f64) {
        self.clicks += c;
        self.impressions += i;
        self.pos_w += pos_w;
    }
    fn pos(&self) -> f64 {
        if self.impressions > 0 { self.pos_w / self.impressions as f64 } else { 0.0 }
    }
    fn ctr(&self) -> f64 {
        if self.impressions > 0 { self.clicks as f64 / self.impressions as f64 } else { 0.0 }
    }
    fn json(&self) -> Value {
        json!({ "clicks": self.clicks, "impressions": self.impressions, "ctr": self.ctr(), "position": round1(self.pos()) })
    }
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

fn day(d: NaiveDate) -> String {
    d.to_string()
}

/// Visits that started from Google, per landing page (rustytracking data).
#[derive(Default)]
struct Landing {
    visitors: HashSet<i64>,
    visits: i64,
    bounces: i64,
    time: i64,
    converted: HashSet<i64>,
}

fn is_google(domain: &str) -> bool {
    let d = domain.to_ascii_lowercase();
    let d = d.strip_prefix("www.").unwrap_or(&d);
    d.starts_with("google.") || d.contains("googlequicksearchbox") || (d.contains(".google.") && !d.starts_with("mail.") && !d.starts_with("docs."))
}

fn google_landings(conn: &rusqlite::Connection, wid: i64, start: i64, end: i64) -> rusqlite::Result<(HashMap<String, Landing>, bool)> {
    // Entry page and referrer of each visit (SQLite takes bare columns from the min() row).
    let mut entries: HashMap<(i64, i64), String> = HashMap::new();
    {
        let mut st = conn.prepare(
            "SELECT session_id, visit_id, min(created_at), url_path, coalesce(referrer_domain, '') FROM website_event
             WHERE website_id = ?1 AND created_at BETWEEN ?2 AND ?3 AND event_type != 2 GROUP BY session_id, visit_id",
        )?;
        let mut rows = st.query(params![wid, start, end])?;
        while let Some(r) = rows.next()? {
            let referrer: String = r.get(4)?;
            if is_google(&referrer) {
                entries.insert((r.get(0)?, r.get(1)?), norm_path(&r.get::<_, String>(3)?));
            }
        }
    }
    let mut out: HashMap<String, Landing> = HashMap::new();
    if entries.is_empty() {
        return Ok((out, false));
    }
    {
        let mut st = conn.prepare(
            "SELECT session_id, visit_id, sum(CASE WHEN event_type != 2 THEN 1 ELSE 0 END),
                    min(CASE WHEN event_type != 2 THEN created_at END), max(CASE WHEN event_type != 2 THEN created_at END),
                    max(CASE WHEN event_type = 2 THEN 1 ELSE 0 END)
             FROM website_event WHERE website_id = ?1 AND created_at BETWEEN ?2 AND ?3 GROUP BY session_id, visit_id",
        )?;
        let mut rows = st.query(params![wid, start, end])?;
        while let Some(r) = rows.next()? {
            let key: (i64, i64) = (r.get(0)?, r.get(1)?);
            let Some(page) = entries.get(&key) else { continue };
            let views: i64 = r.get(2)?;
            let (t0, t1): (Option<i64>, Option<i64>) = (r.get(3)?, r.get(4)?);
            let custom: i64 = r.get(5)?;
            let l = out.entry(page.clone()).or_default();
            l.visitors.insert(key.0);
            l.visits += 1;
            if views == 1 && custom == 0 {
                l.bounces += 1;
            }
            l.time += (t1.unwrap_or(0) - t0.unwrap_or(0)) / 1000;
        }
    }
    let goals: Vec<_> = load_goals(conn, wid)?.into_iter().map(|(g, _)| g).collect();
    if !goals.is_empty() {
        let mut params: Vec<SqlValue> = vec![SqlValue::Integer(wid), SqlValue::Integer(start), SqlValue::Integer(end)];
        let conds = goals.iter().map(|g| goal_sql(g, &mut params)).collect::<Vec<_>>().join(" OR ");
        let sql = format!(
            "SELECT e.session_id, e.visit_id FROM website_event e WHERE e.website_id = ? AND e.created_at BETWEEN ? AND ? AND ({conds})
             GROUP BY e.session_id, e.visit_id"
        );
        let mut st = conn.prepare(&sql)?;
        let mut rows = st.query(params_from_iter(params.iter()))?;
        while let Some(r) = rows.next()? {
            let key: (i64, i64) = (r.get(0)?, r.get(1)?);
            if let Some(page) = entries.get(&key)
                && let Some(l) = out.get_mut(page)
            {
                l.converted.insert(key.0);
            }
        }
    }
    Ok((out, !goals.is_empty()))
}

/// Visitors per page from all sources (for pages missing from Google's index).
fn visitors_per_page(conn: &rusqlite::Connection, wid: i64, start: i64, end: i64) -> rusqlite::Result<HashMap<String, i64>> {
    let mut st = conn.prepare(
        "SELECT url_path, count(DISTINCT session_id) FROM website_event
         WHERE website_id = ?1 AND created_at BETWEEN ?2 AND ?3 AND event_type != 2 GROUP BY url_path",
    )?;
    let mut out: HashMap<String, i64> = HashMap::new();
    let mut rows = st.query(params![wid, start, end])?;
    while let Some(r) = rows.next()? {
        *out.entry(norm_path(&r.get::<_, String>(0)?)).or_default() += r.get::<_, i64>(1)?;
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

struct SiteRow {
    property: String,
    synced_at: Option<i64>,
    synced_until: Option<String>,
    inspected_at: Option<i64>,
    error: Option<String>,
}

fn site_row(conn: &rusqlite::Connection, wid: i64) -> rusqlite::Result<Option<SiteRow>> {
    conn.query_row(
        "SELECT property, synced_at, synced_until, inspected_at, error FROM gsc_site WHERE website_id = ?1",
        [wid],
        |r| Ok(SiteRow { property: r.get(0)?, synced_at: r.get(1)?, synced_until: r.get(2)?, inspected_at: r.get(3)?, error: r.get(4)? }),
    )
    .optional()
}

struct Range {
    start: NaiveDate,
    end: NaiveDate,
    prev_start: NaiveDate,
    prev_end: NaiveDate,
    /// The same days as epoch ms in the viewer's timezone (for rustytracking's own data).
    start_ms: i64,
    end_ms: i64,
    days: i64,
}

fn parse_range(q: &HashMap<String, String>, until: Option<&str>) -> Result<Range, AppError> {
    let tz = db::parse_tz(q.get("timezone").map(String::as_str).unwrap_or("UTC"));
    let now = db::now_ms();
    let end_ms: i64 = q.get("endAt").and_then(|v| v.parse().ok()).unwrap_or(now);
    let start_ms: i64 = q.get("startAt").and_then(|v| v.parse().ok()).unwrap_or(end_ms - 28 * 86_400_000);
    let to_date = |ms: i64| tz.timestamp_millis_opt(ms).single().map(|d| d.date_naive());
    let start = to_date(start_ms).ok_or_else(|| AppError::bad_request("Invalid range"))?;
    let mut end = to_date(end_ms).ok_or_else(|| AppError::bad_request("Invalid range"))?;
    // Google lags 2–3 days; compare only days it has data for.
    if let Some(u) = until.and_then(|u| NaiveDate::parse_from_str(u, "%Y-%m-%d").ok()) {
        end = end.min(u);
    }
    let end = end.max(start);
    let days = (end - start).num_days() + 1;
    let prev_end = start - Days::new(1);
    let prev_start = prev_end - Days::new(days as u64 - 1);
    let ms = |d: NaiveDate, h: u32, m: u32, s: u32, milli: u32| {
        tz.from_local_datetime(&d.and_hms_milli_opt(h, m, s, milli).unwrap()).earliest().map(|x| x.timestamp_millis()).unwrap_or(0)
    };
    Ok(Range { start, end, prev_start, prev_end, start_ms: ms(start, 0, 0, 0, 0), end_ms: ms(end, 23, 59, 59, 999), days })
}

fn totals(conn: &rusqlite::Connection, wid: i64, a: NaiveDate, b: NaiveDate) -> rusqlite::Result<Agg> {
    conn.query_row(
        "SELECT coalesce(sum(clicks), 0), coalesce(sum(impressions), 0), coalesce(sum(position * impressions), 0)
         FROM gsc_day WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3",
        params![wid, day(a), day(b)],
        |r| Ok(Agg { clicks: r.get(0)?, impressions: r.get(1)?, pos_w: r.get(2)? }),
    )
}

struct Data {
    cur: Agg,
    prev: Agg,
    queries: HashMap<String, Agg>,
    prev_queries: HashMap<String, Agg>,
    /// query -> page -> numbers
    query_pages: HashMap<String, HashMap<String, Agg>>,
    pages: HashMap<String, Agg>,
    landings: HashMap<String, Landing>,
    has_goals: bool,
    index: Vec<(String, String, Option<String>, i64)>,
    page_visitors: HashMap<String, i64>,
}

fn load_data(conn: &rusqlite::Connection, wid: i64, r: &Range) -> rusqlite::Result<Data> {
    let cur = totals(conn, wid, r.start, r.end)?;
    let prev = totals(conn, wid, r.prev_start, r.prev_end)?;
    let mut queries: HashMap<String, Agg> = HashMap::new();
    let mut pages: HashMap<String, Agg> = HashMap::new();
    let mut query_pages: HashMap<String, HashMap<String, Agg>> = HashMap::new();
    {
        let mut st = conn.prepare(
            "SELECT query, page, sum(clicks), sum(impressions), sum(position * impressions) FROM gsc_query
             WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3 GROUP BY query, page",
        )?;
        let mut rows = st.query(params![wid, day(r.start), day(r.end)])?;
        while let Some(row) = rows.next()? {
            let (q, p): (String, String) = (row.get(0)?, row.get(1)?);
            let (c, i, w): (i64, i64, f64) = (row.get(2)?, row.get(3)?, row.get(4)?);
            queries.entry(q.clone()).or_default().add(c, i, w);
            pages.entry(p.clone()).or_default().add(c, i, w);
            query_pages.entry(q).or_default().entry(p).or_default().add(c, i, w);
        }
    }
    let mut prev_queries: HashMap<String, Agg> = HashMap::new();
    {
        let mut st = conn.prepare(
            "SELECT query, sum(clicks), sum(impressions), sum(position * impressions) FROM gsc_query
             WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3 GROUP BY query",
        )?;
        let mut rows = st.query(params![wid, day(r.prev_start), day(r.prev_end)])?;
        while let Some(row) = rows.next()? {
            prev_queries.insert(row.get(0)?, Agg { clicks: row.get(1)?, impressions: row.get(2)?, pos_w: row.get(3)? });
        }
    }
    let (landings, has_goals) = google_landings(conn, wid, r.start_ms, r.end_ms)?;
    let index = {
        let mut st = conn.prepare("SELECT page, verdict, coverage, checked_at FROM gsc_index WHERE website_id = ?1")?;
        st.query_map([wid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<Result<Vec<_>, _>>()?
    };
    let page_visitors = if index.iter().any(|(_, v, ..)| v != "PASS") { visitors_per_page(conn, wid, r.start_ms, r.end_ms)? } else { HashMap::new() };
    Ok(Data { cur, prev, queries, prev_queries, query_pages, pages, landings, has_goals, index, page_visitors })
}

/// The page that gets most of a query's clicks (or impressions).
fn top_page(d: &Data, q: &str) -> Option<String> {
    d.query_pages.get(q)?.iter().max_by_key(|(_, a)| (a.clicks, a.impressions)).map(|(p, _)| p.clone())
}

/// Share of Google visitors of a landing page that reached a goal (None without goals or with
/// too few visitors for a meaningful rate).
fn conv_rate(d: &Data, page: &str) -> Option<f64> {
    if !d.has_goals {
        return None;
    }
    let l = d.landings.get(page)?;
    (l.visitors.len() >= 30).then(|| l.converted.len() as f64 / l.visitors.len() as f64)
}

/// Opportunities, most valuable first. `impact` is an estimate in extra clicks per month,
/// used to rank different kinds against each other.
fn opportunities(d: &Data, days: i64) -> Vec<Value> {
    let m = 30.0 / days.max(1) as f64;
    let mut out: Vec<(f64, Value)> = Vec::new();
    let dropping = |q: &String, a: &Agg| {
        d.prev_queries.get(q).is_some_and(|p| p.clicks as f64 * m >= 15.0 && (a.clicks as f64) <= 0.7 * p.clicks as f64 && a.pos() - p.pos() >= 0.8)
    };
    for (q, a) in &d.queries {
        // A query that is losing ground gets that card only; the reason matters more than the potential.
        if dropping(q, a) {
            continue;
        }
        let (pos, ctr, impr) = (a.pos(), a.ctr(), a.impressions as f64);
        let page = top_page(d, q);
        let rate = page.as_deref().and_then(|p| conv_rate(d, p));
        let with_conv = |mut v: Value, gain: f64| {
            if let Some(r) = rate {
                v["convRate"] = json!(r);
                v["extraConversions"] = json!((gain * r * 10.0).round() / 10.0);
            }
            v
        };
        // A weak click rate at a good position is a snippet problem, not a ranking problem.
        if pos <= 5.5 && impr * m >= 150.0 && ctr < 0.5 * ctr_at(pos) {
            let expected = ctr_at(pos);
            let gain = impr * (expected - ctr) * m;
            if gain >= 10.0 {
                let v = json!({ "kind": "snippet", "query": q, "page": page, "position": round1(pos), "impressions": a.impressions,
                                "clicks": a.clicks, "ctr": ctr, "expectedCtr": expected, "gain": gain.round() });
                out.push((gain, with_conv(v, gain)));
                continue;
            }
        }
        if pos > 3.5 && pos <= 15.0 && impr * m >= 100.0 {
            let target = ctr_at(3.0);
            let gain = (impr * (target - ctr)).max(0.0) * m;
            if gain >= 10.0 {
                let v = json!({ "kind": "nearTop", "query": q, "page": page, "position": round1(pos), "impressions": a.impressions,
                                "clicks": a.clicks, "ctr": ctr, "targetCtr": target, "gain": gain.round() });
                out.push((gain, with_conv(v, gain)));
            }
        }
    }
    for (q, a) in &d.queries {
        let Some(p) = d.prev_queries.get(q) else { continue };
        if dropping(q, a) {
            let lost = (p.clicks - a.clicks) as f64 * m;
            out.push((
                lost,
                json!({ "kind": "drop", "query": q, "page": top_page(d, q), "clicks": a.clicks, "prevClicks": p.clicks,
                        "position": round1(a.pos()), "prevPosition": round1(p.pos()), "impressions": a.impressions, "gain": lost.round() }),
            ));
        }
    }
    for (q, pages) in &d.query_pages {
        let total = d.queries.get(q).map(|a| a.impressions).unwrap_or(0);
        if (total as f64) * m < 150.0 {
            continue;
        }
        let mut strong: Vec<(&String, &Agg)> = pages.iter().filter(|(_, a)| a.impressions >= 10 && a.impressions as f64 >= 0.2 * total as f64).collect();
        if strong.len() >= 2 {
            strong.sort_by_key(|(_, a)| -a.impressions);
            let impact = total as f64 * m * 0.01;
            let list: Vec<Value> =
                strong.iter().take(3).map(|(p, a)| json!({ "page": p, "impressions": a.impressions, "clicks": a.clicks, "position": round1(a.pos()) })).collect();
            out.push((impact, json!({ "kind": "cannibal", "query": q, "impressions": total, "pages": list, "gain": impact.round() })));
        }
    }
    for (page, l) in &d.landings {
        let clicks = d.pages.get(page).map(|a| a.clicks).unwrap_or(0);
        if l.visits as f64 * m < 20.0 || clicks as f64 * m < 20.0 {
            continue;
        }
        let bounce = l.bounces as f64 / l.visits as f64;
        if bounce >= 0.65 {
            let impact = clicks as f64 * m * (bounce - 0.45);
            let mut v = json!({ "kind": "bounce", "page": page, "clicks": clicks, "visitors": l.visitors.len(), "bounceRate": bounce,
                                "duration": l.time / l.visits.max(1), "gain": impact.round() });
            if d.has_goals {
                v["conversions"] = json!(l.converted.len());
            }
            out.push((impact, v));
        }
    }
    for (page, verdict, coverage, checked) in &d.index {
        if verdict == "PASS" || intended_exclusion(coverage.as_deref()) {
            continue;
        }
        let visitors = d.page_visitors.get(page).copied().unwrap_or(0);
        if visitors < 5 {
            continue;
        }
        let impact = visitors as f64 * m * 0.3 + 5.0;
        out.push((impact, json!({ "kind": "index", "page": page, "verdict": verdict, "coverage": coverage, "visitors": visitors, "checkedAt": iso(*checked), "gain": impact.round() })));
    }
    out.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    out.into_iter().take(40).map(|(_, v)| v).collect()
}

/// Index states that are usually on purpose (cart, login, redirects, canonical duplicates).
fn intended_exclusion(coverage: Option<&str>) -> bool {
    let c = coverage.unwrap_or("").to_ascii_lowercase();
    ["noindex", "redirect", "alternate page", "not found", "404"].iter().any(|k| c.contains(k))
}

/// Good news worth a line: queries that moved into the top 10 or top 3.
fn rises(d: &Data, days: i64) -> Vec<Value> {
    let m = 30.0 / days.max(1) as f64;
    let mut out: Vec<(i64, Value)> = d
        .queries
        .iter()
        .filter_map(|(q, a)| {
            let p = d.prev_queries.get(q)?;
            let (now, before) = (a.pos(), p.pos());
            let into = if before > 10.5 && now <= 10.0 { 10 } else if before > 3.5 && now <= 3.0 { 3 } else { return None };
            (a.impressions as f64 * m >= 50.0).then(|| {
                (a.clicks, json!({ "query": q, "into": into, "position": round1(now), "prevPosition": round1(before), "clicks": a.clicks, "prevClicks": p.clicks }))
            })
        })
        .collect();
    out.sort_by_key(|(c, _)| -c);
    out.into_iter().take(10).map(|(_, v)| v).collect()
}

fn ctr_pos(a: &Agg) -> Value {
    json!({ "clicks": a.clicks, "impressions": a.impressions, "ctr": a.ctr(), "position": round1(a.pos()) })
}

fn dim_rows(conn: &rusqlite::Connection, wid: i64, dim: &str, r: &Range) -> rusqlite::Result<Vec<Value>> {
    let mut st = conn.prepare(
        "SELECT value, sum(clicks), sum(impressions), sum(position * impressions) FROM gsc_dim
         WHERE website_id = ?1 AND dim = ?2 AND date BETWEEN ?3 AND ?4 GROUP BY value ORDER BY sum(clicks) DESC, sum(impressions) DESC LIMIT 100",
    )?;
    st.query_map(params![wid, dim, day(r.start), day(r.end)], |row| {
        let a = Agg { clicks: row.get(1)?, impressions: row.get(2)?, pos_w: row.get(3)? };
        let mut v = a.json();
        v["x"] = json!(row.get::<_, String>(0)?.to_ascii_uppercase());
        Ok(v)
    })?
    .collect()
}

fn report(conn: &rusqlite::Connection, wid: i64, q: &HashMap<String, String>) -> Result<Value, AppError> {
    let configured = search::load_account(conn)?.is_some();
    let Some(site) = site_row(conn, wid)? else {
        return Ok(json!({ "connected": false, "configured": configured }));
    };
    let r = parse_range(q, site.synced_until.as_deref())?;
    let d = load_data(conn, wid, &r)?;
    let series = {
        let mut st = conn.prepare("SELECT date, clicks, impressions, position FROM gsc_day WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3 ORDER BY date")?;
        st.query_map(params![wid, day(r.start), day(r.end)], |row| {
            Ok(json!({ "date": row.get::<_, String>(0)?, "clicks": row.get::<_, i64>(1)?, "impressions": row.get::<_, i64>(2)?, "position": round1(row.get(3)?) }))
        })?
        .collect::<Result<Vec<_>, _>>()?
    };
    let mut queries: Vec<(&String, &Agg)> = d.queries.iter().collect();
    queries.sort_by_key(|(q, a)| (-a.clicks, -a.impressions, (*q).clone()));
    let queries: Vec<Value> = queries
        .into_iter()
        .take(250)
        .map(|(q, a)| {
            let mut v = ctr_pos(a);
            v["query"] = json!(q);
            v["page"] = json!(top_page(&d, q));
            if let Some(p) = d.prev_queries.get(q) {
                v["prevPosition"] = json!(round1(p.pos()));
                v["prevClicks"] = json!(p.clicks);
            }
            v
        })
        .collect();
    let mut pages: Vec<(&String, &Agg)> = d.pages.iter().collect();
    pages.sort_by_key(|(p, a)| (-a.clicks, -a.impressions, (*p).clone()));
    let pages: Vec<Value> = pages
        .into_iter()
        .take(150)
        .map(|(p, a)| {
            let mut v = ctr_pos(a);
            v["page"] = json!(p);
            if let Some(l) = d.landings.get(p) {
                v["visitors"] = json!(l.visitors.len());
                v["visits"] = json!(l.visits);
                v["bounceRate"] = json!(l.bounces as f64 / l.visits.max(1) as f64);
                v["duration"] = json!(l.time / l.visits.max(1));
                if d.has_goals {
                    v["conversions"] = json!(l.converted.len());
                }
            }
            v
        })
        .collect();
    let not_indexed = d.index.iter().filter(|(_, v, c, _)| v != "PASS" && !intended_exclusion(c.as_deref())).count();
    let index: Vec<Value> = d
        .index
        .iter()
        .filter(|(_, v, ..)| v != "PASS")
        .map(|(p, v, c, _)| {
            json!({ "page": p, "verdict": v, "coverage": c, "visitors": d.page_visitors.get(p).copied().unwrap_or(0), "intended": intended_exclusion(c.as_deref()) })
        })
        .collect();
    Ok(json!({
        "connected": true,
        "configured": configured,
        "property": site.property,
        "syncedAt": site.synced_at.map(iso),
        "dataUntil": site.synced_until,
        "inspectedAt": site.inspected_at.map(iso),
        "error": site.error,
        "range": { "start": day(r.start), "end": day(r.end), "days": r.days },
        "totals": ctr_pos(&d.cur),
        "prev": ctr_pos(&d.prev),
        "googleVisitors": d.landings.values().map(|l| l.visitors.len()).sum::<usize>(),
        "conversions": if d.has_goals { json!(d.landings.values().map(|l| l.converted.len()).sum::<usize>()) } else { Value::Null },
        "series": series,
        "queries": queries,
        "pages": pages,
        "countries": dim_rows(conn, wid, "country", &r)?,
        "devices": dim_rows(conn, wid, "device", &r)?,
        "opportunities": opportunities(&d, r.days),
        "rises": rises(&d, r.days),
        "indexChecked": d.index.len(),
        "notIndexed": not_indexed,
        "index": index,
    }))
}

pub async fn website_report(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let w = website_for(&state, &user, &id)?;
    let wid = w.id;
    let out = state.db.run(move |conn| report(conn, wid, &q)).await?;
    Ok(Json(out))
}

/// All websites with Search Console data the user can see, side by side.
pub async fn overview(State(state): State<AppState>, user: AuthUser, Query(q): Q) -> ApiResult<Json<Value>> {
    if user.share.is_some() {
        return Err(AppError::unauthorized());
    }
    let visible: Vec<(i64, String)> = state
        .websites
        .read()
        .unwrap()
        .values()
        .filter(|w| !w.pending && (user.is_admin() || w.user_id.as_deref() == Some(user.id.as_str()) || w.viewers.iter().any(|v| *v == user.id)))
        .map(|w| (w.id, w.uuid.clone()))
        .collect();
    let out = state
        .db
        .run(move |conn| {
            let configured = search::load_account(conn)?.is_some();
            let mut sites = Vec::new();
            let mut opps = Vec::new();
            let mut changes = Vec::new();
            let mut unmapped = Vec::new();
            let (mut cur, mut prev) = (Agg::default(), Agg::default());
            let mut not_indexed = 0;
            for (wid, uuid) in visible {
                let (name, domain): (String, Option<String>) = conn.query_row("SELECT name, domain FROM website WHERE id = ?1", [wid], |r| Ok((r.get(0)?, r.get(1)?)))?;
                let Some(site) = site_row(conn, wid)? else {
                    unmapped.push(json!({ "id": uuid, "name": name, "domain": domain }));
                    continue;
                };
                let r = parse_range(&q, site.synced_until.as_deref())?;
                let d = load_data(conn, wid, &r)?;
                let list = opportunities(&d, r.days);
                let top = d.queries.iter().max_by_key(|(_, a)| (a.clicks, a.impressions)).map(|(q, _)| q.clone());
                let ni = d.index.iter().filter(|(_, v, c, _)| v != "PASS" && !intended_exclusion(c.as_deref())).count();
                not_indexed += ni;
                cur.add(d.cur.clicks, d.cur.impressions, d.cur.pos_w);
                prev.add(d.prev.clicks, d.prev.impressions, d.prev.pos_w);
                let site_ref = json!({ "id": uuid, "name": name });
                for o in list.iter().take(5) {
                    let mut o = o.clone();
                    o["website"] = site_ref.clone();
                    opps.push(o);
                }
                for o in list.iter().filter(|o| o["kind"] == "drop").take(3) {
                    changes.push(json!({ "type": "drop", "website": site_ref, "query": o["query"], "position": o["position"], "prevPosition": o["prevPosition"], "clicks": o["clicks"], "prevClicks": o["prevClicks"] }));
                }
                for x in rises(&d, r.days).into_iter().take(3) {
                    let mut x = x;
                    x["type"] = json!("rise");
                    x["website"] = site_ref.clone();
                    changes.push(x);
                }
                if d.prev.clicks >= 50 && (d.cur.clicks as f64) < 0.75 * d.prev.clicks as f64 {
                    changes.push(json!({ "type": "siteDrop", "website": site_ref, "clicks": d.cur.clicks, "prevClicks": d.prev.clicks }));
                }
                if ni > 0 {
                    changes.push(json!({ "type": "index", "website": site_ref, "count": ni }));
                }
                sites.push(json!({
                    "id": uuid, "name": name, "domain": domain, "property": site.property, "error": site.error,
                    "dataUntil": site.synced_until, "totals": ctr_pos(&d.cur), "prev": ctr_pos(&d.prev),
                    "topQuery": top, "opportunities": list.len(),
                    "gain": list.iter().filter_map(|o| o["gain"].as_f64()).sum::<f64>().round(),
                    "notIndexed": ni,
                }));
            }
            sites.sort_by_key(|s| -s["totals"]["clicks"].as_i64().unwrap_or(0));
            opps.sort_by(|a, b| b["gain"].as_f64().partial_cmp(&a["gain"].as_f64()).unwrap_or(std::cmp::Ordering::Equal));
            opps.truncate(12);
            Ok(json!({
                "configured": configured,
                "totals": ctr_pos(&cur),
                "prev": ctr_pos(&prev),
                "notIndexed": not_indexed,
                "sites": sites,
                "unmapped": unmapped,
                "opportunities": opps,
                "changes": changes,
            }))
        })
        .await?;
    Ok(Json(out))
}

// ---------------------------------------------------------------------------
// Settings (admin)
// ---------------------------------------------------------------------------

fn require_admin(user: &AuthUser) -> Result<(), AppError> {
    if user.share.is_none() && user.is_admin() { Ok(()) } else { Err(AppError::unauthorized()) }
}

pub async fn get_settings(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    let (account, inspect, sites) = state
        .db
        .run(|conn| {
            let mut st = conn.prepare(
                "SELECT w.website_id, w.name, w.domain, g.property, g.synced_at, g.synced_until, g.error, g.inspected_at,
                        (SELECT count(*) FROM gsc_day d WHERE d.website_id = w.id)
                 FROM website w LEFT JOIN gsc_site g ON g.website_id = w.id
                 WHERE w.deleted_at IS NULL AND w.pending = 0 ORDER BY w.name COLLATE NOCASE",
            )?;
            let sites = st
                .query_map([], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "domain": r.get::<_, Option<String>>(2)?,
                        "property": r.get::<_, Option<String>>(3)?, "syncedAt": r.get::<_, Option<i64>>(4)?.map(iso),
                        "dataUntil": r.get::<_, Option<String>>(5)?, "error": r.get::<_, Option<String>>(6)?,
                        "inspectedAt": r.get::<_, Option<i64>>(7)?.map(iso), "days": r.get::<_, i64>(8)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok((search::load_account(conn)?, db::get_kv(conn, "setting", KEY_INSPECT)?, sites))
        })
        .await?;
    let (properties, properties_error) = match &account {
        None => (Value::Null, Value::Null),
        Some(acc) => {
            let (acc, st) = (acc.clone(), state.clone());
            let res = tokio::task::spawn_blocking(move || search::access_token(&st.search, &acc).and_then(|t| search::list_properties(&t)))
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
            match res {
                Ok(list) => (json!(list.iter().map(|(u, p)| json!({ "url": u, "permission": p })).collect::<Vec<_>>()), Value::Null),
                Err(e) => (json!([]), json!(e)),
            }
        }
    };
    Ok(Json(json!({
        "configured": account.is_some(),
        "clientEmail": account.as_ref().map(|a| a.client_email.clone()),
        "projectId": account.as_ref().and_then(|a| a.project_id.clone()),
        "inspect": inspect.as_deref() != Some("0"),
        "running": state.search.running.load(std::sync::atomic::Ordering::Relaxed),
        "websites": sites,
        "properties": properties,
        "propertiesError": properties_error,
    })))
}

#[derive(Deserialize)]
pub struct SettingsBody {
    /// Contents of the service-account JSON key; "" removes it.
    account: Option<String>,
    inspect: Option<bool>,
}

pub async fn set_settings(State(state): State<AppState>, user: AuthUser, Json(b): Json<SettingsBody>) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    let account = match b.account.as_deref().map(str::trim) {
        None => None,
        Some("") => Some(String::new()),
        Some(text) => {
            search::parse_account(text).map_err(AppError::bad_request)?;
            // Stored compact; the API never sends the private key back.
            let v: Value = serde_json::from_str(text).map_err(|_| AppError::bad_request("Invalid JSON"))?;
            Some(v.to_string())
        }
    };
    let changed = account.is_some();
    state
        .db
        .run(move |conn| {
            match account.as_deref() {
                Some("") => {
                    conn.execute("DELETE FROM setting WHERE key = ?1", [KEY_ACCOUNT])?;
                }
                Some(a) => db::set_kv(conn, "setting", KEY_ACCOUNT, a)?,
                None => {}
            }
            if let Some(on) = b.inspect {
                db::set_kv(conn, "setting", KEY_INSPECT, if on { "1" } else { "0" })?;
            }
            Ok(())
        })
        .await?;
    if changed {
        search::forget_token(&state.search);
        state.search.wake.notify_one();
    }
    get_settings(State(state), user).await
}

#[derive(Deserialize)]
pub struct SiteBody {
    property: String,
}

/// Connects a website to a Search Console property ("" disconnects and deletes its copy).
pub async fn set_site(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Json(b): Json<SiteBody>) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let property = b.property.trim().to_string();
    if !property.is_empty() && !property.starts_with("sc-domain:") && !property.starts_with("http://") && !property.starts_with("https://") {
        return Err(AppError::bad_request("Unknown Search Console property"));
    }
    let wid = w.id;
    state
        .db
        .run(move |conn| {
            let old: Option<String> = conn.query_row("SELECT property FROM gsc_site WHERE website_id = ?1", [wid], |r| r.get(0)).optional()?;
            if old.as_deref() == Some(property.as_str()) {
                return Ok(());
            }
            let tx = conn.transaction()?;
            // Data of another property must not be mixed in: start over.
            for t in ["gsc_day", "gsc_query", "gsc_dim", "gsc_index", "gsc_site"] {
                tx.execute(&format!("DELETE FROM {t} WHERE website_id = ?1"), [wid])?;
            }
            if !property.is_empty() {
                tx.execute("INSERT INTO gsc_site (website_id, property) VALUES (?1, ?2)", params![wid, property])?;
            }
            tx.commit()?;
            Ok(())
        })
        .await?;
    state.search.wake.notify_one();
    get_settings(State(state), user).await
}

pub async fn sync_now(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    state.search.wake.notify_one();
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expected_ctr_falls_with_position() {
        assert!((ctr_at(1.0) - 0.28).abs() < 1e-9);
        assert!(ctr_at(2.5) < ctr_at(2.0) && ctr_at(2.5) > ctr_at(3.0));
        assert!((ctr_at(50.0) - 0.004).abs() < 1e-9);
    }

    #[test]
    fn recognizes_google() {
        assert!(is_google("www.google.de"));
        assert!(is_google("google.com"));
        assert!(is_google("com.google.android.googlequicksearchbox"));
        assert!(!is_google("mail.google.com"));
        assert!(!is_google("googlefans.example"));
    }
}
