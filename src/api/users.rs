use axum::Json;
use axum::extract::{Path, State};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

use super::auth::{AuthUser, hash_password, iso};
use crate::db::now_ms;
use crate::error::{ApiResult, AppError};
use crate::state::AppState;

fn require_admin(user: &AuthUser) -> Result<(), AppError> {
    if user.is_admin() { Ok(()) } else { Err(AppError::unauthorized()) }
}

fn row_json(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, String>(0)?,
        "username": r.get::<_, String>(1)?,
        "role": r.get::<_, String>(2)?,
        "createdAt": iso(r.get(3)?),
    }))
}

pub async fn list(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    let data = state
        .db
        .run(|conn| {
            let mut stmt = conn.prepare("SELECT user_id, username, role, created_at FROM user ORDER BY username")?;
            Ok(stmt.query_map([], row_json)?.collect::<Result<Vec<_>, _>>()?)
        })
        .await?;
    let count = data.len();
    Ok(Json(json!({ "data": data, "count": count, "page": 1, "pageSize": count })))
}

#[derive(Deserialize)]
pub struct UserBody {
    username: Option<String>,
    password: Option<String>,
    role: Option<String>,
}

fn valid_role(role: &str) -> bool {
    matches!(role, "admin" | "user")
}

pub async fn create(State(state): State<AppState>, user: AuthUser, Json(body): Json<UserBody>) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    let username = body.username.map(|u| u.trim().to_string()).filter(|u| !u.is_empty()).ok_or_else(|| AppError::bad_request("Username is required"))?;
    let password = body.password.filter(|p| p.len() >= 8).ok_or_else(|| AppError::bad_request("Password must be at least 8 characters"))?;
    let role = body.role.unwrap_or_else(|| "user".into());
    if !valid_role(&role) {
        return Err(AppError::bad_request("Invalid role"));
    }
    let hash = hash_password(&password)?;
    let id = uuid::Uuid::new_v4().to_string();
    let out = state
        .db
        .run(move |conn| {
            let exists: Option<String> =
                conn.query_row("SELECT user_id FROM user WHERE username = ?1", [&username], |r| r.get(0)).optional()?;
            if exists.is_some() {
                return Err(AppError::bad_request("User already exists").with_code("user-already-exists"));
            }
            conn.execute(
                "INSERT INTO user (user_id, username, password, role, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, username, hash, role, now_ms()],
            )?;
            Ok(conn.query_row("SELECT user_id, username, role, created_at FROM user WHERE user_id = ?1", [&id], row_json)?)
        })
        .await?;
    Ok(Json(out))
}

pub async fn update(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UserBody>,
) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    if let Some(r) = &body.role {
        if !valid_role(r) {
            return Err(AppError::bad_request("Invalid role"));
        }
        if id == user.id && r != "admin" {
            return Err(AppError::bad_request("You cannot remove your own admin role"));
        }
    }
    let hash = match body.password.as_deref().filter(|p| !p.is_empty()) {
        Some(p) if p.len() < 8 => return Err(AppError::bad_request("Password must be at least 8 characters")),
        Some(p) => Some(hash_password(p)?),
        None => None,
    };
    let username = body.username.map(|u| u.trim().to_string()).filter(|u| !u.is_empty());
    let role = body.role;
    let out = state
        .db
        .run(move |conn| {
            if let Some(u) = username {
                conn.execute("UPDATE user SET username = ?2 WHERE user_id = ?1", params![id, u])?;
            }
            if let Some(h) = hash {
                conn.execute("UPDATE user SET password = ?2 WHERE user_id = ?1", params![id, h])?;
            }
            if let Some(r) = role {
                conn.execute("UPDATE user SET role = ?2 WHERE user_id = ?1", params![id, r])?;
            }
            conn.execute("UPDATE user SET updated_at = ?2 WHERE user_id = ?1", params![id, now_ms()])?;
            conn.query_row("SELECT user_id, username, role, created_at FROM user WHERE user_id = ?1", [&id], row_json)
                .optional()?
                .ok_or_else(AppError::not_found)
        })
        .await?;
    Ok(Json(out))
}

pub async fn delete(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    if id == user.id {
        return Err(AppError::bad_request("You cannot delete yourself"));
    }
    let admin_id = user.id.clone();
    state
        .db
        .run(move |conn| {
            // Hand the user's websites over to the admin who deletes the account.
            conn.execute("UPDATE website SET user_id = ?2 WHERE user_id = ?1", params![id, admin_id])?;
            conn.execute("DELETE FROM user WHERE user_id = ?1", [&id])?;
            Ok(())
        })
        .await?;
    state.reload_websites().await?;
    Ok(Json(json!({ "ok": true })))
}
