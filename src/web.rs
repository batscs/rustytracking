//! Serves the tracker script and the embedded dashboard (single page app).

use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use rusqlite::OptionalExtension;
use rust_embed::RustEmbed;

use crate::api::settings::BRAND_HIDE_SHARED_KEY;
use crate::db;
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

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn shared_share_id(path: &str) -> Option<&str> {
    let rest = path.strip_prefix("dashboard/").or_else(|| path.strip_prefix("share/"))?;
    let share_id = rest.split('/').next().unwrap_or("");
    (!share_id.is_empty()).then_some(share_id)
}

fn rewrite_shared_html(html: &str, site: Option<(&str, &str)>) -> String {
    let html = html.replace(r#"<link rel="manifest" href="/manifest.webmanifest" />"#, "");
    match site {
        Some((website_id, name)) => {
            let icon_url = format!("/api/websites/{website_id}/favicon");
            html.replace("<title>rustytracking</title>", &format!("<title>{}</title>", escape_html(name)))
                .replace(
                    r#"<link rel="icon" type="image/svg+xml" href="/favicon.svg" />"#,
                    &format!(r#"<link rel="icon" href="{icon_url}" />"#),
                )
                .replace(
                    r#"<link rel="apple-touch-icon" href="/app-icon.png" />"#,
                    &format!(r#"<link rel="apple-touch-icon" href="{icon_url}" />"#),
                )
        }
        None => html
            .replace("<title>rustytracking</title>", "<title>Dashboard</title>")
            .replace(r#"<link rel="icon" type="image/svg+xml" href="/favicon.svg" />"#, "")
            .replace(r#"<link rel="apple-touch-icon" href="/app-icon.png" />"#, ""),
    }
}

pub async fn static_handler(State(state): State<AppState>, uri: Uri) -> Response {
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
    if let Some(share_id) = shared_share_id(path) {
        if share_id.eq_ignore_ascii_case("demo") {
            if let Some(file) = Assets::get("index.html")
                && let Ok(html) = std::str::from_utf8(file.data.as_ref())
            {
                let body = html
                    .replace(r#"<link rel="manifest" href="/manifest.webmanifest" />"#, "")
                    .replace("<title>rustytracking</title>", "<title>Nordlicht Kaffee – Demo</title>");
                return (
                    [
                        (header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8")),
                        (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
                    ],
                    body,
                )
                    .into_response();
            }
        }
        let share_id = share_id.to_string();
        let hidden_site = state
            .db
            .run(move |conn| {
                let hide = db::get_kv(conn, "setting", BRAND_HIDE_SHARED_KEY)?.as_deref() == Some("1");
                if !hide {
                    return Ok(None);
                }
                let site: Option<(String, String)> = conn
                    .query_row(
                        "SELECT website_id, name FROM website WHERE share_id = ?1 AND pending = 0 AND deleted_at IS NULL",
                        [&share_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                Ok(Some(site))
            })
            .await
            .ok()
            .flatten();
        if let Some(site) = hidden_site {
            if let Some(file) = Assets::get("index.html") {
                if let Ok(html) = std::str::from_utf8(file.data.as_ref()) {
                    let body = rewrite_shared_html(html, site.as_ref().map(|(id, name)| (id.as_str(), name.as_str())));
                    return (
                        [
                            (header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8")),
                            (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
                        ],
                        body,
                    )
                        .into_response();
                }
            }
        }
    }
    file_response("index.html").unwrap_or_else(|| {
        (StatusCode::OK, "rustytracking is running, but the dashboard was not built (web/dist is empty).").into_response()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_shared_index_html_with_customer_branding() {
        let html = r#"<link rel="icon" type="image/svg+xml" href="/favicon.svg" />
<link rel="manifest" href="/manifest.webmanifest" />
<link rel="apple-touch-icon" href="/app-icon.png" />
<title>rustytracking</title>"#;
        let out = rewrite_shared_html(html, Some(("site-123", "A & B <Co>")));
        assert!(out.contains("<title>A &amp; B &lt;Co&gt;</title>"));
        assert!(out.contains(r#"<link rel="icon" href="/api/websites/site-123/favicon" />"#));
        assert!(out.contains(r#"<link rel="apple-touch-icon" href="/api/websites/site-123/favicon" />"#));
        assert!(!out.contains("rustytracking"));
        assert!(!out.contains("favicon.svg"));
        assert!(!out.contains("manifest.webmanifest"));
    }

    #[test]
    fn extracts_share_id_from_dashboard_and_share_paths() {
        assert_eq!(shared_share_id("dashboard/abc123"), Some("abc123"));
        assert_eq!(shared_share_id("dashboard/abc123/site-1/reports"), Some("abc123"));
        assert_eq!(shared_share_id("share/xyz"), Some("xyz"));
        assert_eq!(shared_share_id("overview"), None);
    }
}
