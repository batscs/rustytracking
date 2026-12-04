//! Website period-comparison reports: two freely chosen date ranges (e.g. November against
//! October), everything a client report needs in one request. Off by default on public
//! share links unless explicitly enabled for that website.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use chrono::{Days, NaiveDate, TimeZone};
use rusqlite::params;
use serde_json::{Value, json};

use super::analytics::{metrics_query, series, stats_query};
use super::auth::{AuthUser, iso};
use super::filters::Filters;
use super::goals::{compute, load_goals};
use super::websites::website_for;
use crate::db::{bucket_label, parse_tz};
use crate::error::{ApiResult, AppError};
use crate::state::{AppState, BotFilter};

type Q = Query<HashMap<String, String>>;

/// Top lists in the report and how many rows each shows.
const LISTS: [(&str, i64); 7] =
    [("path", 10), ("entry", 10), ("channel", 10), ("referrer", 10), ("country", 10), ("device", 5), ("event", 10)];
/// Longest range per period (a bit over a year).
const MAX_DAYS: i64 = 400;

fn ms(q: &HashMap<String, String>, key: &str) -> Option<i64> {
    q.get(key).and_then(|v| v.parse().ok())
}

/// Daily values over `[range_start .. range_end]`, with days without data filled in as 0.
fn daily(conn: &rusqlite::Connection, wid: i64, query_filter: &Filters, range_start: i64, range_end: i64) -> rusqlite::Result<Vec<Value>> {
    let tz = parse_tz(&query_filter.tz);
    let (pageviews, sessions) = if query_filter.start <= query_filter.end {
        series(conn, wid, query_filter)?
    } else {
        (Vec::new(), Vec::new())
    };
    let get = |list: &[Value]| -> HashMap<String, i64> {
        list.iter().filter_map(|p| Some((p["x"].as_str()?.to_string(), p["y"].as_i64()?))).collect()
    };
    let (pv, vs) = (get(&pageviews), get(&sessions));
    let day = |ms: i64| tz.timestamp_millis_opt(ms).single().map(|d| d.date_naive());
    let (Some(mut d), Some(last)) = (day(range_start), day(range_end)) else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    while d <= last {
        let noon = tz.from_local_datetime(&d.and_hms_opt(12, 0, 0).unwrap()).earliest().map(|x| x.timestamp_millis()).unwrap_or(0);
        let key = bucket_label(noon, 2, &tz);
        out.push(json!({
            "date": d.to_string(),
            "visitors": vs.get(&key).copied().unwrap_or(0),
            "views": pv.get(&key).copied().unwrap_or(0),
        }));
        d = d + Days::new(1);
    }
    Ok(out)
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
    cur.unit = "day".into();
    let mut prev = cur.with_range(req_prev_start, req_prev_end);
    clamp_reset(&mut cur, website.reset_at);
    clamp_reset(&mut prev, website.reset_at);

    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let tz = parse_tz(&cur.tz);
            let date = |ms: i64| tz.timestamp_millis_opt(ms).single().map(|d| d.date_naive()).unwrap_or(NaiveDate::MIN);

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
                "daily": daily(conn, wid, &cur, req_cur_start, req_cur_end)?,
                "compareDaily": daily(conn, wid, &prev, req_prev_start, req_prev_end)?,
                "lists": lists,
                "conversions": conversions,
                "search": search,
                "uptime": uptime,
            }))
        })
        .await?;
    Ok(Json(out))
}
