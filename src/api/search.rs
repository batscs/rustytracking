//! Search API: Google Search Console data joined with rustytracking's own visits, a
//! date-independent SEO improvements engine (multi-window detection + brand filter +
//! 28-day before/after change history), and admin settings for the Google connection.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::{Path, Query, State};
use chrono::{Days, NaiveDate, TimeZone, Utc};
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

/// Fixed 4-week window (equal Mondays..Sundays) for before/after SEO impact measurement.
const ACTION_WINDOW_DAYS: u64 = 28;
/// Crawl & re-index buffer after an edit before the 28-day "after" measurement begins.
const SETTLE_DAYS: u64 = 3;

// ---------------------------------------------------------------------------
// Expected click rate by position & brand-query detection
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

/// Generic category/legal words that should not by themselves make a search a brand query
/// even when they appear in both the website name and domain (e.g. "Gasthaus", "Consulting").
const GENERIC_BRAND_WORDS: &[&str] = &[
    "gasthaus", "gasthof", "restaurant", "hotel", "pension", "bistro", "cafe", "pizzeria", "speisekarte",
    "agentur", "consulting", "beratung", "marketing", "media", "digital", "design", "studio", "creative",
    "logistics", "logistik", "transport", "spedition", "systeme", "systems", "technik", "service", "services",
    "group", "gruppe", "gmbh", "shop", "store", "online", "webseite", "website", "home", "info",
    "dach", "terrassen", "garten", "bau", "handwerk", "meisterbetrieb", "werkstatt", "auto", "pflege",
    "praxis", "kanzlei", "therapie", "coaching", "salon", "beauty", "fitness", "schule", "akademie",
    "immobilien", "reisen", "events", "verlag", "verein", "stiftung", "zentrum",
];

fn word_tokens(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(String::from)
        .collect()
}

fn domain_stem(domain: &str) -> String {
    let d = domain.trim().to_lowercase();
    let d = d.trim_start_matches("https://").trim_start_matches("http://");
    let host = d.split('/').next().unwrap_or("").trim_start_matches("www.");
    // Drop TLD (.de, .com, .co.uk, ...)
    let parts: Vec<&str> = host.split('.').collect();
    match parts.len() {
        0 => String::new(),
        1 => parts[0].to_string(),
        2 => parts[0].to_string(),
        _ => {
            let penult = parts[parts.len() - 2];
            if penult.len() <= 3 && ["co", "com", "org", "net", "gov", "edu"].contains(&penult) {
                parts[..parts.len() - 2].join("-")
            } else {
                parts[..parts.len() - 1].join("-")
            }
        }
    }
}

/// Recognizes navigational/brand searches (e.g. "gasthaus kronenhof", "kronenhof abbesbüttel"
/// for "Gasthaus Kronenhof" / `gasthaus-kronenhof.de`). On top positions Google often answers
/// these directly via the Maps / Business Profile panel, so a lower organic CTR is normal and
/// should not be flagged as a broken snippet.
pub fn is_brand_query(query: &str, site_name: &str, domain: Option<&str>) -> bool {
    let q_words = word_tokens(query);
    if q_words.is_empty() {
        return false;
    }
    let q_compact: String = q_words.concat();
    let name_words = word_tokens(site_name);
    let name_compact: String = name_words.concat();
    if name_compact.chars().count() >= 4 && q_compact.contains(&name_compact) {
        return true;
    }
    let stem = domain.map(domain_stem).unwrap_or_default();
    let dom_words = word_tokens(&stem);
    let dom_compact: String = dom_words.concat();
    if dom_compact.chars().count() >= 4 && q_compact.contains(&dom_compact) {
        return true;
    }
    // Distinctive token (>= 4 chars, non-generic) shared between site name and domain.
    for w in &name_words {
        if w.chars().count() >= 4
            && !GENERIC_BRAND_WORDS.contains(&w.as_str())
            && dom_words.iter().any(|dw| dw == w)
            && q_words.iter().any(|qw| qw == w || qw.starts_with(w.as_str()))
        {
            return true;
        }
    }
    false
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

/// Scales a count from `days` to a 28-day equivalent when `days` is shorter than 28.
fn norm28(val: i64, days: i64) -> i64 {
    if days <= 0 || days == ACTION_WINDOW_DAYS as i64 {
        val
    } else {
        ((val as f64) * (ACTION_WINDOW_DAYS as f64) / (days as f64)).round() as i64
    }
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
    let goals: Vec<_> = load_goals(conn, wid)?.into_iter().map(|(g, _)| g).collect();
    let has_goals = !goals.is_empty();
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
        return Ok((out, has_goals));
    }
    {
        let mut st = conn.prepare(
            "SELECT session_id, visit_id, sum(CASE WHEN event_type != 2 THEN 1 ELSE 0 END),
                    min(CASE WHEN event_type != 2 THEN created_at END), max(CASE WHEN event_type != 2 THEN created_at END),
                    max(CASE WHEN event_type = 2 AND is_404_event(event_name) = 0 THEN 1 ELSE 0 END)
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
    if has_goals {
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
    Ok((out, has_goals))
}

/// Visitors per page from all sources (for pages missing from Google's index).
fn visitors_per_page(conn: &rusqlite::Connection, wid: i64, start: i64, end: i64) -> rusqlite::Result<HashMap<String, i64>> {
    let mut st = conn.prepare(
        "SELECT url_path, count(DISTINCT session_id) FROM website_event
         WHERE website_id = ?1 AND created_at BETWEEN ?2 AND ?3 AND event_type != 2 AND probe_path(url_path) = 0 GROUP BY url_path",
    )?;
    let mut out: HashMap<String, i64> = HashMap::new();
    let mut rows = st.query(params![wid, start, end])?;
    while let Some(r) = rows.next()? {
        *out.entry(norm_path(&r.get::<_, String>(0)?)).or_default() += r.get::<_, i64>(1)?;
    }
    Ok(out)
}

fn date_span_utc_ms(start: NaiveDate, end: NaiveDate) -> (i64, i64) {
    let s = start.and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp_millis();
    let e = end.and_hms_milli_opt(23, 59, 59, 999).unwrap().and_utc().timestamp_millis();
    (s, e)
}

// ---------------------------------------------------------------------------
// Site & range helpers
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

fn query_map_range(conn: &rusqlite::Connection, wid: i64, a: NaiveDate, b: NaiveDate) -> rusqlite::Result<HashMap<String, Agg>> {
    let mut out: HashMap<String, Agg> = HashMap::new();
    let mut st = conn.prepare(
        "SELECT query, sum(clicks), sum(impressions), sum(position * impressions) FROM gsc_query
         WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3 GROUP BY query",
    )?;
    let mut rows = st.query(params![wid, day(a), day(b)])?;
    while let Some(row) = rows.next()? {
        out.insert(row.get(0)?, Agg { clicks: row.get(1)?, impressions: row.get(2)?, pos_w: row.get(3)? });
    }
    Ok(out)
}

/// Google Search figures for a report: totals and the top search terms of two date ranges.
/// When Google's data lags behind `cur.1`, both periods are trimmed at the end by the same
/// number of days so clicks and impressions stay apples-to-apples.
/// Returns `None` when the website is not connected to Search Console.
pub(crate) fn report_summary(
    conn: &rusqlite::Connection,
    wid: i64,
    cur: (NaiveDate, NaiveDate),
    prev: (NaiveDate, NaiveDate),
) -> rusqlite::Result<Option<Value>> {
    let Some(site) = site_row(conn, wid)? else { return Ok(None) };
    let until = site
        .synced_until
        .as_deref()
        .and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok());

    let (eff_cur_end, eff_prev_end, trimmed) = match until {
        Some(u) if u < cur.1 => {
            let lag = (cur.1 - u).num_days().max(0) as u64;
            (u, (prev.1 - Days::new(lag)).max(prev.0), true)
        }
        _ => (cur.1, prev.1, false),
    };

    if until.is_none() || eff_cur_end < cur.0 {
        return Ok(Some(json!({
            "hasData": false,
            "current": Agg::default().json(),
            "previous": Agg::default().json(),
            "queries": [],
            "completedActions": 0,
            "dataUntil": site.synced_until,
            "effectiveEnd": Value::Null,
            "compareEffectiveEnd": Value::Null,
        })));
    }

    let a = totals(conn, wid, cur.0, eff_cur_end)?;
    let b = totals(conn, wid, prev.0, eff_prev_end)?;
    let qa = query_map_range(conn, wid, cur.0, eff_cur_end)?;
    let qb = query_map_range(conn, wid, prev.0, eff_prev_end)?;
    // Young or small websites often have no term with a click yet: list the terms they were shown for.
    let clicked = qa.values().any(|x| x.clicks > 0);
    let mut top: Vec<(&String, &Agg)> = qa.iter().filter(|(_, x)| if clicked { x.clicks > 0 } else { x.impressions > 0 }).collect();
    top.sort_by(|x, y| y.1.clicks.cmp(&x.1.clicks).then(y.1.impressions.cmp(&x.1.impressions)).then(x.0.cmp(y.0)));
    let (site_name, domain): (String, Option<String>) =
        conn.query_row("SELECT name, domain FROM website WHERE id = ?1", [wid], |r| Ok((r.get(0)?, r.get(1)?)))?;
    // The page Google showed most for a term.
    let mut top_page = conn.prepare(
        "SELECT page FROM gsc_query WHERE website_id = ?1 AND query = ?2 AND date BETWEEN ?3 AND ?4
         GROUP BY page ORDER BY sum(clicks) DESC, sum(impressions) DESC, page LIMIT 1",
    )?;
    let mut queries: Vec<Value> = Vec::new();
    for (q, x) in top.into_iter().take(10) {
        let p = qb.get(q);
        let page: Option<String> = top_page.query_row(params![wid, q, day(cur.0), day(eff_cur_end)], |r| r.get(0)).optional()?;
        queries.push(json!({
            "query": q, "clicks": x.clicks, "impressions": x.impressions, "position": round1(x.pos()),
            "prevClicks": p.map(|p| p.clicks), "prevImpressions": p.map(|p| p.impressions),
            "prevPosition": p.filter(|p| p.impressions > 0).map(|p| round1(p.pos())),
            "page": page, "brand": is_brand_query(q, &site_name, domain.as_deref()),
        }));
    }
    let completed_actions: i64 = conn.query_row(
        "SELECT count(*) FROM gsc_action WHERE website_id = ?1 AND status = 'done' AND acted_date BETWEEN ?2 AND ?3",
        params![wid, day(cur.0), day(cur.1)],
        |r| r.get(0),
    )?;
    Ok(Some(json!({
        "hasData": true,
        "current": a.json(),
        "previous": b.json(),
        "queries": queries,
        "completedActions": completed_actions,
        "dataUntil": site.synced_until,
        "effectiveEnd": trimmed.then(|| day(eff_cur_end)),
        "compareEffectiveEnd": trimmed.then(|| day(eff_prev_end)),
    })))
}

/// Index states that are usually on purpose (cart, login, redirects, canonical duplicates).
fn intended_exclusion(coverage: Option<&str>) -> bool {
    let c = coverage.unwrap_or("").to_ascii_lowercase();
    ["noindex", "redirect", "alternate page", "not found", "404"].iter().any(|k| c.contains(k))
}

fn ctr_pos(a: &Agg) -> Value {
    json!({ "clicks": a.clicks, "impressions": a.impressions, "ctr": a.ctr(), "position": round1(a.pos()) })
}

// ---------------------------------------------------------------------------
// SEO actions & 28-day before/after history
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct ActionRow {
    id: i64,
    status: String,
    kind: String,
    query: Option<String>,
    page: Option<String>,
    note: Option<String>,
    acted_date: String,
    created_at: i64,
    base_days: i64,
    base_clicks: i64,
    base_impressions: i64,
    base_position: f64,
    base_conversions: Option<i64>,
    after_frozen: bool,
    after_clicks: Option<i64>,
    after_impressions: Option<i64>,
    after_position: Option<f64>,
    after_conversions: Option<i64>,
}

fn load_actions(conn: &rusqlite::Connection, wid: i64) -> rusqlite::Result<Vec<ActionRow>> {
    let mut st = conn.prepare(
        "SELECT id, status, kind, query, page, note, acted_date, created_at,
                base_days, base_clicks, base_impressions, base_position, base_conversions,
                after_frozen, after_clicks, after_impressions, after_position, after_conversions
         FROM gsc_action WHERE website_id = ?1 ORDER BY acted_date DESC, id DESC",
    )?;
    let rows = st.query_map([wid], |r| {
        Ok(ActionRow {
            id: r.get(0)?,
            status: r.get(1)?,
            kind: r.get(2)?,
            query: r.get(3)?,
            page: r.get(4)?,
            note: r.get(5)?,
            acted_date: r.get(6)?,
            created_at: r.get(7)?,
            base_days: r.get(8)?,
            base_clicks: r.get(9)?,
            base_impressions: r.get(10)?,
            base_position: r.get(11)?,
            base_conversions: r.get(12)?,
            after_frozen: r.get::<_, i64>(13)? != 0,
            after_clicks: r.get(14)?,
            after_impressions: r.get(15)?,
            after_position: r.get(16)?,
            after_conversions: r.get(17)?,
        })
    })?;
    rows.collect()
}

/// Measures a query (or a page when `query` is None) over `[start .. end]`.
/// Returns `(active_site_days, search_agg, google_conversions_on_page)`.
fn measure_subject(
    conn: &rusqlite::Connection,
    wid: i64,
    query: Option<&str>,
    page: Option<&str>,
    start: NaiveDate,
    end: NaiveDate,
) -> rusqlite::Result<(i64, Agg, Option<i64>)> {
    if end < start {
        return Ok((0, Agg::default(), None));
    }
    let active_days: i64 = conn.query_row(
        "SELECT count(*) FROM gsc_day WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3 AND (impressions > 0 OR clicks > 0)",
        params![wid, day(start), day(end)],
        |r| r.get(0),
    )?;
    let agg = if let Some(q) = query {
        conn.query_row(
            "SELECT coalesce(sum(clicks), 0), coalesce(sum(impressions), 0), coalesce(sum(position * impressions), 0)
             FROM gsc_query WHERE website_id = ?1 AND query = ?2 AND date BETWEEN ?3 AND ?4",
            params![wid, q, day(start), day(end)],
            |r| Ok(Agg { clicks: r.get(0)?, impressions: r.get(1)?, pos_w: r.get(2)? }),
        )?
    } else if let Some(p) = page {
        conn.query_row(
            "SELECT coalesce(sum(clicks), 0), coalesce(sum(impressions), 0), coalesce(sum(position * impressions), 0)
             FROM gsc_query WHERE website_id = ?1 AND page = ?2 AND date BETWEEN ?3 AND ?4",
            params![wid, p, day(start), day(end)],
            |r| Ok(Agg { clicks: r.get(0)?, impressions: r.get(1)?, pos_w: r.get(2)? }),
        )?
    } else {
        totals(conn, wid, start, end)?
    };
    let conv = if let Some(p) = page {
        let (ms0, ms1) = date_span_utc_ms(start, end);
        let (landings, has_goals) = google_landings(conn, wid, ms0, ms1)?;
        has_goals.then(|| landings.get(p).map(|l| l.converted.len() as i64).unwrap_or(0))
    } else {
        None
    };
    let span_days = if active_days > 0 { active_days } else { (end - start).num_days() + 1 };
    Ok((span_days, agg, conv))
}

fn snapshot_json(days: i64, raw_clicks: i64, raw_impressions: i64, position: f64, conversions: Option<i64>) -> Value {
    let clicks = norm28(raw_clicks, days);
    let impressions = norm28(raw_impressions, days);
    let ctr = if raw_impressions > 0 { raw_clicks as f64 / raw_impressions as f64 } else { 0.0 };
    let mut v = json!({
        "days": days,
        "clicks": clicks,
        "rawClicks": raw_clicks,
        "impressions": impressions,
        "ctr": ctr,
        "position": if raw_impressions > 0 { round1(position) } else { 0.0 },
    });
    if let Some(c) = conversions {
        v["conversions"] = json!(norm28(c, days));
    }
    v
}

/// Evaluates all stored actions for `wid`, freezing completed 28-day after-windows on the fly.
fn evaluate_actions(conn: &rusqlite::Connection, wid: i64, until: Option<NaiveDate>) -> rusqlite::Result<Vec<Value>> {
    let actions = load_actions(conn, wid)?;
    let mut out = Vec::with_capacity(actions.len());
    for a in actions {
        let mut item = json!({
            "id": a.id,
            "status": a.status,
            "kind": a.kind,
            "query": a.query,
            "page": a.page,
            "note": a.note,
            "actedDate": a.acted_date,
            "createdAt": iso(a.created_at),
        });
        if a.status != "done" {
            out.push(item);
            continue;
        }
        let before = snapshot_json(a.base_days, a.base_clicks, a.base_impressions, a.base_position, a.base_conversions);
        item["before"] = before;

        let Ok(acted) = NaiveDate::parse_from_str(&a.acted_date, "%Y-%m-%d") else {
            item["phase"] = json!("waiting");
            out.push(item);
            continue;
        };
        let after_start = acted + Days::new(SETTLE_DAYS);
        let after_end = after_start + Days::new(ACTION_WINDOW_DAYS - 1);
        item["afterStart"] = json!(day(after_start));
        item["afterEnd"] = json!(day(after_end));

        let Some(u) = until else {
            item["phase"] = json!("waiting");
            item["daysMeasured"] = json!(0);
            out.push(item);
            continue;
        };

        if u < after_start {
            item["phase"] = json!("waiting");
            item["daysMeasured"] = json!(0);
        } else if u < after_end {
            let span = (u - after_start).num_days() + 1;
            let (_, agg, conv) = measure_subject(conn, wid, a.query.as_deref(), a.page.as_deref(), after_start, u)?;
            item["phase"] = json!("measuring");
            item["daysMeasured"] = json!(span);
            item["after"] = snapshot_json(span, agg.clicks, agg.impressions, agg.pos(), conv);
        } else {
            let (c, i, p, conv) = if a.after_frozen {
                (a.after_clicks.unwrap_or(0), a.after_impressions.unwrap_or(0), a.after_position.unwrap_or(0.0), a.after_conversions)
            } else {
                let (_, agg, conv) = measure_subject(conn, wid, a.query.as_deref(), a.page.as_deref(), after_start, after_end)?;
                let pos = agg.pos();
                let _ = conn.execute(
                    "UPDATE gsc_action SET after_frozen = 1, after_clicks = ?2, after_impressions = ?3, after_position = ?4, after_conversions = ?5 WHERE id = ?1",
                    params![a.id, agg.clicks, agg.impressions, pos, conv],
                );
                (agg.clicks, agg.impressions, pos, conv)
            };
            item["phase"] = json!("complete");
            item["daysMeasured"] = json!(ACTION_WINDOW_DAYS);
            item["after"] = snapshot_json(ACTION_WINDOW_DAYS as i64, c, i, p, conv);

            // Optional "today" check once at least 2 weeks have passed after the locked 28d window.
            if u > after_end + Days::new(14) {
                let cur_start = u - Days::new(ACTION_WINDOW_DAYS - 1);
                let (_, cur_agg, cur_conv) = measure_subject(conn, wid, a.query.as_deref(), a.page.as_deref(), cur_start, u)?;
                item["current"] = snapshot_json(ACTION_WINDOW_DAYS as i64, cur_agg.clicks, cur_agg.impressions, cur_agg.pos(), cur_conv);
            }
        }
        if let Some(after) = item.get("after") {
            let bc = item["before"]["clicks"].as_i64().unwrap_or(0);
            let ac = after["clicks"].as_i64().unwrap_or(0);
            item["deltaClicks"] = json!(ac - bc);
        }
        out.push(item);
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Date-independent multi-window SEO analysis
// ---------------------------------------------------------------------------

struct MultiData {
    site_name: String,
    domain: Option<String>,
    until: NaiveDate,
    first_date: NaiveDate,
    /// Effective number of active days in the 28-day window (`1..=28`).
    eff28_days: i64,
    /// Whether the site has enough history (>= 21 days) to compare 14d vs previous 14d.
    has_trend_history: bool,
    queries_28: HashMap<String, Agg>,
    pages_28: HashMap<String, Agg>,
    query_pages_28: HashMap<String, HashMap<String, Agg>>,
    queries_7: HashMap<String, Agg>,
    queries_14: HashMap<String, Agg>,
    prev_queries_14: HashMap<String, Agg>,
    landings_28: HashMap<String, Landing>,
    has_goals: bool,
    index: Vec<(String, String, Option<String>, i64)>,
    page_visitors_28: HashMap<String, i64>,
    actions: Vec<ActionRow>,
}

fn load_multi_data(conn: &rusqlite::Connection, wid: i64, until: NaiveDate) -> rusqlite::Result<MultiData> {
    let (site_name, domain): (String, Option<String>) =
        conn.query_row("SELECT name, domain FROM website WHERE id = ?1", [wid], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let first_str: Option<String> = conn
        .query_row(
            "SELECT min(date) FROM gsc_day WHERE website_id = ?1 AND (impressions > 0 OR clicks > 0)",
            [wid],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    let first_date = first_str.as_deref().and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()).unwrap_or(until);

    let start_28 = (until - Days::new(27)).max(first_date);
    let eff28_days = ((until - start_28).num_days() + 1).max(1);
    let has_trend_history = (until - first_date).num_days() >= 20;

    let mut queries_28: HashMap<String, Agg> = HashMap::new();
    let mut pages_28: HashMap<String, Agg> = HashMap::new();
    let mut query_pages_28: HashMap<String, HashMap<String, Agg>> = HashMap::new();
    {
        let mut st = conn.prepare(
            "SELECT query, page, sum(clicks), sum(impressions), sum(position * impressions) FROM gsc_query
             WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3 GROUP BY query, page",
        )?;
        let mut rows = st.query(params![wid, day(start_28), day(until)])?;
        while let Some(row) = rows.next()? {
            let (q, p): (String, String) = (row.get(0)?, row.get(1)?);
            let (c, i, w): (i64, i64, f64) = (row.get(2)?, row.get(3)?, row.get(4)?);
            queries_28.entry(q.clone()).or_default().add(c, i, w);
            pages_28.entry(p.clone()).or_default().add(c, i, w);
            query_pages_28.entry(q).or_default().entry(p).or_default().add(c, i, w);
        }
    }

    let queries_7 = query_map_range(conn, wid, until - Days::new(6), until)?;
    let queries_14 = query_map_range(conn, wid, until - Days::new(13), until)?;
    let prev_queries_14 = if has_trend_history {
        query_map_range(conn, wid, until - Days::new(27), until - Days::new(14))?
    } else {
        HashMap::new()
    };

    let (ms0, ms1) = date_span_utc_ms(start_28, until);
    let (landings_28, has_goals) = google_landings(conn, wid, ms0, ms1)?;
    let index = {
        let mut st = conn.prepare("SELECT page, verdict, coverage, checked_at FROM gsc_index WHERE website_id = ?1")?;
        st.query_map([wid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<Result<Vec<_>, _>>()?
    };
    let page_visitors_28 = if index.iter().any(|(_, v, ..)| v != "PASS") {
        visitors_per_page(conn, wid, ms0, ms1)?
    } else {
        HashMap::new()
    };
    let actions = load_actions(conn, wid)?;

    Ok(MultiData {
        site_name,
        domain,
        until,
        first_date,
        eff28_days,
        has_trend_history,
        queries_28,
        pages_28,
        query_pages_28,
        queries_7,
        queries_14,
        prev_queries_14,
        landings_28,
        has_goals,
        index,
        page_visitors_28,
        actions,
    })
}

fn top_page_28(d: &MultiData, q: &str) -> Option<String> {
    d.query_pages_28.get(q)?.iter().max_by_key(|(_, a)| (a.clicks, a.impressions)).map(|(p, _)| p.clone())
}

fn conv_rate_28(d: &MultiData, page: &str) -> Option<f64> {
    if !d.has_goals {
        return None;
    }
    let l = d.landings_28.get(page)?;
    (l.visitors.len() >= 30).then(|| l.converted.len() as f64 / l.visitors.len() as f64)
}

enum ActionMatch<'a> {
    None,
    /// Dismissed permanently or currently in its 28-day post-edit measurement phase.
    Suppressed,
    /// Previously edited > 31 days ago, measurement finished, but issue still triggers.
    Previous(&'a ActionRow),
}

fn match_action<'a>(actions: &'a [ActionRow], until: NaiveDate, kind: &str, query: Option<&str>, page: Option<&str>) -> ActionMatch<'a> {
    let mut previous: Option<&'a ActionRow> = None;
    for a in actions {
        let same_target = match (query, a.query.as_deref()) {
            (Some(q), Some(aq)) => aq.eq_ignore_ascii_case(q),
            (None, None) => page.is_some() && a.page.as_deref() == page && (a.kind == kind || a.kind == "manual"),
            _ => false,
        };
        if !same_target {
            continue;
        }
        if a.status == "dismissed" && (a.kind == kind || query.is_some()) {
            return ActionMatch::Suppressed;
        }
        if a.status == "done" {
            if let Ok(acted) = NaiveDate::parse_from_str(&a.acted_date, "%Y-%m-%d") {
                let after_end = acted + Days::new(SETTLE_DAYS + ACTION_WINDOW_DAYS - 1);
                if until < after_end {
                    return ActionMatch::Suppressed;
                }
                if previous.is_none() {
                    previous = Some(a);
                }
            }
        }
    }
    match previous {
        Some(a) => ActionMatch::Previous(a),
        None => ActionMatch::None,
    }
}

fn attach_prev(mut v: Value, m: ActionMatch<'_>) -> Value {
    if let ActionMatch::Previous(a) = m {
        v["lastAction"] = json!({ "actedDate": a.acted_date, "note": a.note });
    }
    v
}

fn is_dropping_14d(d: &MultiData, q: &str) -> Option<(Agg, Agg)> {
    if !d.has_trend_history {
        return None;
    }
    let p = *d.prev_queries_14.get(q)?;
    let cur = d.queries_14.get(q).copied().unwrap_or_default();
    let m14 = 30.0 / 14.0;
    if (p.clicks as f64) * m14 < 15.0 {
        return None;
    }
    let lost_clicks = (cur.clicks as f64) <= 0.7 * (p.clicks as f64);
    let lost_pos = cur.impressions == 0 || (cur.pos() - p.pos() >= 0.8);
    if !lost_clicks || !lost_pos {
        return None;
    }
    // Reality check against the most recent 7 days: skip if it already bounced back.
    if let Some(w7) = d.queries_7.get(q)
        && w7.impressions >= 10
        && w7.pos() <= p.pos() + 0.4
        && (w7.clicks as f64) * 2.0 >= 0.85 * (p.clicks as f64)
    {
        return None;
    }
    Some((cur, p))
}

/// Smart, date-picker-independent opportunities ranked by estimated monthly click gain.
fn smart_opportunities(d: &MultiData) -> Vec<Value> {
    // Clamp denominator to >= 7 days so brand-new 2-day sites do not extrapolate by 15x.
    let m28 = 30.0 / (d.eff28_days.max(7) as f64);
    let m14 = 30.0 / 14.0;
    let mut out: Vec<(f64, Value)> = Vec::new();

    for (q, a) in &d.queries_28 {
        if is_dropping_14d(d, q).is_some() {
            continue;
        }
        let (pos, ctr, impr) = (a.pos(), a.ctr(), a.impressions as f64);
        let page = top_page_28(d, q);
        let rate = page.as_deref().and_then(|p| conv_rate_28(d, p));
        let with_conv = |mut v: Value, gain: f64| {
            if let Some(r) = rate {
                v["convRate"] = json!(r);
                v["extraConversions"] = json!((gain * r * 10.0).round() / 10.0);
            }
            v
        };

        // 1. Weak snippet CTR at an already strong ranking (skip brand searches at top 3).
        let brand_top = pos <= 3.5 && is_brand_query(q, &d.site_name, d.domain.as_deref());
        let fixed_in_7d = d
            .queries_7
            .get(q)
            .is_some_and(|w7| w7.impressions >= 25 && w7.ctr() >= 0.75 * ctr_at(w7.pos()));
        if !brand_top && !fixed_in_7d && pos <= 5.5 && impr * m28 >= 150.0 && ctr < 0.5 * ctr_at(pos) {
            let expected = ctr_at(pos);
            let gain = impr * (expected - ctr) * m28;
            if gain >= 10.0 {
                let act = match_action(&d.actions, d.until, "snippet", Some(q), page.as_deref());
                if !matches!(act, ActionMatch::Suppressed) {
                    let v = json!({
                        "kind": "snippet", "query": q, "page": page, "position": round1(pos),
                        "impressions": a.impressions, "clicks": a.clicks, "ctr": ctr,
                        "expectedCtr": expected, "gain": gain.round()
                    });
                    out.push((gain, attach_prev(with_conv(v, gain), act)));
                }
                continue;
            }
        }

        // 2. Close to Top 3 / Almost on Page 1 (positions 3.6 .. 15.0).
        let already_top3_in_7d = d.queries_7.get(q).is_some_and(|w7| w7.impressions >= 15 && w7.pos() <= 3.0);
        if !already_top3_in_7d && pos > 3.5 && pos <= 15.0 && impr * m28 >= 100.0 {
            let target = ctr_at(3.0);
            let gain = (impr * (target - ctr)).max(0.0) * m28;
            if gain >= 10.0 {
                let act = match_action(&d.actions, d.until, "nearTop", Some(q), page.as_deref());
                if !matches!(act, ActionMatch::Suppressed) {
                    let v = json!({
                        "kind": "nearTop", "query": q, "page": page, "position": round1(pos),
                        "impressions": a.impressions, "clicks": a.clicks, "ctr": ctr,
                        "targetCtr": target, "gain": gain.round()
                    });
                    out.push((gain, attach_prev(with_conv(v, gain), act)));
                }
            }
        }
    }

    // 3. Losing ground (14d vs previous 14d, verified against last 7d).
    if d.has_trend_history {
        for q in d.prev_queries_14.keys() {
            let Some((cur, prev)) = is_dropping_14d(d, q) else { continue };
            let page = top_page_28(d, q);
            let act = match_action(&d.actions, d.until, "drop", Some(q), page.as_deref());
            if matches!(act, ActionMatch::Suppressed) {
                continue;
            }
            let lost = ((prev.clicks - cur.clicks) as f64 * m14).max(5.0);
            let cur_pos = if cur.impressions > 0 { round1(cur.pos()) } else { round1(prev.pos() + 5.0) };
            let v = json!({
                "kind": "drop", "query": q, "page": page,
                "clicks": cur.clicks, "prevClicks": prev.clicks,
                "position": cur_pos, "prevPosition": round1(prev.pos()),
                "impressions": cur.impressions, "gain": lost.round()
            });
            out.push((lost, attach_prev(v, act)));
        }
    }

    // 4. Keyword cannibalization across multiple pages (28d).
    for (q, pages) in &d.query_pages_28 {
        let total = d.queries_28.get(q).map(|a| a.impressions).unwrap_or(0);
        if (total as f64) * m28 < 150.0 {
            continue;
        }
        let mut strong: Vec<(&String, &Agg)> =
            pages.iter().filter(|(_, a)| a.impressions >= 10 && (a.impressions as f64) >= 0.2 * (total as f64)).collect();
        if strong.len() >= 2 {
            strong.sort_by_key(|(_, a)| -a.impressions);
            let primary_page = strong[0].0.as_str();
            let act = match_action(&d.actions, d.until, "cannibal", Some(q), Some(primary_page));
            if matches!(act, ActionMatch::Suppressed) {
                continue;
            }
            let impact = (total as f64) * m28 * 0.01;
            let list: Vec<Value> = strong
                .iter()
                .take(3)
                .map(|(p, a)| json!({ "page": p, "impressions": a.impressions, "clicks": a.clicks, "position": round1(a.pos()) }))
                .collect();
            let v = json!({ "kind": "cannibal", "query": q, "page": primary_page, "impressions": total, "pages": list, "gain": impact.round() });
            out.push((impact, attach_prev(v, act)));
        }
    }

    // 5. High bounce rate on Google landing pages (28d).
    for (page, l) in &d.landings_28 {
        let clicks = d.pages_28.get(page).map(|a| a.clicks).unwrap_or(0);
        if (l.visits as f64) * m28 < 20.0 || (clicks as f64) * m28 < 20.0 {
            continue;
        }
        let bounce = l.bounces as f64 / l.visits as f64;
        if bounce >= 0.65 {
            let act = match_action(&d.actions, d.until, "bounce", None, Some(page));
            if matches!(act, ActionMatch::Suppressed) {
                continue;
            }
            let impact = (clicks as f64) * m28 * (bounce - 0.45);
            let mut v = json!({
                "kind": "bounce", "page": page, "clicks": clicks, "visitors": l.visitors.len(),
                "bounceRate": bounce, "duration": l.time / l.visits.max(1), "gain": impact.round()
            });
            if d.has_goals {
                v["conversions"] = json!(l.converted.len());
            }
            out.push((impact, attach_prev(v, act)));
        }
    }

    // 6. Visited pages missing from Google's index.
    for (page, verdict, coverage, checked) in &d.index {
        if verdict == "PASS" || intended_exclusion(coverage.as_deref()) {
            continue;
        }
        let visitors = d.page_visitors_28.get(page).copied().unwrap_or(0);
        if visitors < 5 {
            continue;
        }
        let act = match_action(&d.actions, d.until, "index", None, Some(page));
        if matches!(act, ActionMatch::Suppressed) {
            continue;
        }
        let impact = (visitors as f64) * m28 * 0.3 + 5.0;
        let v = json!({
            "kind": "index", "page": page, "verdict": verdict, "coverage": coverage,
            "visitors": visitors, "checkedAt": iso(*checked), "gain": impact.round()
        });
        out.push((impact, attach_prev(v, act)));
    }

    out.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    out.into_iter().take(40).map(|(_, v)| v).collect()
}

/// Queries that moved into the top 10 or top 3 over the last 14 days vs previous 14 days.
fn smart_rises(d: &MultiData) -> Vec<Value> {
    if !d.has_trend_history {
        return Vec::new();
    }
    let m14 = 30.0 / 14.0;
    let mut out: Vec<(i64, Value)> = d
        .queries_14
        .iter()
        .filter_map(|(q, a)| {
            let p = d.prev_queries_14.get(q)?;
            let (now, before) = (a.pos(), p.pos());
            let into = if before > 10.5 && now <= 10.0 {
                10
            } else if before > 3.5 && now <= 3.0 {
                3
            } else {
                return None;
            };
            // Still holding in the most recent 7 days if seen.
            if let Some(w7) = d.queries_7.get(q)
                && w7.impressions >= 5
                && w7.pos() > (into as f64) + 0.8
            {
                return None;
            }
            ((a.impressions as f64) * m14 >= 50.0).then(|| {
                (
                    a.clicks,
                    json!({
                        "query": q, "into": into, "position": round1(now),
                        "prevPosition": round1(before), "clicks": a.clicks, "prevClicks": p.clicks
                    }),
                )
            })
        })
        .collect();
    out.sort_by_key(|(c, _)| -c);
    out.into_iter().take(10).map(|(_, v)| v).collect()
}

// ---------------------------------------------------------------------------
// Search traffic report (date-range based)
// ---------------------------------------------------------------------------

struct ReportData {
    cur: Agg,
    prev: Agg,
    queries: HashMap<String, Agg>,
    prev_queries: HashMap<String, Agg>,
    query_pages: HashMap<String, HashMap<String, Agg>>,
    pages: HashMap<String, Agg>,
    landings: HashMap<String, Landing>,
    has_goals: bool,
    index: Vec<(String, String, Option<String>, i64)>,
    page_visitors: HashMap<String, i64>,
}

fn load_report_data(conn: &rusqlite::Connection, wid: i64, r: &Range) -> rusqlite::Result<ReportData> {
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
    let prev_queries = query_map_range(conn, wid, r.prev_start, r.prev_end)?;
    let (landings, has_goals) = google_landings(conn, wid, r.start_ms, r.end_ms)?;
    let index = {
        let mut st = conn.prepare("SELECT page, verdict, coverage, checked_at FROM gsc_index WHERE website_id = ?1")?;
        st.query_map([wid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<Result<Vec<_>, _>>()?
    };
    let page_visitors = if index.iter().any(|(_, v, ..)| v != "PASS") { visitors_per_page(conn, wid, r.start_ms, r.end_ms)? } else { HashMap::new() };
    Ok(ReportData { cur, prev, queries, prev_queries, query_pages, pages, landings, has_goals, index, page_visitors })
}

fn top_page(d: &ReportData, q: &str) -> Option<String> {
    d.query_pages.get(q)?.iter().max_by_key(|(_, a)| (a.clicks, a.impressions)).map(|(p, _)| p.clone())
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
    let d = load_report_data(conn, wid, &r)?;
    let series = {
        let mut st = conn.prepare("SELECT date, clicks, impressions, position FROM gsc_day WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3 ORDER BY date")?;
        st.query_map(params![wid, day(r.start), day(r.end)], |row| {
            Ok(json!({ "date": row.get::<_, String>(0)?, "clicks": row.get::<_, i64>(1)?, "impressions": row.get::<_, i64>(2)?, "position": round1(row.get(3)?) }))
        })?
        .collect::<Result<Vec<_>, _>>()?
    };
    let actions = {
        let mut st = conn.prepare(
            "SELECT id, acted_date, kind, query, page, note FROM gsc_action
             WHERE website_id = ?1 AND status = 'done' AND acted_date BETWEEN ?2 AND ?3 ORDER BY acted_date",
        )?;
        st.query_map(params![wid, day(r.start), day(r.end)], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "date": row.get::<_, String>(1)?,
                "kind": row.get::<_, String>(2)?,
                "query": row.get::<_, Option<String>>(3)?,
                "page": row.get::<_, Option<String>>(4)?,
                "note": row.get::<_, Option<String>>(5)?,
            }))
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
        "actions": actions,
        "queries": queries,
        "pages": pages,
        "countries": dim_rows(conn, wid, "country", &r)?,
        "devices": dim_rows(conn, wid, "device", &r)?,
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

// ---------------------------------------------------------------------------
// Dedicated SEO improvements & history endpoint (date-independent)
// ---------------------------------------------------------------------------

fn seo_report(conn: &rusqlite::Connection, wid: i64) -> Result<Value, AppError> {
    let configured = search::load_account(conn)?.is_some();
    let Some(site) = site_row(conn, wid)? else {
        return Ok(json!({ "connected": false, "configured": configured }));
    };
    let until = site.synced_until.as_deref().and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok());
    let history = evaluate_actions(conn, wid, until)?;
    let Some(u) = until else {
        return Ok(json!({
            "connected": true,
            "configured": configured,
            "property": site.property,
            "syncedAt": site.synced_at.map(iso),
            "dataUntil": site.synced_until,
            "error": site.error,
            "opportunities": [],
            "rises": [],
            "history": history,
        }));
    };
    let md = load_multi_data(conn, wid, u)?;
    let opps = smart_opportunities(&md);
    let rises = smart_rises(&md);
    Ok(json!({
        "connected": true,
        "configured": configured,
        "property": site.property,
        "syncedAt": site.synced_at.map(iso),
        "dataUntil": site.synced_until,
        "inspectedAt": site.inspected_at.map(iso),
        "error": site.error,
        "windowDays": md.eff28_days,
        "firstDate": day(md.first_date),
        "opportunities": opps,
        "rises": rises,
        "history": history,
    }))
}

pub async fn website_seo(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = website_for(&state, &user, &id)?;
    let wid = w.id;
    let out = state.db.run(move |conn| seo_report(conn, wid)).await?;
    Ok(Json(out))
}

const VALID_KINDS: &[&str] = &["nearTop", "snippet", "drop", "cannibal", "bounce", "index", "manual"];

#[derive(Deserialize)]
pub struct CreateActionBody {
    status: Option<String>,
    kind: Option<String>,
    query: Option<String>,
    page: Option<String>,
    note: Option<String>,
    #[serde(rename = "actedDate")]
    acted_date: Option<String>,
}

pub async fn create_action(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Json(b): Json<CreateActionBody>) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let status = b.status.as_deref().unwrap_or("done").trim().to_string();
    if status != "done" && status != "dismissed" {
        return Err(AppError::bad_request("Invalid action status"));
    }
    let kind = b.kind.as_deref().unwrap_or("manual").trim().to_string();
    if !VALID_KINDS.contains(&kind.as_str()) {
        return Err(AppError::bad_request("Invalid opportunity kind"));
    }
    let query = b.query.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let page = b.page.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(norm_path);
    if query.is_none() && page.is_none() {
        return Err(AppError::bad_request("A search term or page is required"));
    }
    let note = b.note.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| s.chars().take(500).collect::<String>());
    let acted = match b.acted_date.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| AppError::bad_request("Invalid date"))?,
        None => Utc::now().date_naive(),
    };
    let wid = w.id;
    let out = state
        .db
        .run(move |conn| {
            let until = site_row(conn, wid)?
                .and_then(|s| s.synced_until)
                .and_then(|s| NaiveDate::parse_from_str(&s, "%Y-%m-%d").ok());
            let base_end = match until {
                Some(u) => (acted - Days::new(1)).min(u),
                None => acted - Days::new(1),
            };
            let base_start = base_end - Days::new(ACTION_WINDOW_DAYS - 1);
            let (b_days, b_agg, b_conv) = if status == "done" {
                measure_subject(conn, wid, query.as_deref(), page.as_deref(), base_start, base_end)?
            } else {
                (0, Agg::default(), None)
            };
            conn.execute(
                "INSERT INTO gsc_action (website_id, status, kind, query, page, note, acted_date, created_at,
                   base_days, base_clicks, base_impressions, base_position, base_conversions)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![wid, status, kind, query, page, note, day(acted), db::now_ms(), b_days, b_agg.clicks, b_agg.impressions, b_agg.pos(), b_conv],
            )?;
            seo_report(conn, wid)
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct UpdateActionBody {
    note: Option<String>,
    status: Option<String>,
    #[serde(rename = "actedDate")]
    acted_date: Option<String>,
}

pub async fn update_action(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, aid)): Path<(String, i64)>,
    Json(b): Json<UpdateActionBody>,
) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    if let Some(st) = b.status.as_deref()
        && st != "done"
        && st != "dismissed"
    {
        return Err(AppError::bad_request("Invalid action status"));
    }
    let new_date = match b.acted_date.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => Some(NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| AppError::bad_request("Invalid date"))?),
        None => None,
    };
    let wid = w.id;
    let out = state
        .db
        .run(move |conn| {
            let existing: Option<(String, Option<String>, Option<String>, String)> = conn
                .query_row(
                    "SELECT status, query, page, acted_date FROM gsc_action WHERE id = ?1 AND website_id = ?2",
                    params![aid, wid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()?;
            let Some((cur_status, query, page, cur_date)) = existing else {
                return Err(AppError::not_found());
            };
            if let Some(n) = &b.note {
                let cleaned = Some(n.trim()).filter(|s| !s.is_empty()).map(|s| s.chars().take(500).collect::<String>());
                conn.execute("UPDATE gsc_action SET note = ?3 WHERE id = ?1 AND website_id = ?2", params![aid, wid, cleaned])?;
            }
            let next_status = b.status.as_deref().unwrap_or(&cur_status);
            let next_acted = new_date.unwrap_or_else(|| NaiveDate::parse_from_str(&cur_date, "%Y-%m-%d").unwrap_or_else(|_| Utc::now().date_naive()));
            let recompute = new_date.is_some() || (next_status == "done" && cur_status != "done");
            if recompute {
                let until = site_row(conn, wid)?
                    .and_then(|s| s.synced_until)
                    .and_then(|s| NaiveDate::parse_from_str(&s, "%Y-%m-%d").ok());
                let base_end = match until {
                    Some(u) => (next_acted - Days::new(1)).min(u),
                    None => next_acted - Days::new(1),
                };
                let base_start = base_end - Days::new(ACTION_WINDOW_DAYS - 1);
                let (b_days, b_agg, b_conv) = measure_subject(conn, wid, query.as_deref(), page.as_deref(), base_start, base_end)?;
                conn.execute(
                    "UPDATE gsc_action SET status = ?3, acted_date = ?4, base_days = ?5, base_clicks = ?6, base_impressions = ?7,
                       base_position = ?8, base_conversions = ?9, after_frozen = 0, after_clicks = NULL, after_impressions = NULL,
                       after_position = NULL, after_conversions = NULL
                     WHERE id = ?1 AND website_id = ?2",
                    params![aid, wid, next_status, day(next_acted), b_days, b_agg.clicks, b_agg.impressions, b_agg.pos(), b_conv],
                )?;
            } else if let Some(st) = &b.status {
                conn.execute("UPDATE gsc_action SET status = ?3 WHERE id = ?1 AND website_id = ?2", params![aid, wid, st])?;
            }
            seo_report(conn, wid)
        })
        .await?;
    Ok(Json(out))
}

pub async fn delete_action(State(state): State<AppState>, user: AuthUser, Path((id, aid)): Path<(String, i64)>) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let wid = w.id;
    let out = state
        .db
        .run(move |conn| {
            conn.execute("DELETE FROM gsc_action WHERE id = ?1 AND website_id = ?2", params![aid, wid])?;
            seo_report(conn, wid)
        })
        .await?;
    Ok(Json(out))
}

// ---------------------------------------------------------------------------
// All websites overview
// ---------------------------------------------------------------------------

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
                let d_cur = totals(conn, wid, r.start, r.end)?;
                let d_prev = totals(conn, wid, r.prev_start, r.prev_end)?;
                let top: Option<String> = conn
                    .query_row(
                        "SELECT query FROM gsc_query WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3
                         GROUP BY query ORDER BY sum(clicks) DESC, sum(impressions) DESC LIMIT 1",
                        params![wid, day(r.start), day(r.end)],
                        |row| row.get(0),
                    )
                    .optional()?;

                let until = site.synced_until.as_deref().and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok());
                let (list, site_rises, ni) = if let Some(u) = until {
                    let md = load_multi_data(conn, wid, u)?;
                    let ni = md.index.iter().filter(|(_, v, c, _)| v != "PASS" && !intended_exclusion(c.as_deref())).count();
                    (smart_opportunities(&md), smart_rises(&md), ni)
                } else {
                    (Vec::new(), Vec::new(), 0)
                };

                not_indexed += ni;
                cur.add(d_cur.clicks, d_cur.impressions, d_cur.pos_w);
                prev.add(d_prev.clicks, d_prev.impressions, d_prev.pos_w);
                let site_ref = json!({ "id": uuid, "name": name });
                for o in list.iter().take(5) {
                    let mut o = o.clone();
                    o["website"] = site_ref.clone();
                    opps.push(o);
                }
                for o in list.iter().filter(|o| o["kind"] == "drop").take(3) {
                    changes.push(json!({ "type": "drop", "website": site_ref, "query": o["query"], "position": o["position"], "prevPosition": o["prevPosition"], "clicks": o["clicks"], "prevClicks": o["prevClicks"] }));
                }
                for x in site_rises.into_iter().take(3) {
                    let mut x = x;
                    x["type"] = json!("rise");
                    x["website"] = site_ref.clone();
                    changes.push(x);
                }
                if d_prev.clicks >= 50 && (d_cur.clicks as f64) < 0.75 * d_prev.clicks as f64 {
                    changes.push(json!({ "type": "siteDrop", "website": site_ref, "clicks": d_cur.clicks, "prevClicks": d_prev.clicks }));
                }
                if ni > 0 {
                    changes.push(json!({ "type": "index", "website": site_ref, "count": ni }));
                }
                sites.push(json!({
                    "id": uuid, "name": name, "domain": domain, "property": site.property, "error": site.error,
                    "dataUntil": site.synced_until, "totals": ctr_pos(&d_cur), "prev": ctr_pos(&d_prev),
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
            for t in ["gsc_day", "gsc_query", "gsc_dim", "gsc_index", "gsc_action", "gsc_site"] {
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

    #[test]
    fn detects_brand_queries_without_flagging_generic_terms() {
        assert!(is_brand_query("gasthaus kronenhof", "Gasthaus Kronenhof", Some("gasthaus-kronenhof.de")));
        assert!(is_brand_query("kronenhof abbesbüttel", "Gasthaus Kronenhof", Some("gasthaus-kronenhof.de")));
        assert!(is_brand_query("gasthaus kronenhof meine", "Gasthaus Kronenhof", Some("gasthaus-kronenhof.de")));
        assert!(!is_brand_query("abbesbüttel restaurant", "Gasthaus Kronenhof", Some("gasthaus-kronenhof.de")));
        assert!(!is_brand_query("deutsches gasthaus in der nähe", "Gasthaus Kronenhof", Some("gasthaus-kronenhof.de")));

        assert!(is_brand_query("dach terrassen systeme", "DACH Terrassen Systeme", Some("dachterrassensysteme.de")));
        assert!(!is_brand_query("terrassendach alu", "DACH Terrassen Systeme", Some("dachterrassensysteme.de")));
        assert!(!is_brand_query("terrassen systeme preise", "DACH Terrassen Systeme", Some("dach-terrassen-systeme.de")));
    }

    #[test]
    fn action_lifecycle_freezes_28_day_before_after() {
        let dir = std::env::temp_dir().join(format!("rt_seo_test_{}", uuid::Uuid::new_v4()));
        let conn = db::open(&dir, 1024).unwrap();
        db::migrate(&conn).unwrap();

        conn.execute("INSERT INTO website (id, website_id, name, domain, created_at) VALUES (1, 'w1', 'Gasthaus Kronenhof', 'gasthaus-kronenhof.de', 0)", []).unwrap();
        conn.execute("INSERT INTO gsc_site (website_id, property, synced_until) VALUES (1, 'https://gasthaus-kronenhof.de/', '2026-12-03')", []).unwrap();

        // Seed 28 days before 2026-11-01 (Oct 4..Oct 31): 1 click/day, 20 impr/day, pos 6.0
        let oct4 = NaiveDate::from_ymd_opt(2026, 10, 4).unwrap();
        for i in 0..28 {
            let d = (oct4 + Days::new(i)).to_string();
            conn.execute("INSERT INTO gsc_day VALUES (1, ?1, 1, 20, 6.0)", [&d]).unwrap();
            conn.execute("INSERT INTO gsc_query VALUES (1, ?1, 'kronenhof speisekarte', '/speisekarte', 1, 20, 6.0)", [&d]).unwrap();
        }
        // Settle buffer Nov 1..Nov 3 + 28-day after window Nov 4..Dec 1: 3 clicks/day, 25 impr/day, pos 2.2
        let nov1 = NaiveDate::from_ymd_opt(2026, 11, 1).unwrap();
        for i in 0..33 {
            let d = (nov1 + Days::new(i)).to_string();
            conn.execute("INSERT INTO gsc_day VALUES (1, ?1, 3, 25, 2.2)", [&d]).unwrap();
            conn.execute("INSERT INTO gsc_query VALUES (1, ?1, 'kronenhof speisekarte', '/speisekarte', 3, 25, 2.2)", [&d]).unwrap();
        }

        let (_, b_agg, _) = measure_subject(&conn, 1, Some("kronenhof speisekarte"), Some("/speisekarte"), oct4, NaiveDate::from_ymd_opt(2026, 10, 31).unwrap()).unwrap();
        conn.execute(
            "INSERT INTO gsc_action (website_id, status, kind, query, page, note, acted_date, created_at, base_days, base_clicks, base_impressions, base_position)
             VALUES (1, 'done', 'nearTop', 'kronenhof speisekarte', '/speisekarte', 'Title updated', '2026-11-01', 0, 28, ?1, ?2, ?3)",
            params![b_agg.clicks, b_agg.impressions, b_agg.pos()],
        ).unwrap();

        // Mid-window (synced_until = Nov 17 -> 14 of 28 days measured)
        let mid = evaluate_actions(&conn, 1, NaiveDate::from_ymd_opt(2026, 11, 17)).unwrap();
        assert_eq!(mid[0]["phase"], "measuring");
        assert_eq!(mid[0]["daysMeasured"], 14);
        assert_eq!(mid[0]["before"]["clicks"], 28);
        assert_eq!(mid[0]["after"]["clicks"], 84); // 42 raw clicks in 14d -> 84 per 28d

        // Completed window (synced_until = Dec 3 >= Dec 1) freezes exact 28-day result
        let done = evaluate_actions(&conn, 1, NaiveDate::from_ymd_opt(2026, 12, 3)).unwrap();
        assert_eq!(done[0]["phase"], "complete");
        assert_eq!(done[0]["after"]["clicks"], 84);
        assert_eq!(done[0]["deltaClicks"], 56);
        assert_eq!(done[0]["after"]["position"], 2.2);

        let frozen: i64 = conn.query_row("SELECT after_frozen FROM gsc_action WHERE website_id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(frozen, 1);

        // Report summary trims both periods equally when synced_until lags behind cur.1:
        // cur = Nov 10..Dec 05 (synced_until Dec 03 -> 2 days lag -> Nov 10..Dec 03 = 24 days * 3 clicks = 72)
        // prev = Oct 10..Nov 04 (trimmed by 2 days -> Oct 10..Nov 02: 22 Oct days * 1 + 2 Nov days * 3 = 28)
        let rep = report_summary(
            &conn,
            1,
            (NaiveDate::from_ymd_opt(2026, 11, 10).unwrap(), NaiveDate::from_ymd_opt(2026, 12, 5).unwrap()),
            (NaiveDate::from_ymd_opt(2026, 10, 10).unwrap(), NaiveDate::from_ymd_opt(2026, 11, 4).unwrap()),
        )
        .unwrap()
        .unwrap();
        assert_eq!(rep["hasData"], true);
        assert_eq!(rep["effectiveEnd"], "2026-12-03");
        assert_eq!(rep["compareEffectiveEnd"], "2026-11-02");
        assert_eq!(rep["current"]["clicks"], 72);
        assert_eq!(rep["previous"]["clicks"], 28);

        let _ = std::fs::remove_file(&dir);
    }
}
