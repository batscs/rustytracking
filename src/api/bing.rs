//! Bing Webmaster Tools API: per-website Bing report and admin configuration.

use std::collections::HashMap;
use std::sync::atomic::Ordering;

use axum::Json;
use axum::extract::{Path, Query, State};
use chrono::{Days, NaiveDate, TimeZone, Utc};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

use super::auth::{AuthUser, iso};
use super::websites::{website_admin, website_for};
use crate::bing::{self, KEY_API_KEY};
use crate::db;
use crate::error::{ApiResult, AppError};
use crate::state::AppState;

type Q = Query<HashMap<String, String>>;

fn require_admin(user: &AuthUser) -> Result<(), AppError> {
    if user.share.is_none() && user.is_admin() {
        Ok(())
    } else {
        Err(AppError::unauthorized())
    }
}

fn date_range(q: &HashMap<String, String>) -> (NaiveDate, NaiveDate) {
    let today = Utc::now().date_naive();
    let parse = |k: &str| {
        q.get(k)
            .and_then(|v| v.parse::<i64>().ok())
            .and_then(chrono::DateTime::from_timestamp_millis)
            .map(|d| d.date_naive())
    };
    let end = parse("endAt").unwrap_or(today).min(today);
    let start = parse("startAt").unwrap_or_else(|| end - Days::new(27)).min(end);
    (start, end)
}

fn query_totals(conn: &rusqlite::Connection, wid: i64, start: &str, end: &str) -> rusqlite::Result<(f64, f64)> {
    conn.query_row(
        "SELECT coalesce(sum(clicks), 0), coalesce(sum(impressions), 0) FROM bing_daily WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3",
        params![wid, start, end],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
}

pub async fn website_report(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let w = website_for(&state, &user, &id)?;
    let wid = w.id;
    let (start, end) = date_range(&q);
    let days = (end - start).num_days().max(0) as u64 + 1;
    let prev_end = start - Days::new(1);
    let prev_start = prev_end - Days::new(days.saturating_sub(1));

    let out = state
        .db
        .run(move |conn| {
            let configured = bing::load_api_key(conn)?.is_some();
            let site = conn
                .query_row(
                    "SELECT site_url, synced_at, data_until, error FROM bing_site WHERE website_id = ?1",
                    [wid],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?)),
                )
                .optional()?;

            let Some((site_url, synced_at, data_until, error)) = site else {
                return Ok(json!({ "connected": false, "configured": configured }));
            };

            let (s_str, e_str) = (start.to_string(), end.to_string());
            let (ps_str, pe_str) = (prev_start.to_string(), prev_end.to_string());

            let mut series_stmt = conn.prepare(
                "SELECT date, clicks, impressions FROM bing_daily WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3 ORDER BY date",
            )?;
            let series: Vec<Value> = series_stmt
                .query_map(params![wid, &s_str, &e_str], |r| {
                    Ok(json!({
                        "date": r.get::<_, String>(0)?,
                        "clicks": r.get::<_, f64>(1)?,
                        "impressions": r.get::<_, f64>(2)?,
                        "position": 0.0,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;

            let (mut clicks, mut impressions) = query_totals(conn, wid, &s_str, &e_str)?;
            // Fallback to query totals if daily stats are empty.
            if clicks == 0.0 && impressions == 0.0 {
                (clicks, impressions) = conn.query_row(
                    "SELECT coalesce(sum(clicks), 0), coalesce(sum(impressions), 0) FROM bing_query WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3",
                    params![wid, &s_str, &e_str],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
            }
            let (prev_clicks, prev_impressions) = query_totals(conn, wid, &ps_str, &pe_str)?;

            let avg_pos: f64 = conn.query_row(
                "SELECT coalesce(sum(imp_pos * impressions) / nullif(sum(impressions), 0), 0)
                 FROM bing_query WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3",
                params![wid, &s_str, &e_str],
                |r| r.get(0),
            )?;
            let prev_pos: f64 = conn.query_row(
                "SELECT coalesce(sum(imp_pos * impressions) / nullif(sum(impressions), 0), 0)
                 FROM bing_query WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3",
                params![wid, &ps_str, &pe_str],
                |r| r.get(0),
            )?;

            let mut q_stmt = conn.prepare(
                "SELECT query, sum(clicks) c, sum(impressions) i,
                        coalesce(sum(click_pos * clicks) / nullif(sum(clicks), 0), sum(imp_pos * impressions) / nullif(sum(impressions), 0), 0) pos
                 FROM bing_query WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3
                 GROUP BY query ORDER BY clicks DESC, impressions DESC LIMIT 250",
            )?;
            let queries: Vec<Value> = q_stmt
                .query_map(params![wid, &s_str, &e_str], |r| {
                    let c: f64 = r.get(1)?;
                    let i: f64 = r.get(2)?;
                    Ok(json!({
                        "query": r.get::<_, String>(0)?,
                        "clicks": c,
                        "impressions": i,
                        "ctr": if i > 0.0 { c / i } else { 0.0 },
                        "position": r.get::<_, f64>(3)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;

            let mut p_stmt = conn.prepare(
                "SELECT page, sum(clicks) c, sum(impressions) i,
                        coalesce(sum(click_pos * clicks) / nullif(sum(clicks), 0), sum(imp_pos * impressions) / nullif(sum(impressions), 0), 0) pos
                 FROM bing_page WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3
                 GROUP BY page ORDER BY clicks DESC, impressions DESC LIMIT 250",
            )?;
            let pages: Vec<Value> = p_stmt
                .query_map(params![wid, &s_str, &e_str], |r| {
                    let c: f64 = r.get(1)?;
                    let i: f64 = r.get(2)?;
                    Ok(json!({
                        "page": r.get::<_, String>(0)?,
                        "clicks": c,
                        "impressions": i,
                        "ctr": if i > 0.0 { c / i } else { 0.0 },
                        "position": r.get::<_, f64>(3)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;

            let mut c_stmt = conn.prepare(
                "SELECT date, crawled_pages, crawl_errors, in_index, in_links, blocked_by_robots, code_2xx, code_3xx, code_4xx, code_5xx
                 FROM bing_crawl WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3 ORDER BY date",
            )?;
            let crawl_series: Vec<Value> = c_stmt
                .query_map(params![wid, &s_str, &e_str], |r| {
                    Ok(json!({
                        "date": r.get::<_, String>(0)?,
                        "crawledPages": r.get::<_, i64>(1)?,
                        "crawlErrors": r.get::<_, i64>(2)?,
                        "inIndex": r.get::<_, i64>(3)?,
                        "inLinks": r.get::<_, i64>(4)?,
                        "blockedByRobots": r.get::<_, i64>(5)?,
                        "code2xx": r.get::<_, i64>(6)?,
                        "code3xx": r.get::<_, i64>(7)?,
                        "code4xx": r.get::<_, i64>(8)?,
                        "code5xx": r.get::<_, i64>(9)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;

            let latest_crawl = conn
                .query_row(
                    "SELECT date, crawled_pages, crawl_errors, in_index, in_links, blocked_by_robots, code_2xx, code_3xx, code_4xx, code_5xx
                     FROM bing_crawl WHERE website_id = ?1 ORDER BY date DESC LIMIT 1",
                    [wid],
                    |r| {
                        Ok(json!({
                            "date": r.get::<_, String>(0)?,
                            "crawledPages": r.get::<_, i64>(1)?,
                            "crawlErrors": r.get::<_, i64>(2)?,
                            "inIndex": r.get::<_, i64>(3)?,
                            "inLinks": r.get::<_, i64>(4)?,
                            "blockedByRobots": r.get::<_, i64>(5)?,
                            "code2xx": r.get::<_, i64>(6)?,
                            "code3xx": r.get::<_, i64>(7)?,
                            "code4xx": r.get::<_, i64>(8)?,
                            "code5xx": r.get::<_, i64>(9)?,
                        }))
                    },
                )
                .optional()?;

            let mut bl_stmt = conn.prepare(
                "SELECT domain, count FROM bing_backlink WHERE website_id = ?1 ORDER BY count DESC, domain LIMIT 200",
            )?;
            let backlink_domains: Vec<Value> = bl_stmt
                .query_map([wid], |r| Ok(json!({ "domain": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)? })))?
                .collect::<Result<Vec<_>, _>>()?;
            let backlink_total: i64 = conn.query_row(
                "SELECT coalesce(sum(count), 0) FROM bing_backlink WHERE website_id = ?1",
                [wid],
                |r| r.get(0),
            )?;

            let start_ms = Utc.from_utc_datetime(&start.and_hms_opt(0, 0, 0).unwrap()).timestamp_millis();
            let end_ms = Utc.from_utc_datetime(&end.and_hms_opt(23, 59, 59).unwrap()).timestamp_millis() + 999;
            let bing_visitors: i64 = conn.query_row(
                "SELECT count(DISTINCT session_id) FROM website_event
                 WHERE website_id = ?1 AND created_at BETWEEN ?2 AND ?3 AND event_type = 1
                   AND (lower(coalesce(referrer_domain, '')) = 'bing.com'
                        OR lower(coalesce(referrer_domain, '')) LIKE '%.bing.com'
                        OR lower(coalesce(referrer_domain, '')) LIKE 'bing.%')",
                params![wid, start_ms, end_ms],
                |r| r.get(0),
            )?;

            Ok(json!({
                "connected": true,
                "configured": configured,
                "siteUrl": site_url,
                "syncedAt": synced_at.map(iso),
                "dataUntil": data_until,
                "error": error,
                "range": { "start": s_str, "end": e_str, "days": days },
                "totals": {
                    "clicks": clicks,
                    "impressions": impressions,
                    "ctr": if impressions > 0.0 { clicks / impressions } else { 0.0 },
                    "position": avg_pos,
                },
                "prev": {
                    "clicks": prev_clicks,
                    "impressions": prev_impressions,
                    "ctr": if prev_impressions > 0.0 { prev_clicks / prev_impressions } else { 0.0 },
                    "position": prev_pos,
                },
                "bingVisitors": bing_visitors,
                "series": series,
                "queries": queries,
                "pages": pages,
                "crawl": { "latest": latest_crawl, "series": crawl_series },
                "backlinks": { "total": backlink_total, "domains": backlink_domains },
            }))
        })
        .await?;
    Ok(Json(out))
}

pub async fn overview(State(state): State<AppState>, user: AuthUser, Query(q): Q) -> ApiResult<Json<Value>> {
    if user.share.is_some() {
        return Err(AppError::unauthorized());
    }
    let visible: Vec<(i64, String)> = state
        .websites
        .read()
        .unwrap()
        .values()
        .filter(|w| !w.pending && (user.is_admin() || w.user_id.as_deref() == Some(user.id.as_str()) || w.viewers.iter().any(|v| *v == user.id)))
        .map(|w| (w.id, w.uuid.clone()))
        .collect();

    let (start, end) = date_range(&q);
    let days = (end - start).num_days().max(0) as u64 + 1;
    let prev_end = start - Days::new(1);
    let prev_start = prev_end - Days::new(days.saturating_sub(1));
    let (s_str, e_str) = (start.to_string(), end.to_string());
    let (ps_str, pe_str) = (prev_start.to_string(), prev_end.to_string());

    let out = state
        .db
        .run(move |conn| {
            let configured = bing::load_api_key(conn)?.is_some();
            let mut sites = Vec::new();
            let mut unmapped = Vec::new();
            let (mut tot_clicks, mut tot_impr, mut tot_pos_sum, mut tot_pos_w) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
            let (mut prev_tot_clicks, mut prev_tot_impr, mut prev_pos_sum, mut prev_pos_w) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
            let mut tot_backlinks: i64 = 0;
            let mut tot_crawl_errors: i64 = 0;

            for (wid, uuid) in visible {
                let (name, domain): (String, Option<String>) =
                    conn.query_row("SELECT name, domain FROM website WHERE id = ?1", [wid], |r| Ok((r.get(0)?, r.get(1)?)))?;
                let site = conn
                    .query_row("SELECT site_url, data_until, error FROM bing_site WHERE website_id = ?1", [wid], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?))
                    })
                    .optional()?;
                let Some((site_url, data_until, error)) = site else {
                    unmapped.push(json!({ "id": uuid, "name": name, "domain": domain }));
                    continue;
                };

                let (mut clicks, mut impressions) = query_totals(conn, wid, &s_str, &e_str)?;
                if clicks == 0.0 && impressions == 0.0 {
                    (clicks, impressions) = conn.query_row(
                        "SELECT coalesce(sum(clicks), 0), coalesce(sum(impressions), 0) FROM bing_query WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3",
                        params![wid, &s_str, &e_str],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )?;
                }
                let (mut prev_clicks, mut prev_impressions) = query_totals(conn, wid, &ps_str, &pe_str)?;
                if prev_clicks == 0.0 && prev_impressions == 0.0 {
                    (prev_clicks, prev_impressions) = conn.query_row(
                        "SELECT coalesce(sum(clicks), 0), coalesce(sum(impressions), 0) FROM bing_query WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3",
                        params![wid, &ps_str, &pe_str],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )?;
                }

                let (pos_sum, pos_w): (f64, f64) = conn.query_row(
                    "SELECT coalesce(sum(imp_pos * impressions), 0), coalesce(sum(impressions), 0) FROM bing_query WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3",
                    params![wid, &s_str, &e_str],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let (p_pos_sum, p_pos_w): (f64, f64) = conn.query_row(
                    "SELECT coalesce(sum(imp_pos * impressions), 0), coalesce(sum(impressions), 0) FROM bing_query WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3",
                    params![wid, &ps_str, &pe_str],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;

                let avg_pos = if pos_w > 0.0 { pos_sum / pos_w } else { 0.0 };
                let prev_pos = if p_pos_w > 0.0 { p_pos_sum / p_pos_w } else { 0.0 };

                let top_query: Option<String> = conn
                    .query_row(
                        "SELECT query FROM bing_query WHERE website_id = ?1 AND date BETWEEN ?2 AND ?3 GROUP BY query ORDER BY sum(clicks) DESC, sum(impressions) DESC LIMIT 1",
                        params![wid, &s_str, &e_str],
                        |r| r.get(0),
                    )
                    .optional()?;

                let backlinks: i64 = conn.query_row(
                    "SELECT coalesce(sum(count), 0) FROM bing_backlink WHERE website_id = ?1",
                    [wid],
                    |r| r.get(0),
                )?;

                let (in_index, crawl_errors): (i64, i64) = conn
                    .query_row(
                        "SELECT in_index, crawl_errors FROM bing_crawl WHERE website_id = ?1 ORDER BY date DESC LIMIT 1",
                        [wid],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?
                    .unwrap_or((0, 0));

                tot_clicks += clicks;
                tot_impr += impressions;
                tot_pos_sum += pos_sum;
                tot_pos_w += pos_w;
                prev_tot_clicks += prev_clicks;
                prev_tot_impr += prev_impressions;
                prev_pos_sum += p_pos_sum;
                prev_pos_w += p_pos_w;
                tot_backlinks += backlinks;
                tot_crawl_errors += crawl_errors;

                sites.push(json!({
                    "id": uuid,
                    "name": name,
                    "domain": domain,
                    "siteUrl": site_url,
                    "dataUntil": data_until,
                    "error": error,
                    "totals": {
                        "clicks": clicks,
                        "impressions": impressions,
                        "ctr": if impressions > 0.0 { clicks / impressions } else { 0.0 },
                        "position": avg_pos,
                    },
                    "prev": {
                        "clicks": prev_clicks,
                        "impressions": prev_impressions,
                        "ctr": if prev_impressions > 0.0 { prev_clicks / prev_impressions } else { 0.0 },
                        "position": prev_pos,
                    },
                    "topQuery": top_query,
                    "backlinks": backlinks,
                    "inIndex": in_index,
                    "crawlErrors": crawl_errors,
                }));
            }

            sites.sort_by(|a, b| {
                let ac = a["totals"]["clicks"].as_f64().unwrap_or(0.0);
                let bc = b["totals"]["clicks"].as_f64().unwrap_or(0.0);
                let ai = a["totals"]["impressions"].as_f64().unwrap_or(0.0);
                let bi = b["totals"]["impressions"].as_f64().unwrap_or(0.0);
                bc.partial_cmp(&ac)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| bi.partial_cmp(&ai).unwrap_or(std::cmp::Ordering::Equal))
            });

            Ok(json!({
                "configured": configured,
                "totals": {
                    "clicks": tot_clicks,
                    "impressions": tot_impr,
                    "ctr": if tot_impr > 0.0 { tot_clicks / tot_impr } else { 0.0 },
                    "position": if tot_pos_w > 0.0 { tot_pos_sum / tot_pos_w } else { 0.0 },
                },
                "prev": {
                    "clicks": prev_tot_clicks,
                    "impressions": prev_tot_impr,
                    "ctr": if prev_tot_impr > 0.0 { prev_tot_clicks / prev_tot_impr } else { 0.0 },
                    "position": if prev_pos_w > 0.0 { prev_pos_sum / prev_pos_w } else { 0.0 },
                },
                "backlinks": tot_backlinks,
                "crawlErrors": tot_crawl_errors,
                "sites": sites,
                "unmapped": unmapped,
            }))
        })
        .await?;
    Ok(Json(out))
}

pub async fn get_settings(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    let (api_key, websites) = state
        .db
        .run(|conn| {
            let api_key = bing::load_api_key(conn)?;
            let mut st = conn.prepare(
                "SELECT w.website_id, w.name, w.domain, b.site_url, b.synced_at, b.data_until, b.error,
                        (SELECT count(DISTINCT date) FROM bing_daily d WHERE d.website_id = w.id)
                 FROM website w LEFT JOIN bing_site b ON b.website_id = w.id
                 WHERE w.deleted_at IS NULL AND w.pending = 0
                 ORDER BY w.name COLLATE NOCASE",
            )?;
            let rows = st
                .query_map([], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "name": r.get::<_, String>(1)?,
                        "domain": r.get::<_, Option<String>>(2)?,
                        "siteUrl": r.get::<_, Option<String>>(3)?,
                        "syncedAt": r.get::<_, Option<i64>>(4)?.map(iso),
                        "dataUntil": r.get::<_, Option<String>>(5)?,
                        "error": r.get::<_, Option<String>>(6)?,
                        "days": r.get::<_, i64>(7)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok((api_key, rows))
        })
        .await?;

    let (sites, sites_error) = match api_key {
        Some(key) => match tokio::task::spawn_blocking(move || bing::list_sites(&key)).await {
            Ok(Ok(list)) => (
                Some(list.into_iter().map(|s| json!({ "url": s.url, "verified": s.verified })).collect::<Vec<_>>()),
                None,
            ),
            Ok(Err(e)) => (None, Some(e)),
            Err(e) => (None, Some(e.to_string())),
        },
        None => (None, None),
    };

    Ok(Json(json!({
        "configured": sites.is_some() || sites_error.is_some(),
        "running": state.bing.running.load(Ordering::Relaxed),
        "websites": websites,
        "sites": sites,
        "sitesError": sites_error,
    })))
}

#[derive(Deserialize)]
pub struct BingSettingsBody {
    #[serde(rename = "apiKey")]
    api_key: Option<String>,
    clear: Option<bool>,
}

pub async fn set_settings(State(state): State<AppState>, user: AuthUser, Json(b): Json<BingSettingsBody>) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    let mut changed = false;
    if b.clear == Some(true) {
        state
            .db
            .run(|conn| Ok(conn.execute("DELETE FROM setting WHERE key = ?1", [KEY_API_KEY])?))
            .await?;
        changed = true;
    } else if let Some(raw) = b.api_key {
        let key = raw.trim().to_string();
        if key.is_empty() {
            return Err(AppError::bad_request("Please enter a Bing Webmaster API key."));
        }
        let check_key = key.clone();
        tokio::task::spawn_blocking(move || bing::list_sites(&check_key))
            .await
            .map_err(|e| AppError::internal(e.to_string()))?
            .map_err(|e| AppError::bad_request(e))?;
        state
            .db
            .run(move |conn| Ok(db::set_kv(conn, "setting", KEY_API_KEY, &key)?))
            .await?;
        changed = true;
    }
    if changed {
        state.bing.wake.notify_one();
    }
    get_settings(State(state), user).await
}

#[derive(Deserialize)]
pub struct BingSiteBody {
    #[serde(rename = "siteUrl")]
    site_url: String,
}

pub async fn set_site(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Json(b): Json<BingSiteBody>) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let site_url = b.site_url.trim().to_string();
    if !site_url.is_empty() && !site_url.starts_with("http://") && !site_url.starts_with("https://") {
        return Err(AppError::bad_request("Enter a valid Bing site URL (http:// or https://)"));
    }
    let wid = w.id;
    state
        .db
        .run(move |conn| {
            let old: Option<String> = conn.query_row("SELECT site_url FROM bing_site WHERE website_id = ?1", [wid], |r| r.get(0)).optional()?;
            if old.as_deref() == Some(site_url.as_str()) {
                return Ok(());
            }
            let tx = conn.transaction()?;
            for t in ["bing_daily", "bing_query", "bing_page", "bing_crawl", "bing_backlink", "bing_site"] {
                tx.execute(&format!("DELETE FROM {t} WHERE website_id = ?1"), [wid])?;
            }
            if !site_url.is_empty() {
                tx.execute("INSERT INTO bing_site (website_id, site_url) VALUES (?1, ?2)", params![wid, site_url])?;
            }
            tx.commit()?;
            Ok(())
        })
        .await?;
    state.bing.wake.notify_one();
    get_settings(State(state), user).await
}

pub async fn sync_now(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    require_admin(&user)?;
    state.bing.wake.notify_one();
    Ok(Json(json!({ "ok": true })))
}
