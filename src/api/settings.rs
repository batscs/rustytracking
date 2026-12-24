use axum::Json;
use axum::extract::State;
use serde::Deserialize;
use serde_json::{Value, json};

use super::auth::AuthUser;
use crate::db;
use crate::error::{ApiResult, AppError};
use crate::state::{AppState, BotFilter};

pub const DISCOVER_KEY: &str = "discover_websites";
pub const DEFAULT_BOT_FILTER_KEY: &str = "default_bot_filter";
pub const BRAND_NAME_KEY: &str = "brand_name";
pub const BRAND_LOGO_KEY: &str = "brand_logo";
/// "1" hides the brand in the header of public dashboards.
pub const BRAND_HIDE_SHARED_KEY: &str = "brand_hide_shared";
/// Square PNG made from the logo in the browser, used as the installed app icon.
pub const BRAND_ICON_KEY: &str = "brand_icon";
/// Contact shown on the last page of client reports; each part is optional.
const CONTACT_KEYS: [(&str, &str); 4] =
    [("email", "contact_email"), ("name", "contact_name"), ("company", "contact_company"), ("website", "contact_website")];
const MAX_ICON_BYTES: usize = 600_000;
const MAX_LOGO_BYTES: usize = 400_000;

pub fn load_default_bot_filter(conn: &rusqlite::Connection) -> rusqlite::Result<BotFilter> {
    Ok(db::get_kv(conn, "setting", DEFAULT_BOT_FILTER_KEY)?
        .as_deref()
        .and_then(BotFilter::parse)
        .unwrap_or_default())
}

/// `{ email, name, company, website }`, empty parts as "".
pub fn load_contact(conn: &rusqlite::Connection) -> rusqlite::Result<Value> {
    let mut out = json!({});
    for (field, key) in CONTACT_KEYS {
        out[field] = json!(db::get_kv(conn, "setting", key)?.unwrap_or_default());
    }
    Ok(out)
}

/// `example.com`, `www.example.com/page` or the same with http(s) in front.
fn is_web_address(s: &str) -> bool {
    let rest = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://")).unwrap_or(s);
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    !s.contains(char::is_whitespace)
        && host.contains('.')
        && !host.starts_with('.')
        && !host.ends_with('.')
        && host.chars().all(|c| c.is_alphanumeric() || matches!(c, '.' | '-'))
}

pub fn brand_hidden_on_shares(conn: &rusqlite::Connection) -> rusqlite::Result<bool> {
    Ok(db::get_kv(conn, "setting", BRAND_HIDE_SHARED_KEY)?.as_deref() == Some("1"))
}

/// Public branding (white label): shown in the sidebar, on the login page and on share links.
pub async fn branding(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    let (name, logo, icon, hide_shared) = state
        .db
        .run(|conn| {
            Ok((
                db::get_kv(conn, "setting", BRAND_NAME_KEY)?,
                db::get_kv(conn, "setting", BRAND_LOGO_KEY)?,
                db::get_kv(conn, "setting", BRAND_ICON_KEY)?,
                db::get_kv(conn, "setting", BRAND_HIDE_SHARED_KEY)?,
            ))
        })
        .await?;
    Ok(Json(json!({
        "name": name.filter(|n| !n.is_empty()),
        "logo": logo.filter(|l| !l.is_empty()),
        "hasIcon": icon.is_some_and(|i| !i.is_empty()),
        "hideOnShared": hide_shared.as_deref() == Some("1"),
    })))
}

pub async fn get(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let (default_bf, contact) = state.db.run(|conn| Ok((load_default_bot_filter(conn)?, load_contact(conn)?))).await?;
    Ok(Json(json!({
        "discoverWebsites": state.discover_enabled(),
        "defaultBotFilter": default_bf.as_str(),
        "contact": contact,
    })))
}

#[derive(Deserialize)]
struct ContactBody {
    email: String,
    name: String,
    company: String,
    #[serde(default)]
    website: String,
}

#[derive(Deserialize)]
pub struct SettingsBody {
    #[serde(rename = "discoverWebsites")]
    discover_websites: Option<bool>,
    #[serde(rename = "defaultBotFilter")]
    default_bot_filter: Option<String>,
    #[serde(rename = "brandName")]
    brand_name: Option<String>,
    /// `data:image/...;base64,...`, or "" to remove.
    #[serde(rename = "brandLogo")]
    brand_logo: Option<String>,
    /// `data:image/png;base64,...` app icon rendered from the logo, or "" to remove.
    #[serde(rename = "brandIcon")]
    brand_icon: Option<String>,
    /// Hide the brand on public dashboards.
    #[serde(rename = "brandHideShared")]
    brand_hide_shared: Option<bool>,
    contact: Option<ContactBody>,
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
    if let Some(raw_bf) = body.default_bot_filter {
        let bf = BotFilter::parse(&raw_bf).ok_or_else(|| AppError::bad_request("Invalid bot filter mode"))?;
        state
            .db
            .run(move |conn| Ok(db::set_kv(conn, "setting", DEFAULT_BOT_FILTER_KEY, bf.as_str())?))
            .await?;
        state.reload_websites().await?;
    }
    if let Some(name) = body.brand_name {
        let name: String = name.trim().chars().take(60).collect();
        state.db.run(move |conn| Ok(db::set_kv(conn, "setting", BRAND_NAME_KEY, &name)?)).await?;
    }
    if let Some(hide) = body.brand_hide_shared {
        state
            .db
            .run(move |conn| Ok(db::set_kv(conn, "setting", BRAND_HIDE_SHARED_KEY, if hide { "1" } else { "0" })?))
            .await?;
    }
    if let Some(c) = body.contact {
        let clean = |s: &str| s.trim().chars().take(120).collect::<String>();
        let email = clean(&c.email);
        let valid = email.split_once('@').is_some_and(|(user, host)| !user.is_empty() && host.contains('.') && !host.contains('@'));
        if !email.is_empty() && (!valid || email.contains(char::is_whitespace)) {
            return Err(AppError::bad_request("Invalid email address"));
        }
        let website = clean(&c.website);
        if !website.is_empty() && !is_web_address(&website) {
            return Err(AppError::bad_request("Invalid website address"));
        }
        let values = [email, clean(&c.name), clean(&c.company), website];
        state
            .db
            .run(move |conn| {
                for ((_, key), value) in CONTACT_KEYS.iter().zip(&values) {
                    db::set_kv(conn, "setting", key, value)?;
                }
                Ok(())
            })
            .await?;
    }
    if let Some(logo) = body.brand_logo {
        let ok_type = ["data:image/png;", "data:image/jpeg;", "data:image/webp;", "data:image/svg+xml;", "data:image/gif;"]
            .iter()
            .any(|p| logo.starts_with(p));
        if !logo.is_empty() && (!ok_type || logo.len() > MAX_LOGO_BYTES) {
            return Err(AppError::bad_request("Logo must be a PNG, JPEG, WebP, GIF or SVG image under 300 KB"));
        }
        // A new or removed logo replaces the app icon. The dashboard sends a fresh one along;
        // without it the icon is cleared and the next admin visit renders it again.
        let icon = if logo.is_empty() { String::new() } else { body.brand_icon.clone().unwrap_or_default() };
        state.db.run(move |conn| Ok(db::set_kv(conn, "setting", BRAND_LOGO_KEY, &logo)?)).await?;
        save_icon(&state, icon).await?;
    } else if let Some(icon) = body.brand_icon {
        save_icon(&state, icon).await?;
    }
    let default_bf = state.db.run(|conn| Ok(load_default_bot_filter(conn)?)).await?;
    Ok(Json(json!({
        "discoverWebsites": state.discover_enabled(),
        "defaultBotFilter": default_bf.as_str(),
    })))
}

async fn save_icon(state: &AppState, icon: String) -> ApiResult<()> {
    if !icon.is_empty() && (!icon.starts_with("data:image/png;base64,") || icon.len() > MAX_ICON_BYTES) {
        return Err(AppError::bad_request("Invalid app icon"));
    }
    state.db.run(move |conn| Ok(db::set_kv(conn, "setting", BRAND_ICON_KEY, &icon)?)).await?;
    Ok(())
}

pub async fn import_status(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let status = state.import_status.lock().unwrap().clone();
    Ok(Json(serde_json::to_value(status).unwrap_or(Value::Null)))
}

#[cfg(test)]
mod tests {
    use super::is_web_address;

    #[test]
    fn web_addresses() {
        for ok in ["example.com", "www.example.com", "https://example.com/", "http://example.com/kontakt?a=1", "müller-example.com"] {
            assert!(is_web_address(ok), "{ok}");
        }
        for bad in ["example", "https://", "me@example.com", "exa mple.com", "javascript:alert(1.0)", "ftp://example.com", ".com"] {
            assert!(!is_web_address(bad), "{bad}");
        }
    }
}
