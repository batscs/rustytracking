//! Installable app (PWA): the web app manifest and the home screen icon.
//! Both follow the white-label branding, so the installed app shows the brand name and logo.

use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::api::settings::{BRAND_ICON_KEY, BRAND_NAME_KEY};
use crate::db;
use crate::state::AppState;

/// Background of the app while it starts, matching the dark theme.
const BACKGROUND: &str = "#120f0d";

async fn brand(state: &AppState) -> (Option<String>, Option<String>) {
    state
        .db
        .run(|conn| Ok((db::get_kv(conn, "setting", BRAND_NAME_KEY)?, db::get_kv(conn, "setting", BRAND_ICON_KEY)?)))
        .await
        .unwrap_or((None, None))
}

/// The brand icon (a square PNG rendered from the logo when it was uploaded), if any.
fn decode_icon(icon: Option<String>) -> Option<Vec<u8>> {
    let b64 = icon?.strip_prefix("data:image/png;base64,")?.to_string();
    base64::engine::general_purpose::STANDARD.decode(b64).ok()
}

fn icon_bytes(icon: Option<String>) -> Vec<u8> {
    decode_icon(icon).or_else(|| crate::web::asset("icon-512.png")).unwrap_or_default()
}

pub async fn manifest(State(state): State<AppState>) -> Response {
    let (name, icon) = brand(&state).await;
    let name = name.filter(|n| !n.is_empty()).unwrap_or_else(|| "rustytracking".into());
    // A content hash in the URL makes installed apps pick up a new logo.
    let version = hex::encode(&Sha256::digest(icon_bytes(icon))[..6]);
    let src = format!("/app-icon.png?v={version}");
    let body = json!({
        "id": "/",
        "name": name,
        "short_name": name,
        "start_url": "/overview",
        "scope": "/",
        "display": "standalone",
        "background_color": BACKGROUND,
        "theme_color": BACKGROUND,
        "icons": [
            { "src": src, "sizes": "512x512", "type": "image/png", "purpose": "any" },
            { "src": src, "sizes": "512x512", "type": "image/png", "purpose": "maskable" },
        ],
    });
    (
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("application/manifest+json")),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
        ],
        body.to_string(),
    )
        .into_response()
}

pub async fn icon(State(state): State<AppState>) -> Response {
    let (_, icon) = brand(&state).await;
    let bytes = icon_bytes(icon);
    if bytes.is_empty() {
        return StatusCode::NOT_FOUND.into_response();
    }
    (
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("image/png")),
            (header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=3600")),
        ],
        bytes,
    )
        .into_response()
}
