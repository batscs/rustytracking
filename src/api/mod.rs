pub mod analytics;
pub mod auth;
pub mod bing;
pub mod email;
pub mod events;
pub mod filters;
pub mod goals;
pub mod incidents;
pub mod journeys;
pub mod monitoring;
pub mod overview;
pub mod report;
pub mod search;
pub mod sessions;
pub mod settings;
pub mod users;
pub mod websites;

use axum::Router;
use axum::routing::{get, post};
use serde_json::json;

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/heartbeat", get(|| async { axum::Json(json!({ "ok": true })) }))
        // auth
        .route("/api/auth/login", post(auth::login))
        .route("/api/auth/logout", post(auth::logout))
        .route("/api/share/{share_id}", get(auth::share))
        .route("/api/auth/verify", get(auth::verify).post(auth::verify))
        .route("/api/me", get(auth::me))
        .route("/api/me/password", post(auth::change_password))
        // users (admin)
        .route("/api/users", get(users::list).post(users::create))
        .route("/api/users/{id}", post(users::update).delete(users::delete))
        .route("/api/users/{id}/invite", post(users::invite))
        .route("/api/invite/{token}", get(auth::invite_info).post(auth::accept_invite))
        // websites
        .route("/api/websites", get(websites::list).post(websites::create))
        .route("/api/me/websites", get(websites::list))
        .route("/api/websites/{id}", get(websites::get).post(websites::update).delete(websites::delete))
        .route("/api/websites/{id}/reset", post(websites::reset))
        .route("/api/websites/{id}/users", get(websites::site_users).post(websites::set_site_users))
        .route("/api/websites/{id}/share-history", get(websites::share_history))
        .route("/api/websites/discovered", get(websites::discovered))
        .route("/api/websites/{id}/approve", post(websites::approve))
        .route("/api/websites/{id}/dismiss", post(websites::dismiss))
        // settings & migration
        .route("/api/branding", get(settings::branding))
        .route("/api/reports/journey", post(journeys::report))
        .route("/api/settings", get(settings::get).post(settings::update))
        .route("/api/settings/demo", get(auth::get_demo_share).post(auth::set_demo_share))
        .route("/api/import/status", get(settings::import_status))
        // analytics
        .route("/api/websites/{id}/active", get(analytics::active))
        .route("/api/websites/{id}/stats", get(analytics::stats))
        .route("/api/websites/{id}/pageviews", get(analytics::pageviews))
        .route("/api/websites/{id}/metrics", get(analytics::metrics))
        .route("/api/websites/{id}/daterange", get(analytics::daterange))
        .route("/api/websites/{id}/values", get(analytics::values))
        .route("/api/realtime/{id}", get(analytics::realtime))
        // goals & conversions
        .route("/api/websites/{id}/goals", get(goals::list).post(goals::create))
        .route("/api/websites/{id}/goals/{gid}", axum::routing::delete(goals::delete))
        .route("/api/websites/{id}/conversions", get(goals::conversions))
        .route("/api/websites/{id}/journeys", get(journeys::journeys))
        .route("/api/websites/{id}/report", get(report::report))
        .route("/api/websites/{id}/report/config", get(report::get_config).post(report::set_config))
        // global overview & incident management
        .route("/api/overview", get(overview::overview))
        .route("/api/overview/daterange", get(overview::daterange))
        .route("/api/incidents", get(incidents::list).post(incidents::create))
        .route("/api/incidents/{id}", post(incidents::update).delete(incidents::delete))
        .route("/api/incident-categories", get(incidents::list_categories).post(incidents::create_category))
        .route("/api/incident-categories/{id}", post(incidents::update_category).delete(incidents::delete_category))
        // monitoring
        .route("/api/websites/{id}/monitor", get(monitoring::get_monitor).post(monitoring::set_monitor))
        .route("/api/websites/{id}/uptime", get(monitoring::uptime))
        .route("/api/websites/{id}/pagespeed", get(monitoring::pagespeed))
        .route("/api/websites/{id}/pagespeed/run", post(monitoring::run_pagespeed))
        .route("/api/settings/monitoring", get(monitoring::get_settings).post(monitoring::set_settings))
        .route("/api/settings/monitoring/test", post(monitoring::test_alert))
        .route("/api/settings/email", get(email::get_settings).post(email::set_settings))
        .route("/api/settings/email/test", post(email::test))
        // events
        .route("/api/websites/{id}/events", get(events::list))
        .route("/api/websites/{id}/events/series", get(events::series))
        .route("/api/websites/{id}/events/stats", get(events::stats))
        .route("/api/websites/{id}/event-data/properties", get(events::data_properties))
        .route("/api/websites/{id}/event-data/values", get(events::data_values))
        .route("/api/websites/{id}/event-data/{event_id}", get(events::event_data))
        // Google Search Console
        .route("/api/websites/{id}/search", get(search::website_report))
        .route("/api/websites/{id}/seo", get(search::website_seo))
        .route("/api/websites/{id}/seo/actions", post(search::create_action))
        .route("/api/websites/{id}/seo/actions/{aid}", post(search::update_action).delete(search::delete_action))
        .route("/api/search/overview", get(search::overview))
        .route("/api/settings/search", get(search::get_settings).post(search::set_settings))
        .route("/api/settings/search/websites/{id}", post(search::set_site))
        .route("/api/settings/search/sync", post(search::sync_now))
        // Bing Webmaster Tools
        .route("/api/websites/{id}/bing", get(bing::website_report))
        .route("/api/bing/overview", get(bing::overview))
        .route("/api/settings/bing", get(bing::get_settings).post(bing::set_settings))
        .route("/api/settings/bing/websites/{id}", post(bing::set_site))
        .route("/api/settings/bing/sync", post(bing::sync_now))
        // sessions
        .route("/api/websites/{id}/sessions", get(sessions::list))
        .route("/api/websites/{id}/sessions/stats", get(sessions::stats))
        .route("/api/websites/{id}/sessions/weekly", get(sessions::weekly))
        .route("/api/websites/{id}/sessions/{sid}", get(sessions::detail).delete(sessions::delete))
        .route("/api/websites/{id}/sessions/{sid}/activity", get(sessions::activity))
        .route("/api/websites/{id}/sessions/{sid}/properties", get(sessions::properties))
}
