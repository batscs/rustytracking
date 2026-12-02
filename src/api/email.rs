//! Admin settings for outgoing e-mail (SMTP), independent of what uses it.

use axum::Json;
use axum::extract::State;
use serde::Deserialize;
use serde_json::{Value, json};

use super::auth::AuthUser;
use crate::db;
use crate::error::{ApiResult, AppError};
use crate::mail;
use crate::state::AppState;

pub async fn get_settings(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let c = state.db.run(|conn| Ok(mail::load(conn)?)).await?;
    Ok(Json(json!({
        "host": c.host,
        "port": c.port,
        "user": c.user,
        "passSet": !c.pass.is_empty(),
        "from": c.from,
        "security": c.security,
        "configured": c.is_configured(),
    })))
}

#[derive(Deserialize)]
pub struct EmailBody {
    host: Option<String>,
    port: Option<Value>,
    user: Option<String>,
    pass: Option<String>,
    from: Option<String>,
    security: Option<String>,
}

pub async fn set_settings(State(state): State<AppState>, user: AuthUser, Json(b): Json<EmailBody>) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let port = b.port.map(|p| match p {
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.trim().to_string(),
        _ => String::new(),
    });
    let security = b.security.map(|s| if matches!(s.as_str(), "tls" | "starttls" | "none") { s } else { "starttls".into() });
    let pairs: Vec<(&'static str, Option<String>)> = vec![
        (mail::KEY_SMTP_HOST, b.host),
        (mail::KEY_SMTP_PORT, port),
        (mail::KEY_SMTP_USER, b.user),
        (mail::KEY_SMTP_PASS, b.pass),
        (mail::KEY_SMTP_FROM, b.from),
        (mail::KEY_SMTP_SECURITY, security),
    ];
    state
        .db
        .run(move |conn| {
            for (k, v) in pairs {
                if let Some(v) = v {
                    db::set_kv(conn, "setting", k, v.trim())?;
                }
            }
            Ok(())
        })
        .await?;
    get_settings(State(state), user).await
}

#[derive(Deserialize)]
pub struct TestBody {
    to: String,
}

pub async fn test(State(state): State<AppState>, user: AuthUser, Json(b): Json<TestBody>) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let to = mail::parse_list(&b.to);
    if to.is_empty() {
        return Err(AppError::bad_request("Enter a recipient"));
    }
    let cfg = state.db.run(|conn| Ok(mail::load(conn)?)).await?;
    let result = tokio::task::spawn_blocking(move || {
        mail::send(&cfg, &to, "Test e-mail", "This is a test e-mail from your analytics dashboard. SMTP works.")
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()));
    Ok(Json(match result {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e }),
    }))
}
