//! Client reports of one website: a freely chosen date range, optionally compared with a
//! second one, everything the printed report needs in one request. Off by default on public
//! share links unless explicitly enabled for that website.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::http::header::HOST;
use chrono::{Datelike, Days, Months, NaiveDate, TimeZone};
use rusqlite::types::Value as SqlValue;
use rusqlite::{OptionalExtension, params, params_from_iter};
use serde::Deserialize;
use serde_json::{Value, json};

use super::analytics::{metrics_query, series, source_metrics, source_site, stats_query};
use super::auth::{AuthUser, iso};
use super::filters::Filters;
use super::goals::{compute, load_goals};
use super::settings::{brand_hidden_on_shares, load_contact};
use super::websites::{website_admin, website_for};
use crate::db::{bucket_label, parse_tz};
use crate::error::{ApiResult, AppError};
use crate::state::{AppState, BotFilter, parse_allowed_domains};

type Q = Query<HashMap<String, String>>;

/// Top lists in the report and how many rows each shows.
const LISTS: [(&str, i64); 7] =
    [("path", 10), ("entry", 10), ("channel", 10), ("referrer", 10), ("country", 10), ("device", 5), ("event", 10)];
/// Longest range per period (five years, so "since the beginning" works for grown websites).
const MAX_DAYS: i64 = 5 * 366;
/// Sections a report can contain besides the visitor numbers.
const MODULES: [&str; 16] = [
    "sources", "pages", "devices", "countries", "places", "goals", "enquiries", "events", "search", "uptime", "trend", "times", "bots",
    "glossary", "checklist", "thanks",
];
/// Places are only listed for these countries: further away they say little to a local client.
const PLACE_COUNTRIES: [&str; 3] = ["DE", "AT", "CH"];
const PLACES: usize = 12;
/// Bars in the development over time.
const TREND_LEN: usize = 12;

struct ReportConfig {
    /// `None`: never chosen, the dashboard uses its default sections.
    modules: Option<String>,
    exclude: String,
    /// `de`, `en` or "" for the dashboard's language.
    lang: String,
    /// Show the installation's name and logo as the author.
    branded: bool,
    /// Drop symbols in front of the website's name that only serve sorting ("# Name").
    clean_name: bool,
    /// Colour the report after the website's favicon.
    brand_colors: bool,
    /// `month` or `week`: bars of the development over time.
    trend_unit: String,
}

impl Default for ReportConfig {
    fn default() -> Self {
        ReportConfig {
            modules: None,
            exclude: String::new(),
            lang: "de".into(),
            branded: false,
            clean_name: true,
            brand_colors: true,
            trend_unit: "month".into(),
        }
    }
}

/// Domain this installation runs on (`analytics.example.com` → `example.com`), unless the
/// website belongs to it too. Clicks from there are the operator's own, not the client's.
fn own_domain(headers: &HeaderMap, website_domain: Option<&str>) -> Option<String> {
    let host = headers.get(HOST)?.to_str().ok()?;
    let name = host.rsplit_once(':').map_or(host, |(h, port)| if port.bytes().all(|b| b.is_ascii_digit()) { h } else { host });
    if !name.contains('.') || name.parse::<std::net::IpAddr>().is_ok() {
        return None;
    }
    let own = source_site(name);
    (website_domain.map(source_site).as_deref() != Some(own.as_str())).then_some(own)
}

fn website_domain(conn: &rusqlite::Connection, wid: i64) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT domain FROM website WHERE id = ?1", [wid], |r| r.get(0))
}

impl ReportConfig {
    fn load(conn: &rusqlite::Connection, wid: i64) -> rusqlite::Result<Self> {
        Ok(conn
            .query_row("SELECT modules, exclude, lang, branded, clean_name, brand_colors, trend_unit FROM report_config WHERE website_id = ?1", [wid], |r| {
                Ok(ReportConfig {
                    modules: r.get(0)?,
                    exclude: r.get(1)?,
                    lang: r.get(2)?,
                    branded: r.get(3)?,
                    clean_name: r.get(4)?,
                    brand_colors: r.get(5)?,
                    trend_unit: r.get(6)?,
                })
            })
            .optional()?
            .unwrap_or_default())
    }

    fn excluded(&self) -> Vec<String> {
        self.exclude.split(',').filter(|s| !s.is_empty()).map(String::from).collect()
    }

    fn json(&self) -> Value {
        json!({
            "modules": self.modules.as_ref().map(|m| m.split(',').filter(|s| !s.is_empty()).collect::<Vec<_>>()),
            "exclude": self.excluded(),
            "lang": self.lang,
            "branded": self.branded,
            "cleanName": self.clean_name,
            "brandColors": self.brand_colors,
            "trendUnit": self.trend_unit,
        })
    }
}

pub async fn get_config(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let wid = website_for(&state, &user, &id)?.id;
    let mut out = state
        .db
        .run(move |conn| {
            let mut out = ReportConfig::load(conn, wid)?.json();
            out["own"] = json!(own_domain(&headers, website_domain(conn, wid)?.as_deref()));
            Ok(out)
        })
        .await?;
    if user.share.is_some() {
        // Which sources are left out is between the admin and the numbers.
        out["exclude"] = json!([]);
        out["own"] = Value::Null;
    }
    Ok(Json(out))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigBody {
    modules: Vec<String>,
    exclude: String,
    lang: String,
    branded: bool,
    clean_name: bool,
    brand_colors: bool,
    trend_unit: String,
}

pub async fn set_config(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<ConfigBody>,
) -> ApiResult<Json<Value>> {
    let wid = website_admin(&state, &user, &id)?.id;
    if !matches!(body.lang.as_str(), "" | "de" | "en") {
        return Err(AppError::bad_request("Invalid language"));
    }
    if !matches!(body.trend_unit.as_str(), "month" | "week") {
        return Err(AppError::bad_request("Invalid unit"));
    }
    let modules = MODULES.into_iter().filter(|m| body.modules.iter().any(|b| b == m)).collect::<Vec<_>>().join(",");
    let mut exclude: Vec<String> = parse_allowed_domains(Some(&body.exclude))
        .into_iter()
        .map(|d| d.trim_start_matches("*.").trim_start_matches("www.").to_string())
        .filter(|d| !d.is_empty())
        .collect();
    exclude.sort();
    exclude.dedup();
    exclude.truncate(50);
    let cfg = ReportConfig {
        modules: Some(modules),
        exclude: exclude.join(","),
        lang: body.lang,
        branded: body.branded,
        clean_name: body.clean_name,
        brand_colors: body.brand_colors,
        trend_unit: body.trend_unit,
    };
    let out = state
        .db
        .run(move |conn| {
            conn.execute(
                "INSERT INTO report_config (website_id, modules, exclude, lang, branded, clean_name, brand_colors, trend_unit)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(website_id) DO UPDATE SET modules = ?2, exclude = ?3, lang = ?4, branded = ?5,
                   clean_name = ?6, brand_colors = ?7, trend_unit = ?8",
                params![wid, cfg.modules, cfg.exclude, cfg.lang, cfg.branded, cfg.clean_name, cfg.brand_colors, cfg.trend_unit],
            )?;
            Ok(cfg.json())
        })
        .await?;
    Ok(Json(out))
}

fn ms(q: &HashMap<String, String>, key: &str) -> Option<i64> {
    q.get(key).and_then(|v| v.parse().ok())
}

/// Visitors per day, week or month (depending on the length) over `[range_start .. range_end]`,
/// with gaps filled in as 0. Each visitor counts once per bar.
fn buckets(conn: &rusqlite::Connection, wid: i64, f: &Filters, range_start: i64, range_end: i64) -> rusqlite::Result<Value> {
    let tz = parse_tz(&f.tz);
    let day = |ms: i64| tz.timestamp_millis_opt(ms).single().map(|d| d.date_naive());
    let (Some(first), Some(last)) = (day(range_start), day(range_end)) else { return Ok(Value::Null) };
    let (unit, code) = match (last - first).num_days() + 1 {
        ..=45 => ("day", 2),
        46..=200 => ("week", 5),
        _ => ("month", 3),
    };
    let mut f = f.clone();
    f.unit = unit.into();
    let sessions = if f.start <= f.end { series(conn, wid, &f)?.1 } else { Vec::new() };
    let visitors: HashMap<&str, i64> = sessions.iter().filter_map(|p| Some((p["x"].as_str()?, p["y"].as_i64()?))).collect();
    let mut rows: Vec<(String, NaiveDate, NaiveDate)> = Vec::new();
    let mut d = first;
    while d <= last {
        let noon = tz.from_local_datetime(&d.and_hms_opt(12, 0, 0).unwrap()).earliest().map(|x| x.timestamp_millis()).unwrap_or(0);
        let key = bucket_label(noon, code, &tz);
        match rows.last_mut() {
            Some(row) if row.0 == key => row.2 = d,
            _ => rows.push((key, d, d)),
        }
        d = d + Days::new(1);
    }
    let rows: Vec<Value> = rows
        .into_iter()
        .map(|(key, from, to)| json!({ "from": from.to_string(), "to": to.to_string(), "visitors": visitors.get(key.as_str()).copied().unwrap_or(0) }))
        .collect();
    Ok(json!({ "unit": unit, "rows": rows }))
}

/// First day of the week or month `d` lies in, and of the one after it.
fn trend_bucket(d: NaiveDate, unit: &str) -> (NaiveDate, NaiveDate) {
    if unit == "week" {
        let monday = d - Days::new(d.weekday().num_days_from_monday().into());
        (monday, monday + Days::new(7))
    } else {
        let first = d.with_day(1).unwrap();
        (first, first + Months::new(1))
    }
}

/// The last twelve weeks or months up to the one `until` lies in, whatever the report's own
/// period. Whole weeks and months, except where the measurement begins and for the current one.
fn trend(conn: &rusqlite::Connection, wid: i64, f: &Filters, unit: &str, until: NaiveDate, reset_at: Option<i64>) -> rusqlite::Result<Value> {
    let tz = parse_tz(&f.tz);
    let day = |ms: i64| tz.timestamp_millis_opt(ms).single().map(|d| d.date_naive());
    let midnight = |d: NaiveDate| {
        // Where the clock is turned at midnight, the day begins an hour later.
        (0..3).find_map(|h| tz.from_local_datetime(&d.and_hms_opt(h, 0, 0)?).earliest()).map_or(0, |x| x.timestamp_millis())
    };
    let first: Option<i64> = conn.query_row(
        "SELECT min(created_at) FROM website_event WHERE website_id = ?1 AND created_at >= ?2",
        params![wid, reset_at.unwrap_or(0)],
        |r| r.get(0),
    )?;
    let now = crate::db::now_ms();
    let (Some(first), Some(today)) = (first, day(now)) else { return Ok(json!({ "unit": unit, "rows": [] })) };
    let Some(first_day) = day(first) else { return Ok(json!({ "unit": unit, "rows": [] })) };

    let mut rows = Vec::new();
    let (mut from, mut next) = trend_bucket(until.min(today), unit);
    let running = next > today;
    while rows.len() < TREND_LEN && next > first_day {
        let range = f.with_range(midnight(from).max(first), (midnight(next) - 1).min(now));
        let s = stats_query(conn, wid, &range)?;
        let last = next - Days::new(1);
        let clicks: Option<i64> = conn.query_row(
            "SELECT sum(clicks) FROM gsc_day WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3",
            params![wid, from.to_string(), last.to_string()],
            |r| r.get(0),
        )?;
        rows.push(json!({
            "from": from.to_string(), "to": last.to_string(),
            "visitors": s["visitors"], "visits": s["visits"], "pageviews": s["pageviews"], "clicks": clicks,
        }));
        (from, next) = trend_bucket(from - Days::new(1), unit);
    }
    rows.reverse();
    // `next` is now the first day of the oldest bar.
    let late = !rows.is_empty() && first_day > next;
    Ok(json!({
        "unit": unit,
        "rows": rows,
        "since": late.then(|| first_day.to_string()),
        "until": running.then(|| today.to_string()),
    }))
}

/// Everything recorded next to what the bot filter keeps; the difference is automated.
fn bots(conn: &rusqlite::Connection, wid: i64, cur: &Filters, prev: &Filters, start: i64, end: i64) -> Result<Value, AppError> {
    // The page has to agree with the rest of the report, unless that counts everything.
    let filter = if cur.bot_filter == BotFilter::Off { BotFilter::Strict } else { cur.bot_filter };
    let with = |f: &Filters, bot_filter| Filters { bot_filter, ..f.clone() };
    let visitors = |f: &Filters| -> rusqlite::Result<i64> {
        Ok(if f.start <= f.end { stats_query(conn, wid, f)?["visitors"].as_i64().unwrap_or(0) } else { 0 })
    };
    let (all, real) = (with(cur, BotFilter::Off), with(cur, filter));
    let mut chart = buckets(conn, wid, &all, start, end)?;
    let kept = buckets(conn, wid, &real, start, end)?;
    if let (Some(rows), Some(kept)) = (chart["rows"].as_array_mut(), kept["rows"].as_array()) {
        for (row, kept) in rows.iter_mut().zip(kept) {
            row["real"] = kept["visitors"].clone();
        }
    }
    let countries = |f: &Filters| if f.start <= f.end { metrics_query(conn, wid, "country", f, 1000, 0) } else { Ok(Vec::new()) };
    let kept: HashMap<String, i64> =
        countries(&real)?.iter().filter_map(|r| Some((r["x"].as_str()?.to_string(), r["y"].as_i64()?))).collect();
    let mut from: Vec<(String, i64)> = countries(&all)?
        .iter()
        .filter_map(|r| {
            let x = r["x"].as_str()?.to_string();
            let y = r["y"].as_i64()? - kept.get(&x).copied().unwrap_or(0);
            Some((x, y))
        })
        .filter(|r| r.1 > 0)
        .collect();
    from.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    Ok(json!({
        "all": visitors(&all)?,
        "real": visitors(&real)?,
        "prevAll": visitors(&with(prev, BotFilter::Off))?,
        "prevReal": visitors(&with(prev, filter))?,
        "buckets": chart,
        "excluded": cur.bot_filter != BotFilter::Off,
        "countries": from.into_iter().take(8).map(|(x, y)| json!({ "x": x, "y": y })).collect::<Vec<_>>(),
    }))
}

/// When visits begin: 7×24 counts (Monday first), and how often each weekday occurs in the
/// measured part of the period, so a month with five Mondays does not favour them.
fn times(conn: &rusqlite::Connection, wid: i64, f: &Filters) -> rusqlite::Result<Value> {
    let mut grid = vec![vec![0i64; 24]; 7];
    let mut days = [0i64; 7];
    let first: Option<i64> =
        conn.query_row("SELECT min(created_at) FROM website_event WHERE website_id = ?1", [wid], |r| r.get(0))?;
    let (start, end) = (f.start.max(first.unwrap_or(i64::MAX)), f.end.min(crate::db::now_ms()));
    if start > end {
        return Ok(json!({ "grid": grid, "days": days }));
    }
    let tz = parse_tz(&f.tz);
    let day = |ms: i64| tz.timestamp_millis_opt(ms).single().map(|d| d.date_naive());
    if let (Some(mut d), Some(last)) = (day(start), day(end)) {
        while d <= last {
            days[d.weekday().num_days_from_monday() as usize] += 1;
            d = d + Days::new(1);
        }
    }
    let mut args = vec![SqlValue::Text(f.tz.clone())];
    let from = f.from_where(wid, false, " AND e.event_type != 2", &mut args);
    let sql = format!(
        "SELECT wdh(t, ?) AS slot, count(*) FROM (SELECT min(e.created_at) AS t {from} GROUP BY e.session_id, e.visit_id) GROUP BY slot"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query(params_from_iter(args.iter()))?;
    while let Some(r) = rows.next()? {
        let slot: String = r.get(0)?;
        if let Some((d, h)) = slot.split_once(':')
            && let (Ok(d), Ok(h)) = (d.parse::<usize>(), h.parse::<usize>())
            && d < 7
            && h < 24
        {
            // `wdh` counts from Sunday.
            grid[(d + 6) % 7][h] = r.get(1)?;
        }
    }
    Ok(json!({ "grid": grid, "days": days }))
}

/// Most frequent towns in Germany, Austria and Switzerland. `known`: visitors with a town
/// there, `visitors`: all visitors from these countries.
fn places(conn: &rusqlite::Connection, wid: i64, cur: &Filters, prev: &Filters) -> Result<Value, AppError> {
    let load = |kind: &str, f: &Filters| if f.start <= f.end { metrics_query(conn, wid, kind, f, 100_000, 0) } else { Ok(Vec::new()) };
    let here = |c: Option<&str>| c.is_some_and(|c| PLACE_COUNTRIES.contains(&c));
    let towns = |f: &Filters| -> Result<Vec<(String, String, i64)>, AppError> {
        Ok(load("city", f)?
            .iter()
            .filter(|r| here(r["country"].as_str()))
            .filter_map(|r| Some((r["x"].as_str()?.to_string(), r["country"].as_str()?.to_string(), r["y"].as_i64()?)))
            .collect())
    };
    let now = towns(cur)?;
    let before: HashMap<(String, String), i64> = towns(prev)?.into_iter().map(|(x, c, y)| ((x, c), y)).collect();
    let visitors: i64 = load("country", cur)?.iter().filter(|r| here(r["x"].as_str())).filter_map(|r| r["y"].as_i64()).sum();
    Ok(json!({
        "known": now.iter().map(|r| r.2).sum::<i64>(),
        "visitors": visitors,
        "count": now.len(),
        "rows": now.into_iter().take(PLACES).map(|(x, country, y)| {
            let key = (x, country);
            let prev = before.get(&key).copied().unwrap_or(0);
            json!({ "x": key.0, "country": key.1, "y": y, "prev": prev })
        }).collect::<Vec<_>>(),
    }))
}

/// Where visitors came from, by channel and website, each with its value in the comparison range.
fn sources(conn: &rusqlite::Connection, wid: i64, cur: &Filters, prev: &Filters) -> rusqlite::Result<Vec<Value>> {
    let load = |f: &Filters| if f.start <= f.end { source_metrics(conn, wid, f) } else { Ok(HashMap::new()) };
    let (now, before) = (load(cur)?, load(prev)?);
    let mut rows: Vec<_> = now.into_iter().collect();
    rows.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    Ok(rows
        .into_iter()
        .map(|(k, y)| json!({ "channel": k.0, "x": k.1, "y": y, "prev": before.get(&k).copied().unwrap_or(0) }))
        .collect())
}

/// Top rows of the current range, each with its value in the comparison range.
fn top_list(conn: &rusqlite::Connection, wid: i64, kind: &str, limit: i64, cur: &Filters, prev: &Filters) -> Result<Vec<Value>, AppError> {
    let rows = if cur.start <= cur.end { metrics_query(conn, wid, kind, cur, limit, 0)? } else { Vec::new() };
    let before: HashMap<String, i64> = if prev.start <= prev.end {
        metrics_query(conn, wid, kind, prev, 1000, 0)?
            .iter()
            .filter_map(|r| Some((r["x"].as_str()?.to_string(), r["y"].as_i64()?)))
            .collect()
    } else {
        HashMap::new()
    };
    Ok(rows
        .into_iter()
        .map(|r| {
            let x = r["x"].as_str().unwrap_or("").to_string();
            let prev = before.get(&x).copied().unwrap_or(0);
            json!({ "x": x, "y": r["y"], "prev": prev })
        })
        .collect())
}

/// Availability, unplanned downtime and planned maintenance windows for a period.
fn uptime(conn: &rusqlite::Connection, wid: i64, start: i64, end: i64) -> rusqlite::Result<Value> {
    let (checks, failures): (i64, i64) = conn.query_row(
        "SELECT coalesce(sum(checks), 0), coalesce(sum(failures), 0) FROM uptime_hour
         WHERE website_id = ?1 AND hour BETWEEN ?2 AND ?3",
        params![wid, start / 3_600_000 * 3_600_000, end],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let now = crate::db::now_ms();
    let eff_end = end.min(now);
    let (incidents, down_ms, maintenance): (i64, i64, i64) = if eff_end >= start {
        let (inc, down): (i64, i64) = conn.query_row(
            "SELECT count(*), coalesce(sum(min(coalesce(i.ended_at, ?4), ?3) - max(i.started_at, ?2)), 0)
             FROM incident i LEFT JOIN incident_category c ON c.id = i.category_id
             WHERE i.website_id = ?1 AND coalesce(c.planned, 0) = 0
               AND i.started_at <= ?3 AND coalesce(i.ended_at, ?4) >= ?2",
            params![wid, start, eff_end, now],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let maint: i64 = conn.query_row(
            "SELECT count(*)
             FROM incident i JOIN incident_category c ON c.id = i.category_id
             WHERE i.website_id = ?1 AND c.planned = 1
               AND lower(c.name) NOT LIKE '%false%' AND lower(c.name) NOT LIKE '%fehlalarm%'
               AND i.started_at <= ?3 AND coalesce(i.ended_at, ?4) >= ?2",
            params![wid, start, eff_end, now],
            |r| r.get(0),
        )?;
        (inc, down, maint)
    } else {
        (0, 0, 0)
    };
    Ok(json!({
        "monitored": checks > 0,
        "availability": if checks > 0 { Some((checks - failures) as f64 / checks as f64 * 100.0) } else { None },
        "incidents": incidents,
        "downtimeMs": down_ms.max(0),
        "maintenance": maintenance,
    }))
}

fn clamp_reset(f: &mut Filters, reset_at: Option<i64>) {
    if let Some(reset) = reset_at {
        if reset > f.end {
            f.start = f.end + 1;
        } else {
            f.start = f.start.max(reset);
        }
    }
}

pub async fn report(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(q): Q,
) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    // Parse raw requested ranges first so a recent `reset_at` does not turn a valid
    // comparison period into a 400 error.
    let mut cur = Filters::parse(&q, None, true)?;
    cur.bot_filter = q
        .get("bots")
        .and_then(|raw| BotFilter::parse(raw))
        .unwrap_or(website.bot_filter);
    let (req_cur_start, req_cur_end) = (cur.start, cur.end);
    let (req_prev_start, req_prev_end) = match (ms(&q, "compareStartAt"), ms(&q, "compareEndAt")) {
        (Some(s), Some(e)) => (s, e),
        _ => cur.compare_range(),
    };
    for (s, e) in [(req_cur_start, req_cur_end), (req_prev_start, req_prev_end)] {
        if e <= s || e - s > MAX_DAYS * 86_400_000 {
            return Err(AppError::bad_request("Invalid date range"));
        }
    }
    let mut prev = cur.with_range(req_prev_start, req_prev_end);
    clamp_reset(&mut cur, website.reset_at);
    clamp_reset(&mut prev, website.reset_at);

    // Sections that cost extra queries are only worked out when the report shows them.
    let extra = |name: &str| q.get("with").is_some_and(|w| w.split(',').any(|x| x == name));
    let (with_trend, with_bots, with_times, with_places) = (extra("trend"), extra("bots"), extra("times"), extra("places"));
    let trend_unit = if q.get("trendUnit").is_some_and(|u| u == "week") { "week" } else { "month" };
    let shared = user.share.is_some();
    let reset_at = website.reset_at;
    let declared_bots = state.config.disable_bot_check;

    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let tz = parse_tz(&cur.tz);
            let date = |ms: i64| tz.timestamp_millis_opt(ms).single().map(|d| d.date_naive()).unwrap_or(NaiveDate::MIN);

            let config = ReportConfig::load(conn, wid)?;
            let mut excluded = config.excluded();
            excluded.extend(own_domain(&headers, website_domain(conn, wid)?.as_deref()));
            cur.exclude_sources = excluded.clone();
            prev.exclude_sources = excluded;
            cur.exclude_local = true;
            prev.exclude_local = true;

            // The name behind "Created by"; on public links only when the admin turned it on.
            let company = if shared && (brand_hidden_on_shares(conn)? || !config.branded) {
                Value::Null
            } else {
                load_contact(conn)?["company"].take()
            };
            // On public links only when the admin put the page with the contact into the report.
            let contact = if shared
                && (brand_hidden_on_shares(conn)? || !config.modules.is_some_and(|m| m.split(',').any(|x| x == "thanks")))
            {
                Value::Null
            } else {
                load_contact(conn)?
            };

            let mut lists = serde_json::Map::new();
            for (kind, limit) in LISTS {
                lists.insert(kind.to_string(), Value::Array(top_list(conn, wid, kind, limit, &cur, &prev)?));
            }

            let goals: Vec<_> = load_goals(conn, wid)?.into_iter().map(|(g, _)| g).collect();
            let conversions = if goals.is_empty() {
                Value::Null
            } else {
                let a = compute(conn, wid, &cur, &goals, None, Some("channel"))?;
                let b = compute(conn, wid, &prev, &goals, None, Some("channel"))?;
                let before: HashMap<&Option<String>, usize> = b.breakdown.iter().map(|r| (&r.0, r.2)).collect();
                let goal_rows: Vec<Value> = goals
                    .iter()
                    .enumerate()
                    .map(|(i, g)| json!({ "name": g.name, "type": g.kind, "value": g.value, "converted": a.per_goal[i], "prev": b.per_goal[i] }))
                    .collect();
                let channels: Vec<Value> = a
                    .breakdown
                    .iter()
                    .map(|r| json!({ "x": r.0, "visitors": r.1, "converted": r.2, "prev": before.get(&r.0).copied().unwrap_or(0) }))
                    .collect();
                json!({
                    "visitors": a.visitors, "converted": a.converted,
                    "prevVisitors": b.visitors, "prevConverted": b.converted,
                    "goals": goal_rows,
                    "channels": channels,
                })
            };

            let search = super::search::report_summary(
                conn,
                wid,
                (date(req_cur_start), date(req_cur_end)),
                (date(req_prev_start), date(req_prev_end)),
            )?;

            let uptime_on = conn
                .query_row("SELECT uptime_on FROM monitor WHERE website_id = ?1", [wid], |r| r.get::<_, i64>(0))
                .map(|v| v != 0)
                .unwrap_or(false);
            let cur_up = uptime(conn, wid, req_cur_start, req_cur_end)?;
            let uptime = if uptime_on || cur_up["monitored"].as_bool() == Some(true) {
                let prev_up = uptime(conn, wid, req_prev_start, req_prev_end)?;
                json!({ "current": cur_up, "previous": prev_up })
            } else {
                Value::Null
            };

            let (name, domain): (String, Option<String>) =
                conn.query_row("SELECT name, domain FROM website WHERE id = ?1", [wid], |r| Ok((r.get(0)?, r.get(1)?)))?;

            let zero_stats = || json!({ "pageviews": 0, "visitors": 0, "visits": 0, "bounces": 0, "totaltime": 0 });
            let stats = if cur.start <= cur.end { stats_query(conn, wid, &cur)? } else { zero_stats() };
            let compare_stats = if prev.start <= prev.end { stats_query(conn, wid, &prev)? } else { zero_stats() };

            Ok(json!({
                "website": { "id": id, "name": name, "domain": domain },
                "period": { "startAt": iso(req_cur_start), "endAt": iso(req_cur_end) },
                "comparePeriod": { "startAt": iso(req_prev_start), "endAt": iso(req_prev_end) },
                "stats": stats,
                "compareStats": compare_stats,
                "buckets": buckets(conn, wid, &cur, req_cur_start, req_cur_end)?,
                "sources": sources(conn, wid, &cur, &prev)?,
                "lists": lists,
                "conversions": conversions,
                "search": search,
                "uptime": uptime,
                "trend": if with_trend { trend(conn, wid, &cur, trend_unit, date(req_cur_end), reset_at)? } else { Value::Null },
                "bots": if with_bots { bots(conn, wid, &cur, &prev, req_cur_start, req_cur_end)? } else { Value::Null },
                "times": if with_times { times(conn, wid, &cur)? } else { Value::Null },
                "places": if with_places { places(conn, wid, &cur, &prev)? } else { Value::Null },
                "declaredBots": declared_bots,
                "contact": contact,
                "company": company,
            }))
        })
        .await?;
    Ok(Json(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trend_covers_whole_weeks_and_months_from_the_first_data() {
        let path = std::env::temp_dir().join(format!("rt_trend_test_{}", uuid::Uuid::new_v4()));
        let conn = crate::db::open(&path, 1024).unwrap();
        crate::db::migrate(&conn).unwrap();
        conn.execute("INSERT INTO website (id, website_id, name, created_at) VALUES (1, 'w1', 'Test', 0)", []).unwrap();
        // 14 January 2024 (a Sunday), 31 January 23:30 in Berlin and 1 March.
        for (id, at) in [(1, "2024-01-14T12:00:00Z"), (2, "2024-01-31T22:30:00Z"), (3, "2024-03-01T12:00:00Z")] {
            let at = chrono::DateTime::parse_from_rfc3339(at).unwrap().timestamp_millis();
            conn.execute("INSERT INTO session (id, session_id, website_id, created_at) VALUES (?1, ?1, 1, ?2)", params![id, at]).unwrap();
            conn.execute(
                "INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path) VALUES (1, ?1, ?1, ?2, 1, '/')",
                params![id, at],
            )
            .unwrap();
        }
        conn.execute("INSERT INTO gsc_day VALUES (1, '2024-02-29', 7, 70, 3.0)", []).unwrap();
        let q = [("startAt", "0"), ("endAt", "1"), ("timezone", "Europe/Berlin"), ("bots", "off")];
        let f = Filters::parse(&q.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), None, true).unwrap();
        let day = |s: &str| s.parse::<NaiveDate>().unwrap();

        let months = trend(&conn, 1, &f, "month", day("2024-03-10"), None).unwrap();
        let rows: Vec<_> = months["rows"].as_array().unwrap().iter().map(|r| (r["to"].as_str().unwrap(), r["visitors"].as_i64().unwrap(), r["clicks"].as_i64())).collect();
        assert_eq!(rows, [("2024-01-31", 2, None), ("2024-02-29", 0, Some(7)), ("2024-03-31", 1, None)]);
        assert_eq!(months["since"], "2024-01-14");
        assert_eq!(months["until"], Value::Null);

        let weeks = trend(&conn, 1, &f, "week", day("2024-02-04"), None).unwrap();
        let rows: Vec<_> = weeks["rows"].as_array().unwrap().iter().map(|r| (r["from"].as_str().unwrap(), r["visitors"].as_i64().unwrap())).collect();
        assert_eq!(rows, [("2024-01-08", 1), ("2024-01-15", 0), ("2024-01-22", 0), ("2024-01-29", 1)]);
        let weeks = trend(&conn, 1, &f, "week", day("2024-12-31"), None).unwrap();
        assert_eq!(weeks["rows"].as_array().unwrap().len(), TREND_LEN);
        assert_eq!(weeks["since"], Value::Null);

        assert_eq!(trend(&conn, 1, &f, "month", day("2023-12-31"), None).unwrap()["rows"], json!([]));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn times_count_visits_and_places_stay_in_dach() {
        let path = std::env::temp_dir().join(format!("rt_times_test_{}", uuid::Uuid::new_v4()));
        let conn = crate::db::open(&path, 1024).unwrap();
        crate::db::migrate(&conn).unwrap();
        conn.execute("INSERT INTO website (id, website_id, name, created_at) VALUES (1, 'w1', 'Test', 0)", []).unwrap();
        let ms = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap().timestamp_millis();
        // Sunday 23:30 UTC is Monday 00:30 in Berlin; the visit goes on into the next hour.
        for (id, country, city, at) in [
            (1, "DE", Some("Munich"), vec!["2024-01-14T23:30:00Z", "2024-01-15T00:10:00Z"]),
            (2, "DE", Some("Munich"), vec!["2024-01-21T12:00:00Z"]),
            (3, "CH", Some("Zurich"), vec!["2024-01-21T12:59:00Z"]),
            (4, "US", Some("Berlin"), vec!["2024-01-22T12:00:00Z"]),
            (5, "AT", None, vec!["2024-01-22T12:00:00Z"]),
        ] {
            conn.execute(
                "INSERT INTO session (id, session_id, website_id, created_at, country, city) VALUES (?1, ?1, 1, ?2, ?3, ?4)",
                params![id, ms(at[0]), country, city],
            )
            .unwrap();
            for t in at {
                conn.execute(
                    "INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path) VALUES (1, ?1, ?1, ?2, 1, '/')",
                    params![id, ms(t)],
                )
                .unwrap();
            }
        }
        // 1 January to Monday the 22nd; the measurement begins on Monday the 15th.
        let q = [("startAt", ms("2023-12-31T23:00:00Z").to_string()), ("endAt", ms("2024-01-22T22:59:59Z").to_string())];
        let mut q: HashMap<String, String> = q.into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        q.insert("timezone".into(), "Europe/Berlin".into());
        q.insert("bots".into(), "off".into());
        let f = Filters::parse(&q, None, true).unwrap();

        let t = times(&conn, 1, &f).unwrap();
        assert_eq!(t["days"], json!([2, 1, 1, 1, 1, 1, 1]));
        assert_eq!((&t["grid"][0][0], &t["grid"][0][1], &t["grid"][0][13], &t["grid"][6][13]), (&json!(1), &json!(0), &json!(2), &json!(2)));

        let p = places(&conn, 1, &f, &f.with_range(ms("2024-01-21T00:00:00Z"), ms("2024-01-22T00:00:00Z"))).unwrap();
        assert_eq!(
            p,
            json!({ "known": 3, "visitors": 4, "count": 2, "rows": [
                { "x": "Munich", "country": "DE", "y": 2, "prev": 1 },
                { "x": "Zurich", "country": "CH", "y": 1, "prev": 1 },
            ] })
        );
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn own_domain_comes_from_the_host() {
        let own = |host: &str, website: Option<&str>| {
            let mut h = HeaderMap::new();
            h.insert(HOST, host.parse().unwrap());
            own_domain(&h, website)
        };
        assert_eq!(own("analytics.example.com", Some("www.client.de")).as_deref(), Some("example.com"));
        assert_eq!(own("analytics.example.com:8443", None).as_deref(), Some("example.com"));
        // The operator's own website keeps its visits.
        assert_eq!(own("analytics.example.com", Some("www.example.com")), None);
        assert_eq!(own("localhost:3000", None), None);
        assert_eq!(own("192.168.0.4:3000", None), None);
        assert_eq!(own("[::1]:3000", None), None);
    }
}
