//! Serves the tracker script and the embedded dashboard (single page app).

use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use rust_embed::RustEmbed;

use crate::state::AppState;

#[derive(RustEmbed)]
#[folder = "web/dist"]
struct Assets;

pub const TRACKER_SOURCE: &str = include_str!("../tracker/script.js");

pub fn build_tracker(endpoint: &str, host: &str) -> String {
    TRACKER_SOURCE.replace("__COLLECT_API_ENDPOINT__", endpoint).replace("__COLLECT_API_HOST__", host)
}

pub async fn tracker(State(state): State<AppState>) -> Response {
    (
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("application/javascript; charset=utf-8")),
            (header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=86400, must-revalidate")),
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*")),
        ],
        state.tracker_js.clone(),
    )
        .into_response()
}

/// An embedded dashboard file (e.g. the default app icon).
pub fn asset(path: &str) -> Option<Vec<u8>> {
    Assets::get(path).map(|f| f.data.into_owned())
}

fn file_response(path: &str) -> Option<Response> {
    let file = Assets::get(path)?;
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else if path == "index.html" || path == "sw.js" {
        "no-cache"
    } else {
        "public, max-age=86400"
    };
    Some(
        (
            [
                (header::CONTENT_TYPE, HeaderValue::from_str(mime.as_ref()).unwrap_or(HeaderValue::from_static("application/octet-stream"))),
                (header::CACHE_CONTROL, HeaderValue::from_static(cache)),
            ],
            file.data.into_owned(),
        )
            .into_response(),
    )
}

pub async fn static_handler(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") {
        return (StatusCode::NOT_FOUND, axum::Json(serde_json::json!({ "error": { "message": "Not found" } }))).into_response();
    }
    if !path.is_empty() {
        if let Some(r) = file_response(path) {
            return r;
        }
        // Missing static files should 404 instead of returning the app shell.
        // (Invitation links carry a signed token with dots, so they are always app pages.)
        let last = path.rsplit('/').next().unwrap_or("");
        if last.contains('.') && !path.starts_with("invite/") {
            return StatusCode::NOT_FOUND.into_response();
        }
    }
    file_response("index.html").unwrap_or_else(|| {
        (StatusCode::OK, "rustytracking is running, but the dashboard was not built (web/dist is empty).").into_response()
    })
}
