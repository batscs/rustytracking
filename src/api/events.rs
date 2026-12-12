use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter};
use serde_json::{Value, json};

use super::auth::{AuthUser, iso};
use super::filters::Filters;
use super::websites::website_for;
use crate::crypto::visit_str;
use crate::error::{ApiResult, AppError};
use crate::state::AppState;

type Q = Query<HashMap<String, String>>;

/// Paged list of pageviews and custom events.
pub async fn list(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), false)?;
    let event_type = q.get("eventType").and_then(|v| v.parse::<i64>().ok());
    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let mut params = Vec::new();
            let extra = match event_type {
                Some(1) => " AND e.event_type = 1",
                Some(2) => " AND e.event_type = 2",
                _ => "",
            };
            let from = f.from_where(wid, true, extra, &mut params);
            let search = match &f.search {
                Some(s) => {
                    params.push(SqlValue::Text(format!("%{s}%")));
                    params.push(SqlValue::Text(format!("%{s}%")));
                    if event_type == Some(2) {
                        " AND (e.event_name LIKE ? OR e.url_path LIKE ?)"
                    } else {
                        " AND ((e.event_name LIKE ? AND e.event_type = 2) OR (e.url_path LIKE ? AND e.event_type = 1))"
                    }
                }
                None => "",
            };
            let count: i64 =
                conn.query_row(&format!("SELECT count(*) {from}{search}"), params_from_iter(params.iter()), |r| r.get(0))?;
            let sql = format!(
                "SELECT e.id, s.session_id, e.visit_id, e.created_at, e.hostname, e.url_path, e.url_query, e.referrer_path,
                        e.referrer_query, e.referrer_domain, s.country, s.city, s.device, s.os, s.browser, e.page_title,
                        e.event_type, e.event_name, EXISTS (SELECT 1 FROM event_data d WHERE d.event_id = e.id)
                 {from}{search} ORDER BY e.created_at DESC LIMIT {} OFFSET {}",
                f.page_size,
                (f.page - 1) * f.page_size
            );
            let mut stmt = conn.prepare(&sql)?;
            let data = stmt
                .query_map(params_from_iter(params.iter()), |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?.to_string(),
                        "websiteId": website.uuid,
                        "sessionId": r.get::<_, String>(1)?,
                        "visitId": visit_str(r.get(2)?),
                        "createdAt": iso(r.get(3)?),
                        "hostname": r.get::<_, Option<String>>(4)?,
                        "urlPath": r.get::<_, String>(5)?,
                        "urlQuery": r.get::<_, Option<String>>(6)?,
                        "referrerPath": r.get::<_, Option<String>>(7)?,
                        "referrerQuery": r.get::<_, Option<String>>(8)?,
                        "referrerDomain": r.get::<_, Option<String>>(9)?,
                        "country": r.get::<_, Option<String>>(10)?,
                        "city": r.get::<_, Option<String>>(11)?,
                        "device": r.get::<_, Option<String>>(12)?,
                        "os": r.get::<_, Option<String>>(13)?,
                        "browser": r.get::<_, Option<String>>(14)?,
                        "pageTitle": r.get::<_, Option<String>>(15)?,
                        "eventType": r.get::<_, i64>(16)?,
                        "eventName": r.get::<_, Option<String>>(17)?,
                        "hasData": r.get::<_, bool>(18)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(json!({ "data": data, "count": count, "page": f.page, "pageSize": f.page_size }))
        })
        .await?;
    Ok(Json(out))
}

/// Custom events per time bucket: `[{ x: eventName, t: bucket, y: count }]`.
pub async fn series(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), true)?;
    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let mut params = vec![SqlValue::Text(f.unit.clone()), SqlValue::Text(f.tz.clone())];
            let from = f.from_where(wid, false, " AND e.event_type = 2", &mut params);
            let sql = format!("SELECT e.event_name, tzb(e.created_at, ?, ?) AS t, count(*) {from} GROUP BY 1, 2 ORDER BY 2");
            let mut stmt = conn.prepare(&sql)?;
            let data = stmt
                .query_map(params_from_iter(params.iter()), |r| {
                    Ok(json!({ "x": r.get::<_, Option<String>>(0)?, "t": r.get::<_, String>(1)?, "y": r.get::<_, i64>(2)? }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(data))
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
            let from = f.from_where(wid, false, " AND e.event_type = 2", &mut params);
            let sql = format!(
                "SELECT count(*), count(DISTINCT e.session_id), count(DISTINCT e.visit_id), count(DISTINCT e.event_name) {from}"
            );
            Ok(conn.query_row(&sql, params_from_iter(params.iter()), |r| {
                Ok(json!({ "data": {
                    "events": r.get::<_, i64>(0)?,
                    "visitors": r.get::<_, i64>(1)?,
                    "visits": r.get::<_, i64>(2)?,
                    "uniqueEvents": r.get::<_, i64>(3)?,
                }}))
            })?)
        })
        .await?;
    Ok(Json(out))
}

pub async fn event_data(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, event_id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let eid: i64 = event_id.parse().map_err(|_| AppError::not_found())?;
    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT data_key, data_type, string_value, number_value, date_value, created_at
                 FROM event_data WHERE event_id = ?1 AND website_id = ?2 ORDER BY data_key",
            )?;
            let data = stmt
                .query_map(params![eid, wid], |r| {
                    Ok(json!({
                        "websiteId": website.uuid,
                        "eventId": event_id,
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

/// Event names and their property keys: `[{ eventName, propertyName, total }]`.
pub async fn data_properties(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Query(q): Q,
) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), true)?;
    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let mut params = Vec::new();
            let from = f.from_where(wid, false, " AND e.event_type = 2", &mut params);
            let sql = format!(
                "SELECT e.event_name, d.data_key, count(*) {from} GROUP BY 1, 2 ORDER BY 1, 3 DESC"
            )
            .replacen("FROM website_event e", "FROM website_event e JOIN event_data d ON d.event_id = e.id", 1);
            let mut stmt = conn.prepare(&sql)?;
            let data = stmt
                .query_map(params_from_iter(params.iter()), |r| {
                    Ok(json!({
                        "eventName": r.get::<_, Option<String>>(0)?,
                        "propertyName": r.get::<_, String>(1)?,
                        "total": r.get::<_, i64>(2)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(data))
        })
        .await?;
    Ok(Json(out))
}

/// Values of one event property: `[{ value, total }]`.
pub async fn data_values(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), true)?;
    let event = q.get("event").cloned().unwrap_or_default();
    let property = q.get("propertyName").cloned().ok_or_else(|| AppError::bad_request("Missing propertyName"))?;
    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let mut params = Vec::new();
            let from = f.from_where(wid, false, " AND e.event_type = 2", &mut params);
            params.push(SqlValue::Text(event));
            params.push(SqlValue::Text(property));
            let sql = format!(
                "SELECT coalesce(d.string_value, ''), count(*) {from} AND e.event_name = ? AND d.data_key = ?
                 GROUP BY 1 ORDER BY 2 DESC LIMIT 100"
            )
            .replacen("FROM website_event e", "FROM website_event e JOIN event_data d ON d.event_id = e.id", 1);
            let mut stmt = conn.prepare(&sql)?;
            let data = stmt
                .query_map(params_from_iter(params.iter()), |r| {
                    Ok(json!({ "value": r.get::<_, String>(0)?, "total": r.get::<_, i64>(1)? }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(data))
        })
        .await?;
    Ok(Json(out))
}
