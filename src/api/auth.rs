//! Authentication: bcrypt passwords (compatible with Umami's user table) and
//! HMAC-signed bearer tokens bound to the password hash.

use axum::Json;
use axum::extract::{FromRequestParts, Path, State};
use axum::http::request::Parts;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::crypto;
use crate::db::now_ms;
use crate::error::{ApiResult, AppError};
use crate::state::AppState;

const TOKEN_TTL_MS: i64 = 30 * 24 * 3600 * 1000;

static DUMMY_HASH: std::sync::LazyLock<String> =
    std::sync::LazyLock::new(|| bcrypt::hash("not-a-real-password", 10).unwrap_or_default());

#[derive(Serialize, Deserialize)]
struct AuthClaims {
    uid: String,
    pwd: String,
    exp: i64,
    t: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct AuthUser {
    pub id: String,
    pub username: String,
    pub role: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    /// Set for visitors of a public share link: the only website (uuid) they may read.
    #[serde(skip)]
    pub share: Option<String>,
}

impl AuthUser {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "username": self.username,
            "role": self.role,
            "createdAt": self.created_at,
            "isAdmin": self.is_admin(),
        })
    }
}

pub fn iso(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|d| d.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
        .unwrap_or_default()
}

fn pwd_fingerprint(hash: &str) -> String {
    crypto::hash(&[hash])[..16].to_string()
}

pub fn hash_password(password: &str) -> Result<String, AppError> {
    bcrypt::hash(password, 10).map_err(|e| AppError::internal(format!("hash failed: {e}")))
}

/// Looks a user up by id and returns (user, password hash).
pub fn load_user(conn: &rusqlite::Connection, user_id: &str) -> rusqlite::Result<Option<(AuthUser, String)>> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT user_id, username, role, created_at, password FROM user WHERE user_id = ?1",
        [user_id],
        |r| {
            Ok((
                AuthUser { id: r.get(0)?, username: r.get(1)?, role: r.get(2)?, created_at: iso(r.get(3)?), share: None },
                r.get::<_, String>(4)?,
            ))
        },
    )
    .optional()
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        // Public share links: read-only (GET) access to one website.
        if let Some(share) = parts.headers.get("x-umami-share-token").and_then(|v| v.to_str().ok()) {
            // Only read-only website reports; never users, settings or monitor config.
            let path = parts.uri.path();
            let allowed = (path.starts_with("/api/websites/") || path.starts_with("/api/realtime/")) && !path.ends_with("/monitor");
            if parts.method != axum::http::Method::GET || !allowed {
                return Err(AppError::unauthorized());
            }
            let claims: AuthClaims = state.secrets.verify(share.trim()).ok_or_else(AppError::unauthorized)?;
            let w = state.website(&claims.uid).ok_or_else(AppError::unauthorized)?;
            if claims.t != "s" || claims.exp < now_ms() || w.share_id.as_deref() != Some(claims.pwd.as_str()) {
                return Err(AppError::unauthorized());
            }
            // Pages the owner switched off for this link stay closed, also via the API.
            if !share_path_allowed(&w, path) {
                return Err(AppError::unauthorized());
            }
            return Ok(AuthUser {
                id: format!("share:{}", w.uuid),
                username: "share".into(),
                role: "viewer".into(),
                created_at: String::new(),
                share: Some(w.uuid),
            });
        }
        let token = parts
            .headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
            .map(str::trim)
            .ok_or_else(AppError::unauthorized)?;
        let claims: AuthClaims = state.secrets.verify(token).ok_or_else(AppError::unauthorized)?;
        if claims.t != "a" || claims.exp < now_ms() {
            return Err(AppError::unauthorized());
        }
        let uid = claims.uid.clone();
        let found = state.db.run(move |conn| Ok(load_user(conn, &uid)?)).await?;
        match found {
            Some((user, hash)) if pwd_fingerprint(&hash) == claims.pwd => Ok(user),
            _ => Err(AppError::unauthorized()),
        }
    }
}

/// Whether a share token for `w` may read `path` based on its enabled share pages.
fn share_path_allowed(w: &crate::state::WebsiteInfo, path: &str) -> bool {
    if path.starts_with("/api/realtime/") {
        return w.shares_page("realtime");
    }
    let Some(rest) = path.strip_prefix("/api/websites/") else {
        return true;
    };
    let sub = rest.split_once('/').map(|x| x.1).unwrap_or("");
    // The weekly heatmap is an aggregate shown on the overview even when per-visitor sessions are off.
    if sub == "sessions/weekly" {
        return true;
    }
    match sub.split('/').next().unwrap_or("") {
        "events" => w.shares_page("events"),
        // Event properties can be expanded from both the events page and a session's activity list.
        "event-data" => w.shares_page("events") || w.shares_page("sessions"),
        "conversions" | "goals" => w.shares_page("conversions"),
        "journeys" => w.shares_page("journeys"),
        "sessions" => w.shares_page("sessions"),
        "uptime" => w.shares_page("uptime"),
        "pagespeed" => w.shares_page("performance"),
        "search" => w.shares_page("search"),
        "bing" => w.shares_page("bing"),
        "seo" => w.shares_page("seo"),
        "report" | "reports" => w.shares_page("reports"),
        _ => true,
    }
}

#[derive(Deserialize)]
pub struct LoginBody {
    username: String,
    password: String,
}

const INVITE_TTL_MS: i64 = 7 * 24 * 3600 * 1000;

/// A link to set a password (invitation or reset). It is tied to the current password
/// hash, so it stops working as soon as a password has been set with it.
pub fn invite_token(state: &AppState, user_id: &str, hash: &str) -> String {
    state.secrets.sign(&AuthClaims {
        uid: user_id.to_string(),
        pwd: pwd_fingerprint(hash),
        exp: now_ms() + INVITE_TTL_MS,
        t: "i".into(),
    })
}

async fn invited_user(state: &AppState, token: &str) -> Result<(AuthUser, String), AppError> {
    let invalid = || AppError::bad_request("This link is invalid or has expired.").with_code("invite-invalid");
    let claims: AuthClaims = state.secrets.verify(token.trim()).ok_or_else(invalid)?;
    if claims.t != "i" || claims.exp < now_ms() {
        return Err(invalid());
    }
    let uid = claims.uid.clone();
    match state.db.run(move |conn| Ok(load_user(conn, &uid)?)).await? {
        Some((user, hash)) if pwd_fingerprint(&hash) == claims.pwd => Ok((user, hash)),
        _ => Err(invalid()),
    }
}

/// Who an invitation link is for (shown on the "set your password" page).
pub async fn invite_info(State(state): State<AppState>, Path(token): Path<String>) -> ApiResult<Json<Value>> {
    let (user, _) = invited_user(&state, &token).await?;
    Ok(Json(json!({ "username": user.username })))
}

#[derive(Deserialize)]
pub struct SetPasswordBody {
    password: String,
}

/// Sets the password from an invitation link and logs the user in.
pub async fn accept_invite(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Json(body): Json<SetPasswordBody>,
) -> ApiResult<Json<Value>> {
    let (user, _) = invited_user(&state, &token).await?;
    if body.password.len() < 8 {
        return Err(AppError::bad_request("Password must be at least 8 characters"));
    }
    let hash = hash_password(&body.password)?;
    let (id, h) = (user.id.clone(), hash.clone());
    state
        .db
        .run(move |conn| {
            conn.execute("UPDATE user SET password = ?2, updated_at = ?3 WHERE user_id = ?1", rusqlite::params![id, h, now_ms()])?;
            Ok(())
        })
        .await?;
    let token = issue_token(&state, &user, &hash);
    Ok(Json(json!({ "token": token, "user": user.to_json() })))
}

fn issue_token(state: &AppState, user: &AuthUser, hash: &str) -> String {
    state.secrets.sign(&AuthClaims {
        uid: user.id.clone(),
        pwd: pwd_fingerprint(hash),
        exp: now_ms() + TOKEN_TTL_MS,
        t: "a".into(),
    })
}

pub async fn login(
    State(state): State<AppState>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: axum::http::HeaderMap,
    Json(body): Json<LoginBody>,
) -> ApiResult<Json<Value>> {
    let username = body.username.trim().to_string();
    let ip = crate::ingest::collect::trusted_client_ip(&state, &headers, Some(peer))
        .map(|ip| ip.to_string())
        .unwrap_or_default();
    if let Some(secs) = state.login_guard.blocked(&ip, &username) {
        tracing::warn!("login blocked for {secs}s (ip {ip}, user {username:?})");
        return Err(AppError::too_many_attempts(secs));
    }
    let _verify_permit = state.login_guard.acquire_verify().await.map_err(AppError::too_many_attempts)?;
    let attempted = username.clone();
    let found = state
        .db
        .run(move |conn| {
            use rusqlite::OptionalExtension;
            let id: Option<String> = conn
                .query_row("SELECT user_id FROM user WHERE username = ?1", [&username], |r| r.get(0))
                .optional()?;
            match id {
                Some(id) => Ok(load_user(conn, &id)?),
                None => Ok(None),
            }
        })
        .await?;

    let password = body.password;
    let (user, hash) = match found {
        Some((user, hash)) => {
            let h = hash.clone();
            let ok = tokio::task::spawn_blocking(move || bcrypt::verify(password, &h).unwrap_or(false))
                .await
                .unwrap_or(false);
            if !ok {
                state.login_guard.failed(&ip, &attempted);
                return Err(AppError::unauthorized().with_code("incorrect-username-password"));
            }
            (user, hash)
        }
        None => {
            // Spend comparable time to avoid leaking which usernames exist.
            let _ = tokio::task::spawn_blocking(move || bcrypt::verify(password, &DUMMY_HASH)).await;
            state.login_guard.failed(&ip, &attempted);
            return Err(AppError::unauthorized().with_code("incorrect-username-password"));
        }
    };

    state.login_guard.succeeded(&ip, &attempted);
    let token = issue_token(&state, &user, &hash);
    Ok(Json(json!({ "token": token, "user": user.to_json() })))
}

pub const KEY_DEMO_SHARE: &str = "demo_share_config";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DemoShareConfig {
    pub enabled: bool,
    #[serde(rename = "sharePages")]
    pub share_pages: Option<Vec<String>>,
    #[serde(rename = "shareSessionPrivacy")]
    pub share_session_privacy: bool,
    #[serde(rename = "shareTheme")]
    pub share_theme: Option<String>,
    #[serde(rename = "shareLang")]
    pub share_lang: Option<String>,
}

impl Default for DemoShareConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            share_pages: Some(crate::state::SHARE_PAGES.iter().map(|s| (*s).to_string()).collect()),
            share_session_privacy: false,
            share_theme: Some("dark".into()),
            share_lang: None,
        }
    }
}

fn load_demo_config(conn: &rusqlite::Connection) -> rusqlite::Result<DemoShareConfig> {
    let raw = crate::db::get_kv(conn, "setting", KEY_DEMO_SHARE)?;
    Ok(raw.and_then(|s| serde_json::from_str::<DemoShareConfig>(&s).ok()).unwrap_or_default())
}

/// Resolves a public share id to its website and a short-lived read-only token
/// (same shape as Umami's `GET /api/share/:shareId`). Opening a link counts as a view,
/// unless the request comes from a logged-in user (e.g. an admin checking the link).
/// Reloads within 30 minutes update the time but do not count as another view.
pub async fn share(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    axum::extract::Path(share_id): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    if share_id.eq_ignore_ascii_case("demo") {
        let cfg = state.db.run(|conn| Ok(load_demo_config(conn)?)).await?;
        if !cfg.enabled {
            return Err(AppError::not_found());
        }
        return Ok(Json(json!({
            "websiteId": "demo",
            "token": "demo",
            "theme": cfg.share_theme,
            "lang": cfg.share_lang,
            "sharePages": cfg.share_pages,
            "shareSessionPrivacy": cfg.share_session_privacy,
        })));
    }
    let w = {
        let sites = state.websites.read().unwrap();
        sites.values().find(|w| !w.pending && w.share_id.as_deref() == Some(share_id.as_str())).cloned()
    }
    .ok_or_else(AppError::not_found)?;
    let logged_in = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
        .and_then(|t| state.secrets.verify::<AuthClaims>(t.trim()))
        .is_some_and(|c| c.t == "a" && c.exp >= now_ms());
    if !logged_in {
        let wid = w.id;
        state
            .db
            .run(move |conn| {
                conn.execute(
                    "INSERT INTO share_view (website_id, last_at, views) VALUES (?1, ?2, 1)
                     ON CONFLICT(website_id) DO UPDATE SET views = views + (excluded.last_at - last_at > 1800000), last_at = excluded.last_at",
                    rusqlite::params![wid, now_ms()],
                )?;
                Ok(())
            })
            .await?;
    }
    let wid = w.id;
    let (theme, lang): (Option<String>, Option<String>) = state
        .db
        .run(move |conn| Ok(conn.query_row("SELECT share_theme, share_lang FROM website WHERE id = ?1", [wid], |r| Ok((r.get(0)?, r.get(1)?)))?))
        .await?;
    let token = state.secrets.sign(&AuthClaims { uid: w.uuid.clone(), pwd: share_id, exp: now_ms() + 24 * 3600 * 1000, t: "s".into() });
    Ok(Json(json!({ "websiteId": w.uuid, "token": token, "theme": theme, "lang": lang })))
}

pub async fn logout() -> Json<Value> {
    Json(json!({ "ok": true }))
}

pub async fn verify(user: AuthUser) -> Json<Value> {
    Json(user.to_json())
}

pub async fn me(user: AuthUser) -> Json<Value> {
    Json(user.to_json())
}

fn some_val<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

#[derive(Deserialize)]
pub struct DemoShareBody {
    enabled: Option<bool>,
    #[serde(rename = "sharePages", default, deserialize_with = "some_val")]
    share_pages: Option<Value>,
    #[serde(rename = "shareSessionPrivacy")]
    share_session_privacy: Option<bool>,
    #[serde(rename = "shareTheme", default, deserialize_with = "some_val")]
    share_theme: Option<Value>,
    #[serde(rename = "shareLang", default, deserialize_with = "some_val")]
    share_lang: Option<Value>,
}

pub async fn get_demo_share(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<DemoShareConfig>> {
    if user.share.is_some() || !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let cfg = state.db.run(|conn| Ok(load_demo_config(conn)?)).await?;
    Ok(Json(cfg))
}

pub async fn set_demo_share(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<DemoShareBody>,
) -> ApiResult<Json<DemoShareConfig>> {
    if user.share.is_some() || !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let out = state
        .db
        .run(move |conn| {
            let mut cfg = load_demo_config(conn)?;
            if let Some(enabled) = body.enabled {
                cfg.enabled = enabled;
            }
            if let Some(v) = &body.share_pages {
                cfg.share_pages = match v {
                    Value::Array(a) => Some(
                        crate::state::SHARE_PAGES
                            .iter()
                            .filter(|p| a.iter().any(|item| item.as_str() == Some(*p)))
                            .map(|p| (*p).to_string())
                            .collect(),
                    ),
                    _ => None,
                };
            }
            if let Some(sp) = body.share_session_privacy {
                cfg.share_session_privacy = sp;
            }
            if let Some(v) = &body.share_theme {
                cfg.share_theme = v.as_str().filter(|s| ["light", "dark"].contains(s)).map(String::from);
            }
            if let Some(v) = &body.share_lang {
                cfg.share_lang = v.as_str().filter(|s| ["en", "de"].contains(s)).map(String::from);
            }
            let json_str = serde_json::to_string(&cfg).unwrap_or_default();
            crate::db::set_kv(conn, "setting", KEY_DEMO_SHARE, &json_str)?;
            Ok(cfg)
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct PasswordBody {
    #[serde(rename = "currentPassword")]
    current_password: String,
    #[serde(rename = "newPassword")]
    new_password: String,
}

pub async fn change_password(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<PasswordBody>,
) -> ApiResult<Json<Value>> {
    if body.new_password.len() < 8 {
        return Err(AppError::bad_request("Password must be at least 8 characters."));
    }
    let uid = user.id.clone();
    let (_, hash) = state
        .db
        .run(move |conn| Ok(load_user(conn, &uid)?))
        .await?
        .ok_or_else(AppError::unauthorized)?;
    let current = body.current_password;
    let ok = tokio::task::spawn_blocking(move || bcrypt::verify(current, &hash).unwrap_or(false))
        .await
        .unwrap_or(false);
    if !ok {
        return Err(AppError::bad_request("Current password is incorrect.").with_code("incorrect-current-password"));
    }
    let new_hash = hash_password(&body.new_password)?;
    let uid = user.id.clone();
    let h = new_hash.clone();
    state
        .db
        .run(move |conn| {
            conn.execute("UPDATE user SET password = ?2, updated_at = ?3 WHERE user_id = ?1", rusqlite::params![uid, h, now_ms()])?;
            Ok(())
        })
        .await?;
    // Old tokens are invalid now; hand out a fresh one.
    let token = issue_token(&state, &user, &new_hash);
    Ok(Json(json!({ "ok": true, "token": token })))
}

/// Creates the initial admin account (admin / DEFAULT_ADMIN_PASSWORD, "umami" like Umami)
/// when the user table is empty.
pub fn ensure_admin(conn: &rusqlite::Connection, password: &str) -> Result<(), AppError> {
    let count: i64 = conn.query_row("SELECT count(*) FROM user", [], |r| r.get(0))?;
    if count == 0 {
        let hash = hash_password(password)?;
        conn.execute(
            "INSERT INTO user (user_id, username, password, role, created_at) VALUES (?1, 'admin', ?2, 'admin', ?3)",
            rusqlite::params![uuid::Uuid::new_v4().to_string(), hash, now_ms()],
        )?;
        tracing::warn!("created default user 'admin' — log in and change the password");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::share_path_allowed;
    use crate::state::{BotFilter, WebsiteInfo, parse_share_pages};

    fn site(share_pages: Option<Vec<String>>) -> WebsiteInfo {
        WebsiteInfo {
            id: 1,
            uuid: "w1".into(),
            user_id: None,
            allowed_domains: vec![],
            reset_at: None,
            share_id: Some("demo".into()),
            share_pages,
            share_session_privacy: false,
            bot_filter: BotFilter::Strict,
            pending: false,
            viewers: vec![],
        }
    }

    #[test]
    fn sessions_are_opt_in_for_share_links() {
        let default_site = site(None);
        assert!(!default_site.shares_page("sessions"));
        assert!(!share_path_allowed(&default_site, "/api/websites/w1/sessions"));
        assert!(!share_path_allowed(&default_site, "/api/websites/w1/sessions/stats"));
        assert!(!share_path_allowed(&default_site, "/api/websites/w1/sessions/s1"));
        assert!(!share_path_allowed(&default_site, "/api/websites/w1/sessions/s1/activity"));
        assert!(!share_path_allowed(&default_site, "/api/websites/w1/sessions/s1/properties"));
        // Aggregate weekly heatmap remains allowed for overview.
        assert!(share_path_allowed(&default_site, "/api/websites/w1/sessions/weekly"));
    }

    #[test]
    fn sessions_can_be_enabled_for_share_links() {
        let with_sessions = site(Some(parse_share_pages("sessions")));
        assert!(with_sessions.shares_page("sessions"));
        assert!(share_path_allowed(&with_sessions, "/api/websites/w1/sessions"));
        assert!(share_path_allowed(&with_sessions, "/api/websites/w1/sessions/stats"));
        assert!(share_path_allowed(&with_sessions, "/api/websites/w1/sessions/s1"));
        assert!(share_path_allowed(&with_sessions, "/api/websites/w1/sessions/s1/activity"));
        assert!(share_path_allowed(&with_sessions, "/api/websites/w1/sessions/s1/properties"));
        // Event data expansion inside session activity works even if events page is off.
        assert!(share_path_allowed(&with_sessions, "/api/websites/w1/event-data/42"));
        assert!(!share_path_allowed(&with_sessions, "/api/websites/w1/events"));
    }
}
