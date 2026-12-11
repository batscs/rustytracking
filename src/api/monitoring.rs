//! Monitoring API: per-website monitor config, uptime and PageSpeed reports, and the
//! global alert / PageSpeed key settings.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

use super::auth::{AuthUser, iso};
use super::websites::{website_admin, website_for};
use crate::db::{self, now_ms};
use crate::error::{ApiResult, AppError};
use crate::monitor::{self as mon, Alert};
use crate::state::AppState;

type Q = Query<HashMap<String, String>>;

fn range(q: &HashMap<String, String>) -> (i64, i64) {
    let now = now_ms();
    let end = q.get("endAt").and_then(|v| v.parse().ok()).unwrap_or(now).min(now);
    let start = q.get("startAt").and_then(|v| v.parse().ok()).unwrap_or(end - 86_400_000);
    (start.min(end - 60_000), end)
}

// ---------------------------------------------------------------------------
// Monitor config
// ---------------------------------------------------------------------------

pub async fn get_monitor(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = website_for(&state, &user, &id)?;
    let wid = w.id;
    let out = state
        .db
        .run(move |conn| {
            let defaults = mon::load_defaults(conn)?;
            let domain: Option<String> = conn.query_row("SELECT domain FROM website WHERE id = ?1", [wid], |r| r.get(0))?;
            let cfg = conn
                .query_row(
                    "SELECT url, uptime_on, uptime_interval, speed_on, speed_interval, speed_strategy, speed_error,
                            custom_uptime, custom_speed
                     FROM monitor WHERE website_id = ?1",
                    [wid],
                    |r| {
                        let custom_up = r.get::<_, i64>(7)? != 0;
                        let custom_sp = r.get::<_, i64>(8)? != 0;
                        let up_int = if custom_up {
                            r.get::<_, i64>(2)?.clamp(mon::MIN_UPTIME_INTERVAL, mon::MAX_UPTIME_INTERVAL)
                        } else {
                            defaults.uptime_interval
                        };
                        let sp_int = if custom_sp {
                            r.get::<_, i64>(4)?.clamp(mon::MIN_SPEED_INTERVAL, mon::MAX_SPEED_INTERVAL)
                        } else {
                            defaults.speed_interval
                        };
                        let strat = if custom_sp {
                            mon::normalize_strategy(&r.get::<_, String>(5)?).to_string()
                        } else {
                            defaults.speed_strategy.clone()
                        };
                        Ok(json!({
                            "url": r.get::<_, String>(0)?,
                            "uptimeOn": r.get::<_, i64>(1)? != 0,
                            "customUptime": custom_up,
                            "uptimeInterval": up_int,
                            "speedOn": r.get::<_, i64>(3)? != 0,
                            "customSpeed": custom_sp,
                            "speedInterval": sp_int,
                            "speedStrategy": strat,
                            "speedError": r.get::<_, Option<String>>(6)?,
                        }))
                    },
                )
                .optional()?;
            let mut cfg = cfg.unwrap_or_else(|| {
                json!({
                    "url": domain.as_deref().filter(|d| !d.is_empty()).map(|d| format!("https://{d}")).unwrap_or_default(),
                    "uptimeOn": false,
                    "customUptime": false,
                    "uptimeInterval": defaults.uptime_interval,
                    "speedOn": false,
                    "customSpeed": false,
                    "speedInterval": defaults.speed_interval,
                    "speedStrategy": defaults.speed_strategy,
                    "speedError": null,
                })
            });
            let key_set = db::get_kv(conn, "setting", mon::KEY_PAGESPEED)?.is_some_and(|k| !k.is_empty());
            let alerts = mon::load_alert_config(conn)?;
            cfg["defaultUptimeInterval"] = json!(defaults.uptime_interval);
            cfg["defaultSpeedInterval"] = json!(defaults.speed_interval);
            cfg["defaultSpeedStrategy"] = json!(defaults.speed_strategy);
            cfg["pagespeedKeySet"] = json!(key_set);
            cfg["alertsConfigured"] = json!(!alerts.webhook.is_empty() || !alerts.emails.is_empty());
            Ok(cfg)
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct MonitorBody {
    url: String,
    #[serde(rename = "uptimeOn")]
    uptime_on: bool,
    #[serde(default, rename = "customUptime")]
    custom_uptime: bool,
    #[serde(default, rename = "uptimeInterval")]
    uptime_interval: Option<i64>,
    #[serde(rename = "speedOn")]
    speed_on: bool,
    #[serde(default, rename = "customSpeed")]
    custom_speed: bool,
    #[serde(default, rename = "speedInterval")]
    speed_interval: Option<i64>,
    #[serde(default, rename = "speedStrategy")]
    speed_strategy: Option<String>,
}

pub async fn set_monitor(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Json(b): Json<MonitorBody>) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let url = b.url.trim().to_string();
    let parsed = url::Url::parse(&url).map_err(|_| AppError::bad_request("Enter a full URL, e.g. https://example.com"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(AppError::bad_request("Enter a full URL, e.g. https://example.com"));
    }
    let wid = w.id;
    state
        .db
        .run(move |conn| {
            let defaults = mon::load_defaults(conn)?;
            let up = if b.custom_uptime {
                b.uptime_interval.unwrap_or(defaults.uptime_interval).clamp(mon::MIN_UPTIME_INTERVAL, mon::MAX_UPTIME_INTERVAL)
            } else {
                defaults.uptime_interval
            };
            let sp = if b.custom_speed {
                b.speed_interval.unwrap_or(defaults.speed_interval).clamp(mon::MIN_SPEED_INTERVAL, mon::MAX_SPEED_INTERVAL)
            } else {
                defaults.speed_interval
            };
            let strategy = if b.custom_speed {
                b.speed_strategy.as_deref().map(mon::normalize_strategy).unwrap_or(&defaults.speed_strategy).to_string()
            } else {
                defaults.speed_strategy
            };
            conn.execute(
                "INSERT INTO monitor (website_id, url, uptime_on, uptime_interval, speed_on, speed_interval, speed_strategy, custom_uptime, custom_speed)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(website_id) DO UPDATE SET url = excluded.url, uptime_on = excluded.uptime_on,
                   uptime_interval = excluded.uptime_interval, speed_on = excluded.speed_on,
                   speed_interval = excluded.speed_interval, speed_strategy = excluded.speed_strategy,
                   custom_uptime = excluded.custom_uptime, custom_speed = excluded.custom_speed",
                params![wid, url, b.uptime_on, up, b.speed_on, sp, strategy, i64::from(b.custom_uptime), i64::from(b.custom_speed)],
            )?;
            Ok(())
        })
        .await?;
    get_monitor(State(state), user, Path(id)).await
}

pub async fn run_pagespeed(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let w = website_admin(&state, &user, &id)?;
    let wid = w.id;
    let exists: bool = state
        .db
        .run(move |conn| Ok(conn.query_row("SELECT EXISTS (SELECT 1 FROM monitor WHERE website_id = ?1)", [wid], |r| r.get(0))?))
        .await?;
    if !exists {
        return Err(AppError::bad_request("Save the monitoring settings first"));
    }
    state.monitor.run_speed_now.lock().unwrap().insert(wid);
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------
// Uptime report
// ---------------------------------------------------------------------------

const BUCKETS: i64 = 60;

pub async fn uptime(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let w = website_for(&state, &user, &id)?;
    let (start, end) = range(&q);
    let wid = w.id;
    let shared = user.share.is_some();
    let out = state
        .db
        .run(move |conn| {
            let width = ((end - start) / BUCKETS).max(60_000);
            let n = ((end - start) / width + 1) as usize;
            // (checks, failures, ms_sum, ms_max)
            let mut buckets = vec![(0i64, 0i64, 0i64, 0i64); n];
            let raw_from = now_ms() - mon::RAW_UPTIME_DAYS * 86_400_000;
            let use_raw = start >= raw_from && end - start <= 3 * 86_400_000;
            if use_raw {
                let mut stmt = conn.prepare("SELECT ts, status, ms FROM uptime_check WHERE website_id = ?1 AND ts BETWEEN ?2 AND ?3")?;
                let mut rows = stmt.query(params![wid, start, end])?;
                while let Some(r) = rows.next()? {
                    let (ts, status, ms): (i64, i64, i64) = (r.get(0)?, r.get(1)?, r.get(2)?);
                    let b = &mut buckets[(((ts - start) / width) as usize).min(n - 1)];
                    b.0 += 1;
                    b.1 += i64::from(!(200..400).contains(&status));
                    b.2 += ms;
                    b.3 = b.3.max(ms);
                }
            } else {
                let mut stmt = conn.prepare(
                    "SELECT hour, checks, failures, ms_sum, ms_max FROM uptime_hour WHERE website_id = ?1 AND hour BETWEEN ?2 AND ?3",
                )?;
                let mut rows = stmt.query(params![wid, start / 3_600_000 * 3_600_000, end])?;
                while let Some(r) = rows.next()? {
                    let ts: i64 = r.get(0)?;
                    let b = &mut buckets[(((ts.max(start) - start) / width) as usize).min(n - 1)];
                    b.0 += r.get::<_, i64>(1)?;
                    b.1 += r.get::<_, i64>(2)?;
                    b.2 += r.get::<_, i64>(3)?;
                    b.3 = b.3.max(r.get::<_, i64>(4)?);
                }
            }
            let checks: i64 = buckets.iter().map(|b| b.0).sum();
            let failures: i64 = buckets.iter().map(|b| b.1).sum();
            let ms_sum: i64 = buckets.iter().map(|b| b.2).sum();
            let series: Vec<Value> = buckets
                .iter()
                .enumerate()
                .map(|(i, b)| {
                    json!({
                        "t": iso(start + i as i64 * width),
                        "checks": b.0, "failures": b.1,
                        "avg": if b.0 > 0 { Some(b.2 / b.0) } else { None },
                        "max": if b.0 > 0 { Some(b.3) } else { None },
                    })
                })
                .collect();
            let last = conn
                .query_row(
                    "SELECT ts, status, ms FROM uptime_check WHERE website_id = ?1 ORDER BY ts DESC LIMIT 1",
                    [wid],
                    |r| Ok(json!({ "t": iso(r.get(0)?), "status": r.get::<_, i64>(1)?, "ms": r.get::<_, i64>(2)? })),
                )
                .optional()?;
            let mut stmt = conn.prepare(
                "SELECT i.started_at, i.ended_at, i.reason, i.note, c.name, c.color, c.planned, i.manual
                 FROM incident i LEFT JOIN incident_category c ON c.id = i.category_id
                 WHERE i.website_id = ?1 AND i.started_at <= ?3
                   AND coalesce(i.ended_at, ?3) >= ?2 ORDER BY i.started_at DESC LIMIT 50",
            )?;
            let incidents = stmt
                .query_map(params![wid, start, end], |r| {
                    let s: i64 = r.get(0)?;
                    let e: Option<i64> = r.get(1)?;
                    let category = match r.get::<_, Option<String>>(4)? {
                        Some(name) => json!({ "name": name, "color": r.get::<_, String>(5)?, "planned": r.get::<_, i64>(6)? != 0 }),
                        None => Value::Null,
                    };
                    Ok(json!({
                        "start": iso(s), "end": e.map(iso), "durationMs": e.unwrap_or(now_ms()) - s,
                        "reason": r.get::<_, Option<String>>(2)?,
                        // Notes are internal; a public dashboard only sees the category.
                        "note": if shared { None } else { r.get::<_, Option<String>>(3)? },
                        "category": category,
                        "manual": r.get::<_, i64>(7)? != 0,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            let down = conn.query_row("SELECT EXISTS (SELECT 1 FROM incident WHERE website_id = ?1 AND ended_at IS NULL AND manual = 0)", [wid], |r| r.get::<_, bool>(0))?;
            let defaults = mon::load_defaults(conn)?;
            let cfg = conn
                .query_row("SELECT uptime_on, url, uptime_interval, custom_uptime, ssl_valid, ssl_checked_at FROM monitor WHERE website_id = ?1", [wid], |r| {
                    let custom = r.get::<_, i64>(3)? != 0;
                    let interval = if custom {
                        r.get::<_, i64>(2)?.clamp(mon::MIN_UPTIME_INTERVAL, mon::MAX_UPTIME_INTERVAL)
                    } else {
                        defaults.uptime_interval
                    };
                    let ssl = r.get::<_, Option<i64>>(4)?.map(|v| {
                        json!({
                            "valid": v != 0,
                            "checkedAt": r.get::<_, Option<i64>>(5).ok().flatten().map(iso),
                        })
                    });
                    Ok((r.get::<_, i64>(0)? != 0, r.get::<_, String>(1)?, interval, ssl))
                })
                .optional()?;
            Ok(json!({
                "enabled": cfg.as_ref().is_some_and(|c| c.0),
                "url": cfg.as_ref().map(|c| c.1.clone()),
                "interval": cfg.as_ref().map(|c| c.2),
                "ssl": cfg.as_ref().and_then(|c| c.3.clone()),
                "down": down,
                "checks": checks,
                "failures": failures,
                "availability": if checks > 0 { Some((checks - failures) as f64 / checks as f64 * 100.0) } else { None },
                "avgMs": if checks > 0 { Some(ms_sum / checks) } else { None },
                "last": last,
                "series": series,
                "incidents": incidents,
            }))
        })
        .await?;
    Ok(Json(out))
}

// ---------------------------------------------------------------------------
// PageSpeed report
// ---------------------------------------------------------------------------

pub async fn pagespeed(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let w = website_for(&state, &user, &id)?;
    let (start, end) = range(&q);
    let wid = w.id;
    let requested = q.get("strategy").cloned();
    let out = state
        .db
        .run(move |conn| {
            let defaults = mon::load_defaults(conn)?;
            let cfg = conn
                .query_row("SELECT speed_on, speed_strategy, speed_error, custom_speed FROM monitor WHERE website_id = ?1", [wid], |r| {
                    let custom = r.get::<_, i64>(3)? != 0;
                    let strat = if custom {
                        mon::normalize_strategy(&r.get::<_, String>(1)?).to_string()
                    } else {
                        defaults.speed_strategy.clone()
                    };
                    Ok((r.get::<_, i64>(0)? != 0, strat, r.get::<_, Option<String>>(2)?))
                })
                .optional()?;
            let effective_strategy = cfg.as_ref().map(|c| c.1.as_str()).unwrap_or(defaults.speed_strategy.as_str());
            let strategies: Vec<&str> = match effective_strategy {
                "both" => vec!["mobile", "desktop"],
                "desktop" => vec!["desktop"],
                _ => vec!["mobile"],
            };
            let strategy = requested
                .as_deref()
                .and_then(|s| strategies.iter().copied().find(|&allowed| allowed == s))
                .unwrap_or(strategies[0]);
            let row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<Value> {
                Ok(json!({
                    "t": iso(r.get(0)?),
                    "performance": r.get::<_, Option<f64>>(1)?, "accessibility": r.get::<_, Option<f64>>(2)?,
                    "bestPractices": r.get::<_, Option<f64>>(3)?, "seo": r.get::<_, Option<f64>>(4)?,
                    "fcp": r.get::<_, Option<f64>>(5)?, "si": r.get::<_, Option<f64>>(6)?, "lcp": r.get::<_, Option<f64>>(7)?,
                    "tbt": r.get::<_, Option<f64>>(8)?, "cls": r.get::<_, Option<f64>>(9)?,
                }))
            };
            const COLS: &str = "ts, perf, a11y, bp, seo, fcp, si, lcp, tbt, cls";
            let latest = conn
                .query_row(
                    &format!("SELECT {COLS} FROM pagespeed WHERE website_id = ?1 AND strategy = ?2 AND ts <= ?3 ORDER BY ts DESC LIMIT 1"),
                    params![wid, strategy, end],
                    row,
                )
                .optional()?;
            let mut stmt = conn.prepare(&format!(
                "SELECT {COLS} FROM pagespeed WHERE website_id = ?1 AND strategy = ?2 AND ts BETWEEN ?3 AND ?4 ORDER BY ts"
            ))?;
            let mut history = stmt.query_map(params![wid, strategy, start, end], row)?.collect::<Result<Vec<_>, _>>()?;
            // Keep charts light: at most ~200 points.
            if history.len() > 200 {
                let step = history.len().div_ceil(200);
                history = history.into_iter().step_by(step).collect();
            }
            Ok(json!({
                "enabled": cfg.as_ref().is_some_and(|c| c.0),
                "error": cfg.and_then(|c| c.2),
                "strategy": strategy,
                "strategies": strategies,
                "latest": latest,
                "history": history,
            }))
        })
        .await?;
    Ok(Json(out))
}

// ---------------------------------------------------------------------------
// Global settings (admin)
// ---------------------------------------------------------------------------

pub async fn get_settings(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let out = state
        .db
        .run(|conn| {
            let c = mon::load_alert_config(conn)?;
            let defaults = mon::load_defaults(conn)?;
            let key = db::get_kv(conn, "setting", mon::KEY_PAGESPEED)?.unwrap_or_default();
            Ok(json!({
                "pagespeedKeySet": !key.is_empty(),
                "uptimeInterval": defaults.uptime_interval,
                "speedInterval": defaults.speed_interval,
                "speedStrategy": defaults.speed_strategy,
                "webhook": c.webhook,
                "emails": c.emails.join(", "),
                "emailConfigured": c.smtp.is_configured(),
            }))
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct SettingsBody {
    #[serde(rename = "pagespeedKey")]
    pagespeed_key: Option<String>,
    #[serde(rename = "uptimeInterval")]
    uptime_interval: Option<i64>,
    #[serde(rename = "speedInterval")]
    speed_interval: Option<i64>,
    #[serde(rename = "speedStrategy")]
    speed_strategy: Option<String>,
    webhook: Option<String>,
    emails: Option<String>,
}

pub async fn set_settings(State(state): State<AppState>, user: AuthUser, Json(b): Json<SettingsBody>) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    if let Some(hook) = b.webhook.as_deref().map(str::trim).filter(|h| !h.is_empty())
        && !(hook.starts_with("https://") || hook.starts_with("http://"))
    {
        return Err(AppError::bad_request("Webhook must be an http(s) URL"));
    }
    let up = b.uptime_interval.map(|v| v.clamp(mon::MIN_UPTIME_INTERVAL, mon::MAX_UPTIME_INTERVAL).to_string());
    let sp = b.speed_interval.map(|v| v.clamp(mon::MIN_SPEED_INTERVAL, mon::MAX_SPEED_INTERVAL).to_string());
    let strat = b.speed_strategy.map(|s| mon::normalize_strategy(s.trim()).to_string());
    let pairs: Vec<(&'static str, Option<String>)> = vec![
        (mon::KEY_PAGESPEED, b.pagespeed_key),
        (mon::KEY_UPTIME_INTERVAL, up),
        (mon::KEY_SPEED_INTERVAL, sp),
        (mon::KEY_SPEED_STRATEGY, strat),
        (mon::KEY_WEBHOOK, b.webhook),
        (mon::KEY_EMAILS, b.emails),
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

pub async fn test_alert(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    if !user.is_admin() {
        return Err(AppError::unauthorized());
    }
    let configured = state
        .db
        .run(|conn| {
            let c = mon::load_alert_config(conn)?;
            Ok(!c.webhook.is_empty() || !c.emails.is_empty())
        })
        .await?;
    if !configured {
        return Err(AppError::bad_request("Add a webhook URL or e-mail recipients first"));
    }
    let errors = mon::notify(
        &state,
        Alert {
            down: true,
            website: "Test".into(),
            url: "https://example.com".into(),
            reason: "This is a test alert from your analytics dashboard".into(),
            duration_ms: None,
        },
    )
    .await;
    Ok(Json(json!({ "ok": errors.is_empty(), "errors": errors })))
}
