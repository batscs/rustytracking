//! User management (admins only). Besides admins there are users with read-only access
//! to the websites assigned to them. New users can get an invitation link to set their
//! own password, optionally sent by e-mail.

use axum::Json;
use axum::extract::{Path, State};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

use super::auth::{AuthUser, hash_password, invite_token, iso};
use super::settings::BRAND_NAME_KEY;
use crate::db::now_ms;
use crate::error::{ApiResult, AppError};
use crate::state::AppState;

fn require_admin(user: &AuthUser) -> Result<(), AppError> {
    if user.share.is_none() && user.is_admin() { Ok(()) } else { Err(AppError::unauthorized()) }
}

const USER_COLUMNS: &str = "u.user_id, u.username, u.role, u.created_at, u.email,
    (SELECT group_concat(w.website_id) FROM website_user wu JOIN website w ON w.id = wu.website_id
      WHERE wu.user_id = u.user_id AND w.deleted_at IS NULL)";

fn row_json(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let sites: Option<String> = r.get(5)?;
    Ok(json!({
        "id": r.get::<_, String>(0)?,
        "username": r.get::<_, String>(1)?,
        "role": r.get::<_, String>(2)?,
        "createdAt": iso(r.get(3)?),
        "email": r.get::<_, Option<String>>(4)?,
        "websites": sites.map(|s| s.split(',').map(String::from).collect::<Vec<_>>()).unwrap_or_default(),
    }))
}

fn load(conn: &rusqlite::Connection, id: &str) -> rusqlite::Result<Option<Value>> {
    conn.query_row(&format!("SELECT {USER_COLUMNS} FROM user u WHERE u.user_id = ?1"), [id], row_json).optional()
}

pub async fn list(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    let data = state
        .db
        .run(|conn| {
            let mut stmt = conn.prepare(&format!("SELECT {USER_COLUMNS} FROM user u ORDER BY u.username"))?;
            Ok(stmt.query_map([], row_json)?.collect::<Result<Vec<_>, _>>()?)
        })
        .await?;
    let count = data.len();
    Ok(Json(json!({ "data": data, "count": count, "page": 1, "pageSize": count })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserBody {
    username: Option<String>,
    password: Option<String>,
    role: Option<String>,
    email: Option<String>,
    /// Website ids (uuids) the user may read; replaces the current list.
    websites: Option<Vec<String>>,
    /// Send the invitation link by e-mail (needs an e-mail address and SMTP).
    send_invite: Option<bool>,
    /// Address of this installation as the admin's browser sees it, for links in e-mails.
    origin: Option<String>,
    /// Language of the invitation e-mail ("en"/"de").
    lang: Option<String>,
}

fn valid_role(role: &str) -> bool {
    matches!(role, "admin" | "user")
}

/// None = not given; Some(None) = cleared.
fn clean_email(e: Option<String>) -> Result<Option<Option<String>>, AppError> {
    match e {
        None => Ok(None),
        Some(e) => {
            let e = e.trim().to_string();
            if e.is_empty() {
                return Ok(Some(None));
            }
            if e.len() > 200 || !e.contains('@') || e.contains(char::is_whitespace) {
                return Err(AppError::bad_request("Invalid e-mail address"));
            }
            Ok(Some(Some(e)))
        }
    }
}

fn set_websites(conn: &rusqlite::Connection, user_id: &str, sites: &[String]) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM website_user WHERE user_id = ?1", [user_id])?;
    for s in sites {
        conn.execute(
            "INSERT OR IGNORE INTO website_user (website_id, user_id)
             SELECT id, ?2 FROM website WHERE website_id = ?1 AND deleted_at IS NULL",
            params![s.to_ascii_lowercase(), user_id],
        )?;
    }
    Ok(())
}

fn invite_url(origin: Option<&str>, token: &str) -> String {
    let origin = origin
        .map(|o| o.trim().trim_end_matches('/'))
        .filter(|o| (o.starts_with("https://") || o.starts_with("http://")) && !o.contains(char::is_whitespace))
        .unwrap_or("");
    format!("{origin}/invite/{token}")
}

async fn send_invite_mail(state: &AppState, to: String, username: String, url: String, lang: Option<String>) -> Result<(), AppError> {
    let (cfg, brand) = state
        .db
        .run(|conn| Ok((crate::mail::load(conn)?, crate::db::get_kv(conn, "setting", BRAND_NAME_KEY)?)))
        .await?;
    if !cfg.is_configured() {
        return Err(AppError::bad_request("E-mail is not set up yet (Settings → Email)."));
    }
    let brand = brand.filter(|b| !b.trim().is_empty()).unwrap_or_else(|| "rustytracking".into());
    let (subject, body) = if lang.as_deref() == Some("de") {
        (
            format!("Einladung zu {brand}"),
            format!(
                "Hallo {username},\n\nSie wurden zu {brand} eingeladen und können dort die Statistiken Ihrer Websites ansehen.\n\nLegen Sie über diesen Link Ihr Passwort fest (gültig 7 Tage):\n{url}\n\nIhr Benutzername: {username}\n"
            ),
        )
    } else {
        (
            format!("Invitation to {brand}"),
            format!(
                "Hello {username},\n\nyou have been invited to {brand}, where you can view the statistics of your websites.\n\nSet your password with this link (valid for 7 days):\n{url}\n\nYour username: {username}\n"
            ),
        )
    };
    tokio::task::spawn_blocking(move || crate::mail::send(&cfg, &[to], &subject, &body))
        .await
        .map_err(|e| AppError::internal(e.to_string()))?
        .map_err(|e| AppError::bad_request(format!("The e-mail could not be sent: {e}")))
}

pub async fn create(State(state): State<AppState>, user: AuthUser, Json(body): Json<UserBody>) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    let username = body
        .username
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty())
        .ok_or_else(|| AppError::bad_request("Username is required"))?;
    let email = clean_email(body.email)?.flatten();
    let send = body.send_invite.unwrap_or(false);
    if send && email.is_none() {
        return Err(AppError::bad_request("An e-mail address is needed to send an invitation."));
    }
    // Without a password the user gets an invitation link to set one.
    let password = match body.password.filter(|p| !p.is_empty()) {
        Some(p) if p.len() < 8 => return Err(AppError::bad_request("Password must be at least 8 characters")),
        other => other,
    };
    let role = body.role.unwrap_or_else(|| "user".into());
    if !valid_role(&role) {
        return Err(AppError::bad_request("Invalid role"));
    }
    let hash = hash_password(&password.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string()))?;
    let id = uuid::Uuid::new_v4().to_string();
    let sites = body.websites.unwrap_or_default();
    let (uid, uname, mail, h) = (id.clone(), username.clone(), email.clone(), hash.clone());
    let mut out = state
        .db
        .run(move |conn| {
            let exists: Option<String> =
                conn.query_row("SELECT user_id FROM user WHERE username = ?1", [&uname], |r| r.get(0)).optional()?;
            if exists.is_some() {
                return Err(AppError::bad_request("User already exists").with_code("user-already-exists"));
            }
            conn.execute(
                "INSERT INTO user (user_id, username, password, role, created_at, email) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![uid, uname, h, role, now_ms(), mail],
            )?;
            set_websites(conn, &uid, &sites)?;
            load(conn, &uid)?.ok_or_else(AppError::not_found)
        })
        .await?;
    state.reload_websites().await?;
    if password.is_none() {
        let url = invite_url(body.origin.as_deref(), &invite_token(&state, &id, &hash));
        out["inviteUrl"] = json!(url);
        if send && let Some(to) = email {
            // The user exists either way; a mail problem is reported and the link can still be copied.
            match send_invite_mail(&state, to, username, url, body.lang).await {
                Ok(()) => out["inviteSent"] = json!(true),
                Err(e) => out["inviteError"] = json!(e.to_string()),
            }
        }
    }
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
    let email = clean_email(body.email)?;
    let username = body.username.map(|u| u.trim().to_string()).filter(|u| !u.is_empty());
    let role = body.role;
    let sites = body.websites;
    let changed_sites = sites.is_some();
    let out = state
        .db
        .run(move |conn| {
            if let Some(u) = username {
                let taken: bool = conn.query_row(
                    "SELECT EXISTS (SELECT 1 FROM user WHERE username = ?1 AND user_id != ?2)",
                    params![u, id],
                    |r| r.get(0),
                )?;
                if taken {
                    return Err(AppError::bad_request("User already exists").with_code("user-already-exists"));
                }
                conn.execute("UPDATE user SET username = ?2 WHERE user_id = ?1", params![id, u])?;
            }
            if let Some(h) = hash {
                conn.execute("UPDATE user SET password = ?2 WHERE user_id = ?1", params![id, h])?;
            }
            if let Some(r) = role {
                conn.execute("UPDATE user SET role = ?2 WHERE user_id = ?1", params![id, r])?;
            }
            if let Some(e) = email {
                conn.execute("UPDATE user SET email = ?2 WHERE user_id = ?1", params![id, e])?;
            }
            if let Some(s) = sites {
                set_websites(conn, &id, &s)?;
            }
            conn.execute("UPDATE user SET updated_at = ?2 WHERE user_id = ?1", params![id, now_ms()])?;
            load(conn, &id)?.ok_or_else(AppError::not_found)
        })
        .await?;
    if changed_sites {
        state.reload_websites().await?;
    }
    Ok(Json(out))
}

/// A new link to set the password (for an invitation that expired, or a forgotten
/// password); optionally sent by e-mail.
pub async fn invite(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Json(body): Json<UserBody>) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    let uid = id.clone();
    let row: Option<(String, Option<String>, String)> = state
        .db
        .run(move |conn| {
            Ok(conn
                .query_row("SELECT username, email, password FROM user WHERE user_id = ?1", [&uid], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })
                .optional()?)
        })
        .await?;
    let (username, email, hash) = row.ok_or_else(AppError::not_found)?;
    let url = invite_url(body.origin.as_deref(), &invite_token(&state, &id, &hash));
    let mut out = json!({ "inviteUrl": url });
    if body.send_invite.unwrap_or(false) {
        let to = email.ok_or_else(|| AppError::bad_request("An e-mail address is needed to send an invitation."))?;
        send_invite_mail(&state, to, username, url, body.lang).await?;
        out["inviteSent"] = json!(true);
    }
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
            conn.execute("DELETE FROM website_user WHERE user_id = ?1", [&id])?;
            conn.execute("DELETE FROM user WHERE user_id = ?1", [&id])?;
            Ok(())
        })
        .await?;
    state.reload_websites().await?;
    Ok(Json(json!({ "ok": true })))
}
