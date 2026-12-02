use axum::Json;
use axum::extract::State;
use serde::Deserialize;
use serde_json::{Value, json};

use super::auth::AuthUser;
use crate::db;
use crate::error::{ApiResult, AppError};
use crate::state::AppState;

pub const DISCOVER_KEY: &str = "discover_websites";
pub const BRAND_NAME_KEY: &str = "brand_name";
pub const BRAND_LOGO_KEY: &str = "brand_logo";
const MAX_LOGO_BYTES: usize = 400_000;

/// Public branding (white label): shown in the sidebar, on the login page and on share links.
pub async fn branding(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    let (name, logo) = state
        .db
        .run(|conn| Ok((db::get_kv(conn, "setting", BRAND_NAME_KEY)?, db::get_kv(conn, "setting", BRAND_LOGO_KEY)?)))
        .await?;
    Ok(Json(json!({ "name": name.filter(|n| !n.is_empty()), "logo": logo.filter(|l| !l.is_empty()) })))
}

pub async fn get(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    Ok(Json(json!({ "discoverWebsites": state.discover_enabled() })))
}

#[derive(Deserialize)]
pub struct SettingsBody {
    #[serde(rename = "discoverWebsites")]
    discover_websites: Option<bool>,
    #[serde(rename = "brandName")]
    brand_name: Option<String>,
    /// `data:image/...;base64,...`, or "" to remove.
    #[serde(rename = "brandLogo")]
    brand_logo: Option<String>,
}

pub async fn update(State(state): State<AppState>, user: AuthUser, Json(body): Json<SettingsBody>) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    if let Some(on) = body.discover_websites {
        state
            .db
            .run(move |conn| Ok(db::set_kv(conn, "setting", DISCOVER_KEY, if on { "1" } else { "0" })?))
            .await?;
        state.set_discover(on);
        tracing::info!("website discovery mode {}", if on { "enabled" } else { "disabled" });
    }
    if let Some(name) = body.brand_name {
        let name: String = name.trim().chars().take(60).collect();
        state.db.run(move |conn| Ok(db::set_kv(conn, "setting", BRAND_NAME_KEY, &name)?)).await?;
    }
    if let Some(logo) = body.brand_logo {
        let ok_type = ["data:image/png;", "data:image/jpeg;", "data:image/webp;", "data:image/svg+xml;", "data:image/gif;"]
            .iter()
            .any(|p| logo.starts_with(p));
        if !logo.is_empty() && (!ok_type || logo.len() > MAX_LOGO_BYTES) {
            return Err(AppError::bad_request("Logo must be a PNG, JPEG, WebP, GIF or SVG image under 300 KB"));
        }
        state.db.run(move |conn| Ok(db::set_kv(conn, "setting", BRAND_LOGO_KEY, &logo)?)).await?;
    }
    Ok(Json(json!({ "discoverWebsites": state.discover_enabled() })))
}

pub async fn import_status(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let status = state.import_status.lock().unwrap().clone();
    Ok(Json(serde_json::to_value(status).unwrap_or(Value::Null)))
}
