use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use rusqlite::types::Value as SqlValue;
use rusqlite::{OptionalExtension, params, params_from_iter};
use serde_json::{Value, json};

use super::auth::{AuthUser, iso};
use super::filters::Filters;
use super::websites::website_for;
use crate::crypto::visit_str;
use crate::error::{ApiResult, AppError};
use crate::state::AppState;

type Q = Query<HashMap<String, String>>;

fn is_privacy(user: &AuthUser, w: &crate::state::WebsiteInfo) -> bool {
    user.share.is_some() && w.share_session_privacy
}

/// Rounds a timestamp down to a 6-hour UTC bucket so shared privacy views never expose exact clock times.
fn coarse_iso(ms: i64) -> String {
    const SIX_HOURS_MS: i64 = 6 * 3_600_000;
    iso(ms.div_euclid(SIX_HOURS_MS) * SIX_HOURS_MS)
}

fn search_clause(search: &Option<String>, privacy: bool, params: &mut Vec<SqlValue>) -> String {
    match search {
        Some(s) => {
            let like = format!("%{s}%");
            if privacy {
                for _ in 0..3 {
                    params.push(SqlValue::Text(like.clone()));
                }
                " AND (s.city LIKE ? OR s.device LIKE ? OR s.country LIKE ?)".into()
            } else {
                for _ in 0..6 {
                    params.push(SqlValue::Text(like.clone()));
                }
                " AND (s.distinct_id LIKE ? OR s.city LIKE ? OR s.browser LIKE ? OR s.os LIKE ? OR s.device LIKE ? OR s.country LIKE ?)".into()
            }
        }
        None => String::new(),
    }
}

pub async fn list(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), false)?;
    let wid = website.id;
    let privacy = is_privacy(&user, &website);
    let out = state
        .db
        .run(move |conn| {
            let mut params = Vec::new();
            let from = f.from_where(wid, true, "", &mut params);
            let search = search_clause(&f.search, privacy, &mut params);
            let count: i64 = conn.query_row(
                &format!("SELECT count(DISTINCT e.session_id) {from}{search}"),
                params_from_iter(params.iter()),
                |r| r.get(0),
            )?;
            let sql = format!(
                "SELECT s.session_id, s.browser, s.os, s.device, s.screen, s.language, s.country, s.region, s.city, s.distinct_id,
                        min(e.created_at), max(e.created_at) AS last_at, count(DISTINCT e.visit_id),
                        sum(CASE WHEN e.event_type = 1 THEN 1 ELSE 0 END), sum(CASE WHEN e.event_type = 2 THEN 1 ELSE 0 END),
                        max(e.hostname)
                 {from}{search} GROUP BY e.session_id ORDER BY last_at DESC LIMIT {} OFFSET {}",
                f.page_size,
                (f.page - 1) * f.page_size
            );
            let mut stmt = conn.prepare(&sql)?;
            let data = stmt
                .query_map(params_from_iter(params.iter()), |r| {
                    let first_ms: i64 = r.get(10)?;
                    let last_ms: i64 = r.get(11)?;
                    let fmt_ts = if privacy { coarse_iso } else { iso };
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "websiteId": website.uuid,
                        "browser": if privacy { None } else { r.get::<_, Option<String>>(1)? },
                        "os": if privacy { None } else { r.get::<_, Option<String>>(2)? },
                        "device": r.get::<_, Option<String>>(3)?,
                        "screen": if privacy { None } else { r.get::<_, Option<String>>(4)? },
                        "language": if privacy { None } else { r.get::<_, Option<String>>(5)? },
                        "country": r.get::<_, Option<String>>(6)?,
                        "region": r.get::<_, Option<String>>(7)?,
                        "city": r.get::<_, Option<String>>(8)?,
                        "distinctId": if privacy { None } else { r.get::<_, Option<String>>(9)? },
                        "firstAt": fmt_ts(first_ms),
                        "lastAt": fmt_ts(last_ms),
                        "createdAt": fmt_ts(last_ms),
                        "visits": r.get::<_, i64>(12)?,
                        "views": r.get::<_, i64>(13)?,
                        "events": r.get::<_, i64>(14)?,
                        "hostname": r.get::<_, Option<String>>(15)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(json!({ "data": data, "count": count, "page": f.page, "pageSize": f.page_size, "privacy": privacy }))
        })
        .await?;
    Ok(Json(out))
}

pub async fn stats(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), true)?;
    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let mut params = Vec::new();
            let from = f.from_where(wid, true, "", &mut params);
            let sql = format!(
                "SELECT sum(CASE WHEN e.event_type = 1 THEN 1 ELSE 0 END), count(DISTINCT e.session_id), count(DISTINCT e.visit_id),
                        count(DISTINCT s.country), sum(CASE WHEN e.event_type = 2 THEN 1 ELSE 0 END) {from}"
            );
            Ok(conn.query_row(&sql, params_from_iter(params.iter()), |r| {
                let v = |i: usize| -> rusqlite::Result<i64> { Ok(r.get::<_, Option<i64>>(i)?.unwrap_or(0)) };
                Ok(json!({
                    "pageviews": { "value": v(0)? },
                    "visitors": { "value": v(1)? },
                    "visits": { "value": v(2)? },
                    "countries": { "value": v(3)? },
                    "events": { "value": v(4)? },
                }))
            })?)
        })
        .await?;
    Ok(Json(out))
}

/// 7×24 matrix (Sunday first) of unique visitors by weekday and hour.
pub async fn weekly(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), true)?;
    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let mut params = vec![SqlValue::Text(f.tz.clone())];
            let from = f.from_where(wid, false, " AND e.event_type != 2", &mut params);
            let sql = format!("SELECT wdh(e.created_at, ?) AS t, count(DISTINCT e.session_id) {from} GROUP BY t");
            let mut grid = vec![vec![0i64; 24]; 7];
            let mut stmt = conn.prepare(&sql)?;
            let mut rows = stmt.query(params_from_iter(params.iter()))?;
            while let Some(r) = rows.next()? {
                let t: String = r.get(0)?;
                if let Some((d, h)) = t.split_once(':')
                    && let (Ok(d), Ok(h)) = (d.parse::<usize>(), h.parse::<usize>())
                        && d < 7 && h < 24 {
                            grid[d][h] = r.get(1)?;
                        }
            }
            Ok(json!(grid))
        })
        .await?;
    Ok(Json(out))
}

fn session_row_id(conn: &rusqlite::Connection, website: i64, sid: &str) -> Result<i64, AppError> {
    conn.query_row("SELECT id FROM session WHERE session_id = ?1 AND website_id = ?2", params![sid, website], |r| r.get(0))
        .optional()?
        .ok_or_else(AppError::not_found)
}

/// Deletes a session with all its events (admin only), e.g. to remove bot traffic.
pub async fn delete(State(state): State<AppState>, user: AuthUser, Path((id, sid)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let website = website_for(&state, &user, &id)?;
    let wid = website.id;
    let row = state.db.run(move |conn| session_row_id(conn, wid, &sid)).await?;
    state
        .writer
        .send(crate::ingest::WriteOp::DeleteSession { session: row })
        .await
        .map_err(|_| AppError::internal("writer unavailable"))?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn detail(State(state): State<AppState>, user: AuthUser, Path((id, sid)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let wid = website.id;
    let privacy = is_privacy(&user, &website);
    let out = state
        .db
        .run(move |conn| {
            let row = session_row_id(conn, wid, &sid)?;
            let fmt_ts = if privacy { coarse_iso } else { iso };
            let base = conn.query_row(
                "SELECT session_id, distinct_id, browser, os, device, screen, language, country, region, city, created_at
                 FROM session WHERE id = ?1",
                [row],
                |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "websiteId": website.uuid,
                        "distinctId": if privacy { None } else { r.get::<_, Option<String>>(1)? },
                        "browser": if privacy { None } else { r.get::<_, Option<String>>(2)? },
                        "os": if privacy { None } else { r.get::<_, Option<String>>(3)? },
                        "device": r.get::<_, Option<String>>(4)?,
                        "screen": if privacy { None } else { r.get::<_, Option<String>>(5)? },
                        "language": if privacy { None } else { r.get::<_, Option<String>>(6)? },
                        "country": r.get::<_, Option<String>>(7)?,
                        "region": r.get::<_, Option<String>>(8)?,
                        "city": r.get::<_, Option<String>>(9)?,
                        "createdAt": fmt_ts(r.get(10)?),
                    }))
                },
            )?;
            let (visits, views, events, first, last): (i64, i64, i64, Option<i64>, Option<i64>) = conn.query_row(
                "SELECT count(DISTINCT visit_id), coalesce(sum(CASE WHEN event_type = 1 THEN 1 ELSE 0 END), 0),
                        coalesce(sum(CASE WHEN event_type = 2 THEN 1 ELSE 0 END), 0), min(created_at), max(created_at)
                 FROM website_event WHERE session_id = ?1",
                [row],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )?;
            let totaltime: i64 = conn.query_row(
                "SELECT coalesce(sum((mx - mn) / 1000), 0) FROM (
                   SELECT max(created_at) AS mx, min(created_at) AS mn FROM website_event WHERE session_id = ?1 GROUP BY visit_id)",
                [row],
                |r| r.get(0),
            )?;
            let referrer: Option<String> = conn
                .query_row(
                    "SELECT referrer_domain FROM website_event WHERE session_id = ?1 AND coalesce(referrer_domain, '') != ''
                     ORDER BY created_at LIMIT 1",
                    [row],
                    |r| r.get(0),
                )
                .optional()?;
            let mut out = base;
            out["visits"] = json!(visits);
            out["views"] = json!(views);
            out["events"] = json!(events);
            out["totaltime"] = json!(totaltime);
            out["firstAt"] = json!(first.map(fmt_ts));
            out["lastAt"] = json!(last.map(fmt_ts));
            out["referrerDomain"] = json!(referrer);
            out["privacy"] = json!(privacy);
            Ok(out)
        })
        .await?;
    Ok(Json(out))
}

pub async fn activity(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, sid)): Path<(String, String)>,
    Query(q): Q,
) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), false)?;
    let wid = website.id;
    let privacy = is_privacy(&user, &website);
    let out = state
        .db
        .run(move |conn| {
            let row = session_row_id(conn, wid, &sid)?;
            let fmt_ts = if privacy { coarse_iso } else { iso };
            let mut stmt = conn.prepare(
                "SELECT e.created_at, e.url_path, e.url_query, e.referrer_domain, e.id, e.event_type, e.event_name, e.visit_id,
                        e.hostname, e.page_title, EXISTS (SELECT 1 FROM event_data d WHERE d.event_id = e.id)
                 FROM website_event e WHERE e.session_id = ?1 AND e.created_at BETWEEN ?2 AND ?3
                 ORDER BY e.created_at DESC LIMIT 500",
            )?;
            let data = stmt
                .query_map(params![row, f.start, f.end], |r| {
                    Ok(json!({
                        "createdAt": fmt_ts(r.get(0)?),
                        "urlPath": r.get::<_, String>(1)?,
                        "urlQuery": r.get::<_, Option<String>>(2)?,
                        "referrerDomain": r.get::<_, Option<String>>(3)?,
                        "eventId": r.get::<_, i64>(4)?.to_string(),
                        "eventType": r.get::<_, i64>(5)?,
                        "eventName": r.get::<_, Option<String>>(6)?,
                        "visitId": visit_str(r.get(7)?),
                        "hostname": r.get::<_, Option<String>>(8)?,
                        "pageTitle": r.get::<_, Option<String>>(9)?,
                        "hasData": r.get::<_, bool>(10)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(data))
        })
        .await?;
    Ok(Json(out))
}

pub async fn properties(State(state): State<AppState>, user: AuthUser, Path((id, sid)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    if is_privacy(&user, &website) {
        return Ok(Json(json!([])));
    }
    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let row = session_row_id(conn, wid, &sid)?;
            let mut stmt = conn.prepare(
                "SELECT data_key, data_type, string_value, number_value, date_value, created_at
                 FROM session_data WHERE session_id = ?1 ORDER BY data_key",
            )?;
            let data = stmt
                .query_map([row], |r| {
                    Ok(json!({
                        "websiteId": website.uuid,
                        "sessionId": sid,
                        "dataKey": r.get::<_, String>(0)?,
                        "dataType": r.get::<_, i64>(1)?,
                        "stringValue": r.get::<_, Option<String>>(2)?,
                        "numberValue": r.get::<_, Option<f64>>(3)?,
                        "dateValue": r.get::<_, Option<i64>>(4)?.map(iso),
                        "createdAt": iso(r.get(5)?),
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(data))
        })
        .await?;
    Ok(Json(out))
}
