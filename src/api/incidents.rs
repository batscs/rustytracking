//! Incident management: outages found by the uptime monitor plus incidents added by hand
//! (planned maintenance ...), each with a category and a note. Categories are editable.
//! Everyone can read the incidents of their own websites; only admins change anything.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

use super::auth::{AuthUser, iso};
use crate::db::now_ms;
use crate::error::{ApiResult, AppError};
use crate::state::AppState;

const MAX_LIST: i64 = 5000;

fn admin_only(user: &AuthUser) -> Result<(), AppError> {
    if user.share.is_some() || !user.is_admin() { Err(AppError::unauthorized()) } else { Ok(()) }
}

fn logged_in(user: &AuthUser) -> Result<(), AppError> {
    if user.share.is_some() { Err(AppError::unauthorized()) } else { Ok(()) }
}

/// Accepts milliseconds or an ISO date.
fn time_of(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp_millis()))
}

fn categories(conn: &rusqlite::Connection) -> rusqlite::Result<Vec<Value>> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.name, c.color, c.planned, (SELECT count(*) FROM incident i WHERE i.category_id = c.id)
         FROM incident_category c ORDER BY c.position, c.id",
    )?;
    stmt.query_map([], |r| {
        Ok(json!({
            "id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "color": r.get::<_, String>(2)?,
            "planned": r.get::<_, i64>(3)? != 0, "incidents": r.get::<_, i64>(4)?,
        }))
    })?
    .collect()
}

pub async fn list(State(state): State<AppState>, user: AuthUser, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    logged_in(&user)?;
    let now = now_ms();
    let start: i64 = q.get("startAt").and_then(|v| v.parse().ok()).unwrap_or(now - 30 * 86_400_000);
    let end: i64 = q.get("endAt").and_then(|v| v.parse().ok()).unwrap_or(now);
    let site = q.get("websiteId").cloned().unwrap_or_default().to_ascii_lowercase();
    let admin = user.is_admin();
    let uid = user.id.clone();
    let out = state
        .db
        .run(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT i.id, w.website_id, w.name, i.started_at, i.ended_at, i.reason, i.note, i.category_id, i.manual
                 FROM incident i JOIN website w ON w.id = i.website_id
                 WHERE w.deleted_at IS NULL AND (?1 OR w.user_id = ?2 OR w.id IN (SELECT website_id FROM website_user WHERE user_id = ?2))
                   AND i.started_at <= ?4 AND coalesce(i.ended_at, ?5) >= ?3 AND (?6 = '' OR w.website_id = ?6)
                 ORDER BY i.started_at DESC LIMIT ?7",
            )?;
            let incidents = stmt
                .query_map(params![admin, uid, start, end, now, site, MAX_LIST], |r| {
                    let s: i64 = r.get(3)?;
                    let e: Option<i64> = r.get(4)?;
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "websiteId": r.get::<_, String>(1)?,
                        "websiteName": r.get::<_, String>(2)?,
                        "start": iso(s), "end": e.map(iso), "durationMs": e.unwrap_or(now) - s,
                        "reason": r.get::<_, Option<String>>(5)?,
                        "note": r.get::<_, Option<String>>(6)?,
                        "categoryId": r.get::<_, Option<i64>>(7)?,
                        "manual": r.get::<_, i64>(8)? != 0,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            let mut stmt = conn.prepare(
                "SELECT w.website_id, w.name, coalesce(m.uptime_on, 0) FROM website w LEFT JOIN monitor m ON m.website_id = w.id
                 WHERE w.deleted_at IS NULL AND w.pending = 0 AND (?1 OR w.user_id = ?2 OR w.id IN (SELECT website_id FROM website_user WHERE user_id = ?2)) ORDER BY w.name COLLATE NOCASE",
            )?;
            let websites = stmt
                .query_map(params![admin, uid], |r| {
                    Ok(json!({ "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "uptimeOn": r.get::<_, i64>(2)? != 0 }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(json!({ "incidents": incidents, "categories": categories(conn)?, "websites": websites }))
        })
        .await?;
    Ok(Json(out))
}

fn category_exists(conn: &rusqlite::Connection, id: Option<i64>) -> Result<(), AppError> {
    if let Some(id) = id {
        let ok: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM incident_category WHERE id = ?1)", [id], |r| r.get(0))?;
        if !ok {
            return Err(AppError::bad_request("Unknown category"));
        }
    }
    Ok(())
}

fn clean_note(v: &Value) -> Option<String> {
    v.as_str().map(|s| s.trim().chars().take(2000).collect::<String>()).filter(|s| !s.is_empty())
}

/// Adds an incident by hand, e.g. a maintenance window (also one in the future).
pub async fn create(State(state): State<AppState>, user: AuthUser, Json(body): Json<Value>) -> ApiResult<Json<Value>> {
    admin_only(&user)?;
    let site = state
        .website(body["websiteId"].as_str().unwrap_or(""))
        .ok_or_else(|| AppError::bad_request("Unknown website"))?;
    let start = time_of(&body["start"]).ok_or_else(|| AppError::bad_request("Start is required"))?;
    let end = time_of(&body["end"]);
    if end.is_some_and(|e| e < start) {
        return Err(AppError::bad_request("The end must be after the start"));
    }
    let category = body["categoryId"].as_i64();
    let note = clean_note(&body["note"]);
    let id = state
        .db
        .run(move |conn| {
            category_exists(conn, category)?;
            conn.execute(
                "INSERT INTO incident (website_id, started_at, ended_at, reason, note, category_id, manual) VALUES (?1, ?2, ?3, NULL, ?4, ?5, 1)",
                params![site.id, start, end, note, category],
            )?;
            Ok(conn.last_insert_rowid())
        })
        .await?;
    Ok(Json(json!({ "id": id })))
}

/// Changes category and note; start and end only of incidents added by hand (the
/// monitor's own times are measurements).
pub async fn update(State(state): State<AppState>, user: AuthUser, Path(id): Path<i64>, Json(body): Json<Value>) -> ApiResult<Json<Value>> {
    admin_only(&user)?;
    state
        .db
        .run(move |conn| {
            let row: Option<(i64, Option<i64>, bool)> = conn
                .query_row("SELECT started_at, ended_at, manual FROM incident WHERE id = ?1", [id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0))
                })
                .optional()?;
            let (mut start, mut end, manual) = row.ok_or_else(AppError::not_found)?;
            if let Some(v) = body.get("categoryId") {
                let c = v.as_i64();
                category_exists(conn, c)?;
                conn.execute("UPDATE incident SET category_id = ?2 WHERE id = ?1", params![id, c])?;
            }
            if let Some(v) = body.get("note") {
                conn.execute("UPDATE incident SET note = ?2 WHERE id = ?1", params![id, clean_note(v)])?;
            }
            if manual && (body.get("start").is_some() || body.get("end").is_some()) {
                if let Some(s) = body.get("start").and_then(time_of) {
                    start = s;
                }
                if let Some(v) = body.get("end") {
                    end = time_of(v);
                }
                if end.is_some_and(|e| e < start) {
                    return Err(AppError::bad_request("The end must be after the start"));
                }
                conn.execute("UPDATE incident SET started_at = ?2, ended_at = ?3 WHERE id = ?1", params![id, start, end])?;
            }
            Ok(())
        })
        .await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn delete(State(state): State<AppState>, user: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    admin_only(&user)?;
    let n = state.db.run(move |conn| Ok(conn.execute("DELETE FROM incident WHERE id = ?1", [id])?)).await?;
    if n == 0 {
        return Err(AppError::not_found());
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

fn valid_color(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit())
}

fn category_fields(body: &Value) -> Result<(Option<String>, Option<String>, Option<bool>), AppError> {
    let name = match body.get("name") {
        Some(v) => {
            let n = v.as_str().unwrap_or("").trim().chars().take(60).collect::<String>();
            if n.is_empty() {
                return Err(AppError::bad_request("Name is required"));
            }
            Some(n)
        }
        None => None,
    };
    let color = match body.get("color") {
        Some(v) => {
            let c = v.as_str().unwrap_or("").to_ascii_lowercase();
            if !valid_color(&c) {
                return Err(AppError::bad_request("Invalid color"));
            }
            Some(c)
        }
        None => None,
    };
    Ok((name, color, body.get("planned").and_then(Value::as_bool)))
}

pub async fn list_categories(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    logged_in(&user)?;
    let out = state.db.run(|conn| Ok(categories(conn)?)).await?;
    Ok(Json(Value::Array(out)))
}

pub async fn create_category(State(state): State<AppState>, user: AuthUser, Json(body): Json<Value>) -> ApiResult<Json<Value>> {
    admin_only(&user)?;
    let (name, color, planned) = category_fields(&body)?;
    let name = name.ok_or_else(|| AppError::bad_request("Name is required"))?;
    let color = color.unwrap_or_else(|| "#8a8f98".into());
    let id = state
        .db
        .run(move |conn| {
            conn.execute(
                "INSERT INTO incident_category (name, color, planned, position)
                 VALUES (?1, ?2, ?3, (SELECT coalesce(max(position), -1) + 1 FROM incident_category))",
                params![name, color, planned.unwrap_or(false)],
            )?;
            Ok(conn.last_insert_rowid())
        })
        .await?;
    Ok(Json(json!({ "id": id })))
}

pub async fn update_category(State(state): State<AppState>, user: AuthUser, Path(id): Path<i64>, Json(body): Json<Value>) -> ApiResult<Json<Value>> {
    admin_only(&user)?;
    let (name, color, planned) = category_fields(&body)?;
    let n = state
        .db
        .run(move |conn| {
            Ok(conn.execute(
                "UPDATE incident_category SET name = coalesce(?2, name), color = coalesce(?3, color), planned = coalesce(?4, planned) WHERE id = ?1",
                params![id, name, color, planned],
            )?)
        })
        .await?;
    if n == 0 {
        return Err(AppError::not_found());
    }
    Ok(Json(json!({ "ok": true })))
}

/// Deletes a category; its incidents become uncategorized.
pub async fn delete_category(State(state): State<AppState>, user: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    admin_only(&user)?;
    let n = state
        .db
        .run(move |conn| {
            let tx = conn.transaction()?;
            tx.execute("UPDATE incident SET category_id = NULL WHERE category_id = ?1", [id])?;
            let n = tx.execute("DELETE FROM incident_category WHERE id = ?1", [id])?;
            tx.commit()?;
            Ok(n)
        })
        .await?;
    if n == 0 {
        return Err(AppError::not_found());
    }
    Ok(Json(json!({ "ok": true })))
}
