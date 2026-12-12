use axum::Json;
use axum::extract::{Path, Query, State};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

use super::auth::{AuthUser, iso};
use crate::db::now_ms;
use crate::error::{ApiResult, AppError};
use crate::ingest::WriteOp;
use crate::state::{AppState, BotFilter, WebsiteInfo, parse_allowed_domains};

/// Resolves a website the user may access.
pub fn website_for(state: &AppState, user: &AuthUser, id: &str) -> Result<WebsiteInfo, AppError> {
    let w = state.website(id).ok_or_else(AppError::not_found)?;
    if let Some(shared) = &user.share {
        return if *shared == w.uuid { Ok(w) } else { Err(AppError::unauthorized()) };
    }
    if user.is_admin() || w.user_id.as_deref() == Some(user.id.as_str()) || w.viewers.iter().any(|v| *v == user.id) {
        Ok(w)
    } else {
        Err(AppError::unauthorized())
    }
}

/// Changing a website (settings, goals, monitoring, sharing) is for admins only; other
/// users have read-only access to the websites assigned to them.
pub fn website_admin(state: &AppState, user: &AuthUser, id: &str) -> Result<WebsiteInfo, AppError> {
    let w = website_for(state, user, id)?;
    if user.share.is_none() && user.is_admin() { Ok(w) } else { Err(AppError::unauthorized()) }
}


const COLUMNS: &str = "website_id, name, domain, share_id, reset_at, user_id, created_at, updated_at, allowed_domains, pending,
    coalesce((SELECT uptime_on FROM monitor m WHERE m.website_id = website.id), 0),
    coalesce((SELECT speed_on FROM monitor m WHERE m.website_id = website.id), 0),
    (SELECT last_at FROM share_view v WHERE v.website_id = website.id),
    coalesce((SELECT views FROM share_view v WHERE v.website_id = website.id), 0), share_pages, share_theme, share_lang,
    EXISTS (SELECT 1 FROM gsc_site g WHERE g.website_id = website.id),
    bot_filter, custom_bot_filter, (SELECT value FROM setting WHERE key = 'default_bot_filter'),
    EXISTS (SELECT 1 FROM bing_site b WHERE b.website_id = website.id),
    share_session_privacy";

fn row_json(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let allowed: Option<String> = r.get(8)?;
    let stored_bf = r.get::<_, Option<String>>(18)?.as_deref().and_then(BotFilter::parse);
    let custom_bf = r.get::<_, i64>(19)? != 0;
    let default_bf = r.get::<_, Option<String>>(20)?.as_deref().and_then(BotFilter::parse).unwrap_or_default();
    let effective_bf = if custom_bf { stored_bf.unwrap_or(default_bf) } else { default_bf };
    Ok(json!({
        "id": r.get::<_, String>(0)?,
        "name": r.get::<_, String>(1)?,
        "domain": r.get::<_, Option<String>>(2)?,
        "shareId": r.get::<_, Option<String>>(3)?,
        "resetAt": r.get::<_, Option<i64>>(4)?.map(iso),
        "userId": r.get::<_, Option<String>>(5)?,
        "createdAt": iso(r.get(6)?),
        "updatedAt": r.get::<_, Option<i64>>(7)?.map(iso),
        "allowedDomains": parse_allowed_domains(allowed.as_deref()),
        "pending": r.get::<_, i64>(9)? != 0,
        "uptimeOn": r.get::<_, i64>(10)? != 0,
        "speedOn": r.get::<_, i64>(11)? != 0,
        "shareViewedAt": r.get::<_, Option<i64>>(12)?.map(iso),
        "shareViews": r.get::<_, i64>(13)?,
        "sharePages": r.get::<_, Option<String>>(14)?.map(|s| crate::state::parse_share_pages(&s)),
        "shareTheme": r.get::<_, Option<String>>(15)?,
        "shareLang": r.get::<_, Option<String>>(16)?,
        "searchOn": r.get::<_, i64>(17)? != 0,
        "bingOn": r.get::<_, i64>(21)? != 0,
        "shareSessionPrivacy": r.get::<_, i64>(22)? != 0,
        "botFilter": effective_bf.as_str(),
        "customBotFilter": custom_bf,
        "defaultBotFilter": default_bf.as_str(),
    }))
}

pub async fn list(State(state): State<AppState>, user: AuthUser, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let page: i64 = q.get("page").and_then(|v| v.parse().ok()).filter(|v| *v > 0).unwrap_or(1);
    let page_size: i64 = q.get("pageSize").and_then(|v| v.parse().ok()).filter(|v| *v > 0).unwrap_or(100).min(1000);
    let search = q.get("search").map(|s| format!("%{}%", s.trim())).unwrap_or_else(|| "%".into());
    let admin = user.is_admin();
    let uid = user.id.clone();
    let shared = user.share.clone().unwrap_or_default();
    let out = state
        .db
        .run(move |conn| {
            let cond = "deleted_at IS NULL AND pending = 0 AND (?1 OR user_id = ?2 OR website_id = ?6 OR id IN (SELECT website_id FROM website_user WHERE user_id = ?2)) AND (name LIKE ?3 OR coalesce(domain, '') LIKE ?3)";
            let count: i64 =
                conn.query_row(&format!("SELECT count(*) FROM website WHERE {cond}"), params![admin, uid, search, 0, 0, shared], |r| r.get(0))?;
            let mut stmt = conn.prepare(&format!(
                "SELECT {COLUMNS} FROM website WHERE {cond} ORDER BY name COLLATE NOCASE LIMIT ?4 OFFSET ?5"
            ))?;
            let data = stmt
                .query_map(params![admin, uid, search, page_size, (page - 1) * page_size, shared], row_json)?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(json!({ "data": data, "count": count, "page": page, "pageSize": page_size }))
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct WebsiteBody {
    name: Option<String>,
    domain: Option<String>,
    /// Optional explicit id, e.g. to keep the id of an existing Umami website.
    id: Option<String>,
    #[serde(rename = "allowedDomains")]
    allowed_domains: Option<Value>,
    #[serde(rename = "shareId")]
    share_id: Option<Value>,
    /// Pages a share link shows besides the overview; null = all.
    #[serde(rename = "sharePages", default, deserialize_with = "some_value")]
    share_pages: Option<Value>,
    /// Default theme of the public dashboard: "light", "dark" or null.
    #[serde(rename = "shareTheme", default, deserialize_with = "some_value")]
    share_theme: Option<Value>,
    /// Default language of the public dashboard: "en", "de" or null (visitor's browser).
    #[serde(rename = "shareLang", default, deserialize_with = "some_value")]
    share_lang: Option<Value>,
    /// Coarsen timestamps and hide fingerprinting details on shared session views.
    #[serde(rename = "shareSessionPrivacy")]
    share_session_privacy: Option<bool>,
    /// Default bot filter mode for dashboards of this website: "strict", "balanced" or "off".
    #[serde(rename = "botFilter")]
    bot_filter: Option<String>,
    #[serde(rename = "customBotFilter")]
    custom_bot_filter: Option<bool>,
}

fn allowed_to_string(v: &Option<Value>) -> Option<Option<String>> {
    match v {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => Some(Some(parse_allowed_domains(Some(s)).join("\n")).filter(|s| !s.is_empty())),
        Some(Value::Array(a)) => {
            let joined = a.iter().filter_map(|v| v.as_str()).collect::<Vec<_>>().join("\n");
            Some(Some(parse_allowed_domains(Some(&joined)).join("\n")).filter(|s| !s.is_empty()))
        }
        _ => None,
    }
}

fn clean_domain(d: &str) -> String {
    let d = d.trim().to_ascii_lowercase();
    let d = d.trim_start_matches("https://").trim_start_matches("http://");
    d.split('/').next().unwrap_or("").to_string()
}

pub async fn create(State(state): State<AppState>, user: AuthUser, Json(body): Json<WebsiteBody>) -> ApiResult<Json<Value>> {
    if user.share.is_some() || !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let name = body.name.clone().map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).ok_or_else(|| AppError::bad_request("Name is required"))?;
    let id = match body.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => uuid::Uuid::parse_str(id).map_err(|_| AppError::bad_request("Invalid website id"))?.to_string(),
        None => uuid::Uuid::new_v4().to_string(),
    };
    let domain = body.domain.as_deref().map(clean_domain).filter(|d| !d.is_empty());
    let allowed = allowed_to_string(&body.allowed_domains).flatten();
    let custom_bf = body.custom_bot_filter.unwrap_or(false);
    let parsed_bf = match body.bot_filter.as_deref() {
        Some(raw) => Some(BotFilter::parse(raw).ok_or_else(|| AppError::bad_request("Invalid bot filter mode"))?),
        None => None,
    };
    let uid = user.id.clone();
    let wid = id.clone();
    let out = state
        .db
        .run(move |conn| {
            let default_bf = crate::api::settings::load_default_bot_filter(conn)?;
            let bot_filter = if custom_bf { parsed_bf.unwrap_or(default_bf) } else { default_bf };
            let existing: Option<(i64, bool, bool)> = conn
                .query_row(
                    "SELECT id, pending != 0, deleted_at IS NOT NULL FROM website WHERE website_id = ?1",
                    [&wid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            match existing {
                // Discovered or previously dismissed id: take it over (keeps any data collected so far).
                Some((id, pending, deleted)) if pending || deleted => {
                    conn.execute(
                        "UPDATE website SET name = ?2, domain = ?3, allowed_domains = ?4, user_id = ?5, pending = 0,
                           deleted_at = NULL, bot_filter = ?6, custom_bot_filter = ?7, updated_at = ?8 WHERE id = ?1",
                        params![id, name, domain, allowed, uid, bot_filter.as_str(), i64::from(custom_bf), now_ms()],
                    )?;
                }
                Some(_) => return Err(AppError::bad_request("A website with this id already exists")),
                None => {
                    conn.execute(
                        "INSERT INTO website (website_id, name, domain, allowed_domains, user_id, bot_filter, custom_bot_filter, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                        params![wid, name, domain, allowed, uid, bot_filter.as_str(), i64::from(custom_bf), now_ms()],
                    )?;
                }
            }
            Ok(conn.query_row(&format!("SELECT {COLUMNS} FROM website WHERE website_id = ?1"), [&wid], row_json)?)
        })
        .await?;
    state.reload_websites().await?;
    Ok(Json(out))
}

pub async fn get(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = website_for(&state, &user, &id)?;
    let out = state
        .db
        .run(move |conn| Ok(conn.query_row(&format!("SELECT {COLUMNS} FROM website WHERE id = ?1"), [w.id], row_json)?))
        .await?;
    let mut out = out;
    if user.share.is_some()
        && let Some(o) = out.as_object_mut()
    {
        // Visitors of a share link do not need to know about the link itself.
        for k in ["shareId", "shareViewedAt", "shareViews", "userId", "allowedDomains"] {
            o.remove(k);
        }
    }
    Ok(Json(out))
}

pub async fn update(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<WebsiteBody>,
) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let name = body.name.clone().map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    let domain = body.domain.as_deref().map(clean_domain);
    let allowed = allowed_to_string(&body.allowed_domains);
    let share = match &body.share_id {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::Bool(true)) => Some(Some(crate::crypto::random_token(8))),
        Some(Value::Bool(false)) => Some(None),
        Some(Value::String(s)) if s.trim().is_empty() => Some(None),
        Some(Value::String(s)) => {
            // A custom link name: becomes part of the public URL (/dashboard/<name>).
            let s = s.trim();
            if !(3..=64).contains(&s.len()) || !s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                return Err(AppError::bad_request("Use 3–64 letters, digits, - or _ for the link"));
            }
            if s.eq_ignore_ascii_case("demo") {
                return Err(AppError::bad_request("This link name is reserved for the demo dashboard"));
            }
            let taken = state.websites.read().unwrap().values().any(|o| o.id != w.id && o.share_id.as_deref() == Some(s));
            if taken {
                return Err(AppError::bad_request("This link is already used by another website"));
            }
            Some(Some(s.to_string()))
        }
        _ => None,
    };
    // Some(None) = all pages, Some(Some(list)) = only these.
    let pages: Option<Option<String>> = match &body.share_pages {
        None => None,
        Some(Value::Array(a)) => Some(Some(
            crate::state::SHARE_PAGES
                .iter()
                .filter(|p| a.iter().any(|v| v.as_str() == Some(p)))
                .copied()
                .collect::<Vec<_>>()
                .join(","),
        )),
        Some(_) => Some(None),
    };
    // Some(None) = default, Some(Some(v)) = one of the allowed values.
    let pick = |v: &Option<Value>, allowed: &[&str]| -> Option<Option<String>> {
        v.as_ref().map(|v| v.as_str().filter(|s| allowed.contains(s)).map(String::from))
    };
    let theme = pick(&body.share_theme, &["light", "dark"]);
    let lang = pick(&body.share_lang, &["en", "de"]);
    let custom_bf = body.custom_bot_filter;
    let session_privacy = body.share_session_privacy;
    let bot_filter = match body.bot_filter.as_deref() {
        Some(raw) => Some(BotFilter::parse(raw).ok_or_else(|| AppError::bad_request("Invalid bot filter mode"))?),
        None => None,
    };
    let out = state
        .db
        .run(move |conn| {
            if let Some(cbf) = custom_bf {
                conn.execute("UPDATE website SET custom_bot_filter = ?2 WHERE id = ?1", params![w.id, i64::from(cbf)])?;
            }
            if let Some(bf) = bot_filter {
                conn.execute("UPDATE website SET bot_filter = ?2 WHERE id = ?1", params![w.id, bf.as_str()])?;
            }
            if let Some(v) = theme {
                conn.execute("UPDATE website SET share_theme = ?2 WHERE id = ?1", params![w.id, v])?;
            }
            if let Some(v) = lang {
                conn.execute("UPDATE website SET share_lang = ?2 WHERE id = ?1", params![w.id, v])?;
            }
            if let Some(p) = pages {
                conn.execute("UPDATE website SET share_pages = ?2 WHERE id = ?1", params![w.id, p])?;
            }
            if let Some(sp) = session_privacy {
                conn.execute("UPDATE website SET share_session_privacy = ?2 WHERE id = ?1", params![w.id, i64::from(sp)])?;
            }
            if let Some(n) = name {
                conn.execute("UPDATE website SET name = ?2 WHERE id = ?1", params![w.id, n])?;
            }
            if let Some(d) = domain {
                conn.execute("UPDATE website SET domain = ?2 WHERE id = ?1", params![w.id, Some(d).filter(|d| !d.is_empty())])?;
            }
            if let Some(a) = allowed {
                conn.execute("UPDATE website SET allowed_domains = ?2 WHERE id = ?1", params![w.id, a])?;
            }
            if let Some(s) = share
                && s != w.share_id
            {
                if let Some(old) = &w.share_id {
                    conn.execute(
                        "DELETE FROM share_link_history WHERE website_id = ?1 AND share_id = ?2",
                        params![w.id, old],
                    )?;
                    conn.execute(
                        "INSERT INTO share_link_history (website_id, share_id, replaced_at) VALUES (?1, ?2, ?3)",
                        params![w.id, old, now_ms()],
                    )?;
                }
                // Deleted websites keep their share id; free it for reuse.
                if let Some(id) = &s {
                    conn.execute("UPDATE website SET share_id = NULL WHERE share_id = ?1 AND deleted_at IS NOT NULL", [id])?;
                    conn.execute(
                        "DELETE FROM share_link_history WHERE website_id = ?1 AND share_id = ?2",
                        params![w.id, id],
                    )?;
                }
                conn.execute("UPDATE website SET share_id = ?2 WHERE id = ?1", params![w.id, s])?;
                // A new (or no) link starts a new audience.
                conn.execute("DELETE FROM share_view WHERE website_id = ?1", [w.id])?;
            }
            conn.execute("UPDATE website SET updated_at = ?2 WHERE id = ?1", params![w.id, now_ms()])?;
            Ok(conn.query_row(&format!("SELECT {COLUMNS} FROM website WHERE id = ?1"), [w.id], row_json)?)
        })
        .await?;
    state.reload_websites().await?;
    Ok(Json(out))
}

pub async fn delete(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let wid = w.id;
    state
        .db
        .run(move |conn| {
            conn.execute("UPDATE website SET deleted_at = ?2 WHERE id = ?1", params![wid, now_ms()])?;
            Ok(())
        })
        .await?;
    state.reload_websites().await?;
    // Data removal happens in the writer thread, in chunks.
    let _ = state.writer.send(WriteOp::Purge { website: wid, delete_website: true }).await;
    Ok(Json(json!({ "ok": true })))
}

pub async fn reset(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let wid = w.id;
    state
        .db
        .run(move |conn| {
            conn.execute("UPDATE website SET reset_at = ?2 WHERE id = ?1", params![wid, now_ms()])?;
            Ok(())
        })
        .await?;
    state.reload_websites().await?;
    let _ = state.writer.send(WriteOp::Purge { website: wid, delete_website: false }).await;
    Ok(Json(json!({ "ok": true })))
}

/// Websites registered by discovery mode that still wait for approval.
pub async fn discovered(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let out = state
        .db
        .run(|conn| {
            let mut stmt = conn.prepare(
                "SELECT w.website_id, w.domain, w.created_at,
                        (SELECT count(*) FROM website_event e WHERE e.website_id = w.id),
                        (SELECT max(created_at) FROM website_event e WHERE e.website_id = w.id),
                        (SELECT count(*) FROM session s WHERE s.website_id = w.id)
                 FROM website w WHERE w.pending = 1 AND w.deleted_at IS NULL ORDER BY w.created_at DESC",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "hostname": r.get::<_, Option<String>>(1)?,
                        "firstSeen": iso(r.get(2)?),
                        "events": r.get::<_, i64>(3)?,
                        "lastSeen": r.get::<_, Option<i64>>(4)?.map(iso),
                        "visitors": r.get::<_, i64>(5)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(rows))
        })
        .await?;
    Ok(Json(out))
}

/// Approves a discovered website so it shows up like any other website.
pub async fn approve(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<WebsiteBody>,
) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let name = body.name.clone().map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    let domain = body.domain.as_deref().map(clean_domain);
    let uid = user.id.clone();
    let out = state
        .db
        .run(move |conn| {
            conn.execute(
                "UPDATE website SET pending = 0, user_id = coalesce(user_id, ?2), name = coalesce(?3, name),
                   domain = coalesce(?4, domain), updated_at = ?5 WHERE id = ?1",
                params![w.id, uid, name, domain.filter(|d| !d.is_empty()), now_ms()],
            )?;
            Ok(conn.query_row(&format!("SELECT {COLUMNS} FROM website WHERE id = ?1"), [w.id], row_json)?)
        })
        .await?;
    state.reload_websites().await?;
    Ok(Json(out))
}

/// Dismisses a discovered website: its data is deleted and the id is blocked from being
/// rediscovered (it can still be added manually later).
pub async fn dismiss(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let wid = w.id;
    state
        .db
        .run(move |conn| {
            conn.execute("UPDATE website SET deleted_at = ?2, pending = 0 WHERE id = ?1", params![wid, now_ms()])?;
            Ok(())
        })
        .await?;
    state.reload_websites().await?;
    let _ = state.writer.send(WriteOp::Purge { website: wid, delete_website: false }).await;
    Ok(Json(json!({ "ok": true })))
}

/// Lets an optional field tell "missing" (None) apart from an explicit null (Some(Null)).
fn some_value<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    use serde::Deserialize;
    Value::deserialize(d).map(Some)
}

/// Users with read-only access to a website. The same `website_user` rows are edited
/// from the user's side (Settings → Users), so both views always agree.
pub async fn site_users(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let wid = w.id;
    let out = state
        .db
        .run(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT u.user_id, u.username, u.email, u.role,
                        EXISTS (SELECT 1 FROM website_user wu WHERE wu.user_id = u.user_id AND wu.website_id = ?1)
                 FROM user u ORDER BY u.role = 'admin' DESC, u.username COLLATE NOCASE",
            )?;
            let rows = stmt
                .query_map([wid], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?, "username": r.get::<_, String>(1)?,
                        "email": r.get::<_, Option<String>>(2)?, "role": r.get::<_, String>(3)?,
                        "access": r.get::<_, bool>(4)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(rows))
        })
        .await?;
    Ok(Json(out))
}

#[derive(serde::Deserialize)]
pub struct SiteUsersBody {
    #[serde(rename = "userIds")]
    user_ids: Vec<String>,
}

pub async fn set_site_users(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<SiteUsersBody>,
) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let wid = w.id;
    state
        .db
        .run(move |conn| {
            let tx = conn.transaction()?;
            tx.execute("DELETE FROM website_user WHERE website_id = ?1", [wid])?;
            for u in &body.user_ids {
                tx.execute(
                    "INSERT OR IGNORE INTO website_user (website_id, user_id) SELECT ?1, user_id FROM user WHERE user_id = ?2 AND role != 'admin'",
                    params![wid, u],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
        .await?;
    state.reload_websites().await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn share_history(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let wid = w.id;
    let out = state
        .db
        .run(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT id, share_id, replaced_at FROM share_link_history WHERE website_id = ?1 ORDER BY replaced_at DESC LIMIT 20",
            )?;
            let rows = stmt
                .query_map([wid], |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "shareId": r.get::<_, String>(1)?,
                        "replacedAt": iso(r.get(2)?),
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(rows))
        })
        .await?;
    Ok(Json(out))
}
