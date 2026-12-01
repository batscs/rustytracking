use axum::Json;
use axum::extract::State;
use serde::Deserialize;
use serde_json::{Value, json};

use super::auth::AuthUser;
use crate::db;
use crate::error::{ApiResult, AppError};
use crate::state::AppState;

pub const DISCOVER_KEY: &str = "discover_websites";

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
    Ok(Json(json!({ "discoverWebsites": state.discover_enabled() })))
}

pub async fn import_status(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let status = state.import_status.lock().unwrap().clone();
    Ok(Json(serde_json::to_value(status).unwrap_or(Value::Null)))
}
