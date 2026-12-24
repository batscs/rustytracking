//! Client reports of one website: a freely chosen date range, optionally compared with a
//! second one, everything the printed report needs in one request. Off by default on public
//! share links unless explicitly enabled for that website.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use chrono::{Days, NaiveDate, TimeZone};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

use super::analytics::{metrics_query, series, source_metrics, stats_query};
use super::auth::{AuthUser, iso};
use super::filters::Filters;
use super::goals::{compute, load_goals};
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
const MODULES: [&str; 8] = ["sources", "pages", "devices", "countries", "goals", "events", "search", "uptime"];
const MAX_LOGO_BYTES: usize = 1_400_000;

#[derive(Default)]
struct ReportConfig {
    logo: String,
    accent: String,
    /// `None`: never chosen, the dashboard uses its default sections.
    modules: Option<String>,
    exclude: String,
}

impl ReportConfig {
    fn load(conn: &rusqlite::Connection, wid: i64) -> rusqlite::Result<Self> {
        Ok(conn
            .query_row("SELECT logo, accent, modules, exclude FROM report_config WHERE website_id = ?1", [wid], |r| {
                Ok(ReportConfig { logo: r.get(0)?, accent: r.get(1)?, modules: r.get(2)?, exclude: r.get(3)? })
            })
            .optional()?
            .unwrap_or_default())
    }

    fn excluded(&self) -> Vec<String> {
        self.exclude.split(',').filter(|s| !s.is_empty()).map(String::from).collect()
    }

    fn json(&self) -> Value {
        json!({
            "logo": self.logo,
            "accent": self.accent,
            "modules": self.modules.as_ref().map(|m| m.split(',').filter(|s| !s.is_empty()).collect::<Vec<_>>()),
            "exclude": self.excluded(),
        })
    }
}

pub async fn get_config(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let wid = website_for(&state, &user, &id)?.id;
    let mut out = state.db.run(move |conn| Ok(ReportConfig::load(conn, wid)?.json())).await?;
    if user.share.is_some() {
        // Which sources are left out is between the admin and the numbers.
        out["exclude"] = json!([]);
    }
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct ConfigBody {
    /// `data:image/png;base64,...`, or "" for none.
    logo: String,
    /// `#rrggbb`, or "" for the default.
    accent: String,
    modules: Vec<String>,
    exclude: String,
}

pub async fn set_config(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<ConfigBody>,
) -> ApiResult<Json<Value>> {
    let wid = website_admin(&state, &user, &id)?.id;
    if !body.logo.is_empty() && (!body.logo.starts_with("data:image/png;base64,") || body.logo.len() > MAX_LOGO_BYTES) {
        return Err(AppError::bad_request("Invalid report logo"));
    }
    let hex_colour = |s: &str| s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit());
    if !body.accent.is_empty() && !hex_colour(&body.accent) {
        return Err(AppError::bad_request("Invalid colour"));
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
    let cfg = ReportConfig { logo: body.logo, accent: body.accent, modules: Some(modules), exclude: exclude.join(",") };
    let out = state
        .db
        .run(move |conn| {
            conn.execute(
                "INSERT INTO report_config (website_id, logo, accent, modules, exclude) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(website_id) DO UPDATE SET logo = ?2, accent = ?3, modules = ?4, exclude = ?5",
                params![wid, cfg.logo, cfg.accent, cfg.modules, cfg.exclude],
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

pub async fn report(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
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

    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let tz = parse_tz(&cur.tz);
            let date = |ms: i64| tz.timestamp_millis_opt(ms).single().map(|d| d.date_naive()).unwrap_or(NaiveDate::MIN);

            let excluded = ReportConfig::load(conn, wid)?.excluded();
            cur.exclude_sources = excluded.clone();
            prev.exclude_sources = excluded;

            let mut lists = serde_json::Map::new();
            for (kind, limit) in LISTS {
                lists.insert(kind.to_string(), Value::Array(top_list(conn, wid, kind, limit, &cur, &prev)?));
            }

            let goals: Vec<_> = load_goals(conn, wid)?.into_iter().map(|(g, _)| g).collect();
            let conversions = if goals.is_empty() {
                Value::Null
            } else {
                let a = compute(conn, wid, &cur, &goals, None, Some("channel"))?;
                let b = compute(conn, wid, &prev, &goals, None, None)?;
                let goal_rows: Vec<Value> = goals
                    .iter()
                    .enumerate()
                    .map(|(i, g)| json!({ "name": g.name, "type": g.kind, "value": g.value, "converted": a.per_goal[i], "prev": b.per_goal[i] }))
                    .collect();
                let channels: Vec<Value> = a
                    .breakdown
                    .iter()
                    .filter(|r| r.2 > 0)
                    .take(8)
                    .map(|(x, v, c)| json!({ "x": x, "visitors": v, "converted": c }))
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
            }))
        })
        .await?;
    Ok(Json(out))
}
