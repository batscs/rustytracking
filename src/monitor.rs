//! Uptime and PageSpeed monitoring.
//!
//! One scheduler task wakes every few seconds, reads the (small) `monitor` table and
//! starts the checks that are due on blocking threads, with a cap on how many run at
//! once. Memory use stays flat: per website only the next due times and a failure
//! counter are kept, HTTP bodies of uptime checks are never read, and PageSpeed
//! responses are parsed into a handful of numbers and dropped.
//!
//! Disk use stays small: raw uptime checks (~25 bytes each) are kept for
//! `RAW_UPTIME_DAYS` and rolled up into one row per website and hour, which is kept.
//! PageSpeed runs older than `SPEED_DETAIL_DAYS` are thinned to one per day.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::json;
use tokio::sync::Semaphore;

use crate::db::{self, now_ms};
use crate::state::AppState;

pub const RAW_UPTIME_DAYS: i64 = 7;
pub const SPEED_DETAIL_DAYS: i64 = 14;
/// Consecutive failed checks before a website counts as down (avoids alerts on blips).
const FAILS_FOR_INCIDENT: u32 = 2;
const UPTIME_TIMEOUT: Duration = Duration::from_secs(15);

pub const MIN_UPTIME_INTERVAL: i64 = 30;
pub const MAX_UPTIME_INTERVAL: i64 = 86_400;
pub const MIN_SPEED_INTERVAL: i64 = 30;
pub const MAX_SPEED_INTERVAL: i64 = 7 * 86_400;

/// Settings keys (table `setting`).
pub const KEY_PAGESPEED: &str = "pagespeed_api_key";
pub const KEY_WEBHOOK: &str = "alert_webhook";
pub const KEY_EMAILS: &str = "alert_emails";
pub const KEY_SMTP_HOST: &str = "smtp_host";
pub const KEY_SMTP_PORT: &str = "smtp_port";
pub const KEY_SMTP_USER: &str = "smtp_user";
pub const KEY_SMTP_PASS: &str = "smtp_pass";
pub const KEY_SMTP_FROM: &str = "smtp_from";
pub const KEY_SMTP_SECURITY: &str = "smtp_security";

/// Shared with the API: websites whose PageSpeed run was requested by hand.
#[derive(Default)]
pub struct MonitorControl {
    pub run_speed_now: Mutex<HashSet<i64>>,
}

#[derive(Clone)]
struct Monitor {
    website: i64,
    name: String,
    url: String,
    uptime_on: bool,
    uptime_interval: i64,
    speed_on: bool,
    speed_interval: i64,
    strategy: String,
}

#[derive(Default)]
struct SiteState {
    next_uptime: i64,
    next_speed: i64,
    uptime_running: bool,
    speed_running: bool,
    fails: u32,
    open_incident: Option<i64>,
}

pub fn spawn(state: AppState) {
    tokio::spawn(async move {
        let sites: Arc<Mutex<HashMap<i64, SiteState>>> = Default::default();
        let uptime_slots = Arc::new(Semaphore::new(8));
        let speed_slots = Arc::new(Semaphore::new(2));
        let mut tick = tokio::time::interval(Duration::from_secs(5));
        let mut last_maintenance = 0i64;
        loop {
            tick.tick().await;
            let monitors = match load_monitors(&state).await {
                Ok(m) => m,
                Err(e) => {
                    tracing::warn!("monitor: cannot load monitors: {e}");
                    continue;
                }
            };
            let now = now_ms();
            let forced: HashSet<i64> = std::mem::take(&mut *state.monitor.run_speed_now.lock().unwrap());
            let fresh: Vec<i64> = {
                let mut map = sites.lock().unwrap();
                map.retain(|id, _| monitors.iter().any(|m| m.website == *id));
                monitors.iter().map(|m| m.website).filter(|id| !map.contains_key(id)).collect()
            };
            let mut history = HashMap::new();
            for id in fresh {
                history.insert(id, last_runs(&state, id).await);
            }
            for m in monitors {
                let (start_uptime, start_speed) = {
                    let mut map = sites.lock().unwrap();
                    let s = map.entry(m.website).or_default();
                    if let Some((last_up, last_speed, open)) = history.remove(&m.website) {
                        // Continue the schedule after a restart instead of checking everything at once.
                        s.next_uptime = last_up.map(|t| t + m.uptime_interval * 1000).unwrap_or(now);
                        s.next_speed = last_speed.map(|t| t + m.speed_interval * 1000).unwrap_or(now);
                        s.open_incident = open;
                        if open.is_some() {
                            s.fails = FAILS_FOR_INCIDENT;
                        }
                    }
                    let up = m.uptime_on && !s.uptime_running && now >= s.next_uptime;
                    let sp = (m.speed_on || forced.contains(&m.website)) && !s.speed_running && (now >= s.next_speed || forced.contains(&m.website));
                    if up {
                        s.uptime_running = true;
                        s.next_uptime = now + m.uptime_interval * 1000;
                    }
                    if sp {
                        s.speed_running = true;
                        s.next_speed = now + m.speed_interval * 1000;
                    }
                    (up, sp)
                };
                if start_uptime {
                    let (st, sites, slots, m) = (state.clone(), sites.clone(), uptime_slots.clone(), m.clone());
                    tokio::spawn(async move {
                        let _permit = slots.acquire_owned().await;
                        let url = m.url.clone();
                        let (status, ms) = tokio::task::spawn_blocking(move || check_url(&url)).await.unwrap_or((0, 0));
                        record_uptime(&st, &sites, &m, status, ms).await;
                    });
                }
                if start_speed {
                    let (st, sites, slots, m) = (state.clone(), sites.clone(), speed_slots.clone(), m.clone());
                    tokio::spawn(async move {
                        let _permit = slots.acquire_owned().await;
                        run_pagespeed(&st, &m).await;
                        if let Some(s) = sites.lock().unwrap().get_mut(&m.website) {
                            s.speed_running = false;
                        }
                    });
                }
            }
            if now - last_maintenance > 3_600_000 {
                last_maintenance = now;
                if let Err(e) = state.db.run(|conn| Ok(prune(conn)?)).await {
                    tracing::warn!("monitor: pruning failed: {e}");
                }
            }
        }
    });
}

async fn load_monitors(state: &AppState) -> Result<Vec<Monitor>, crate::error::AppError> {
    state
        .db
        .run(|conn| {
            let mut stmt = conn.prepare(
                "SELECT m.website_id, w.name, m.url, m.uptime_on, m.uptime_interval, m.speed_on, m.speed_interval, m.speed_strategy
                 FROM monitor m JOIN website w ON w.id = m.website_id
                 WHERE w.deleted_at IS NULL",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(Monitor {
                        website: r.get(0)?,
                        name: r.get(1)?,
                        url: r.get(2)?,
                        uptime_on: r.get::<_, i64>(3)? != 0,
                        uptime_interval: r.get::<_, i64>(4)?.clamp(MIN_UPTIME_INTERVAL, MAX_UPTIME_INTERVAL),
                        speed_on: r.get::<_, i64>(5)? != 0,
                        speed_interval: r.get::<_, i64>(6)?.clamp(MIN_SPEED_INTERVAL, MAX_SPEED_INTERVAL),
                        strategy: r.get(7)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await
}

async fn last_runs(state: &AppState, website: i64) -> (Option<i64>, Option<i64>, Option<i64>) {
    state
        .db
        .run(move |conn| {
            let one = |sql: &str| conn.query_row(sql, [website], |r| r.get::<_, Option<i64>>(0)).ok().flatten();
            Ok((
                one("SELECT max(ts) FROM uptime_check WHERE website_id = ?1"),
                one("SELECT max(ts) FROM pagespeed WHERE website_id = ?1"),
                one("SELECT max(id) FROM incident WHERE website_id = ?1 AND ended_at IS NULL"),
            ))
        })
        .await
        .unwrap_or((None, None, None))
}

/// GET the URL without reading the body. Returns (HTTP status or 0 on network error, ms).
fn check_url(url: &str) -> (u16, i64) {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(UPTIME_TIMEOUT))
        .http_status_as_error(false)
        .max_redirects(5)
        .user_agent("rustytracking-uptime/1.0")
        .build()
        .into();
    let started = std::time::Instant::now();
    let status = match agent.get(url).call() {
        Ok(resp) => resp.status().as_u16(),
        Err(_) => 0,
    };
    (status, started.elapsed().as_millis() as i64)
}

fn status_ok(status: u16) -> bool {
    (200..400).contains(&status)
}

fn describe(status: u16) -> String {
    if status == 0 { "No response (timeout or connection error)".into() } else { format!("HTTP {status}") }
}

async fn record_uptime(state: &AppState, sites: &Arc<Mutex<HashMap<i64, SiteState>>>, m: &Monitor, status: u16, ms: i64) {
    let now = now_ms();
    let ok = status_ok(status);
    let website = m.website;
    let res = state
        .db
        .run(move |conn| {
            conn.execute(
                "INSERT OR REPLACE INTO uptime_check (website_id, ts, status, ms) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![website, now, status, ms],
            )?;
            conn.execute(
                "INSERT INTO uptime_hour (website_id, hour, checks, failures, ms_sum, ms_max) VALUES (?1, ?2, 1, ?3, ?4, ?4)
                 ON CONFLICT(website_id, hour) DO UPDATE SET checks = checks + 1, failures = failures + excluded.failures,
                   ms_sum = ms_sum + excluded.ms_sum, ms_max = max(ms_max, excluded.ms_max)",
                rusqlite::params![website, now / 3_600_000 * 3_600_000, if ok { 0 } else { 1 }, ms],
            )?;
            Ok(())
        })
        .await;
    if let Err(e) = res {
        tracing::warn!("monitor: cannot store uptime check: {e}");
    }

    // Incident handling.
    enum Change {
        None,
        Down,
        Up(i64),
    }
    let change = {
        let mut map = sites.lock().unwrap();
        let Some(s) = map.get_mut(&website) else { return };
        s.uptime_running = false;
        if ok {
            s.fails = 0;
            match s.open_incident.take() {
                Some(id) => Change::Up(id),
                None => Change::None,
            }
        } else {
            s.fails += 1;
            if s.fails == FAILS_FOR_INCIDENT && s.open_incident.is_none() { Change::Down } else { Change::None }
        }
    };
    match change {
        Change::None => {}
        Change::Down => {
            let reason = describe(status);
            let r = reason.clone();
            let id = state
                .db
                .run(move |conn| {
                    conn.execute(
                        "INSERT INTO incident (website_id, started_at, reason) VALUES (?1, ?2, ?3)",
                        rusqlite::params![website, now, r],
                    )?;
                    Ok(conn.last_insert_rowid())
                })
                .await
                .ok();
            if let Some(s) = sites.lock().unwrap().get_mut(&website) {
                s.open_incident = id;
            }
            tracing::warn!("monitor: {} ({}) is down: {reason}", m.name, m.url);
            notify(state, Alert { down: true, website: m.name.clone(), url: m.url.clone(), reason, duration_ms: None }).await;
        }
        Change::Up(id) => {
            let started: Option<i64> = state
                .db
                .run(move |conn| {
                    conn.execute("UPDATE incident SET ended_at = ?2 WHERE id = ?1", rusqlite::params![id, now])?;
                    Ok(conn.query_row("SELECT started_at FROM incident WHERE id = ?1", [id], |r| r.get(0)).ok())
                })
                .await
                .ok()
                .flatten();
            tracing::info!("monitor: {} ({}) is up again", m.name, m.url);
            notify(
                state,
                Alert {
                    down: false,
                    website: m.name.clone(),
                    url: m.url.clone(),
                    reason: describe(status),
                    duration_ms: started.map(|s| now - s),
                },
            )
            .await;
        }
    }
}

/// Deletes old raw uptime checks (the hourly rollup stays) and thins old PageSpeed runs.
fn prune(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    let now = now_ms();
    conn.execute("DELETE FROM uptime_check WHERE ts < ?1", [now - RAW_UPTIME_DAYS * 86_400_000])?;
    let cut = now - SPEED_DETAIL_DAYS * 86_400_000;
    conn.execute(
        "DELETE FROM pagespeed WHERE ts < ?1 AND (website_id, strategy, ts) NOT IN (
           SELECT website_id, strategy, max(ts) FROM pagespeed WHERE ts < ?1 GROUP BY website_id, strategy, ts / 86400000)",
        [cut],
    )?;
    Ok(())
}

// ---------------------------------------------------------------------------
// PageSpeed Insights
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct PsiResponse {
    #[serde(rename = "lighthouseResult")]
    lighthouse: Option<Lighthouse>,
    error: Option<PsiError>,
}
#[derive(Deserialize)]
struct PsiError {
    message: Option<String>,
}
#[derive(Deserialize)]
struct Lighthouse {
    categories: HashMap<String, Category>,
    audits: HashMap<String, Audit>,
}
#[derive(Deserialize)]
struct Category {
    score: Option<f64>,
}
#[derive(Deserialize)]
struct Audit {
    #[serde(rename = "numericValue")]
    numeric: Option<f64>,
}

pub struct SpeedResult {
    pub scores: [Option<f64>; 4],
    pub metrics: [Option<f64>; 5],
}

fn fetch_pagespeed(url: &str, strategy: &str, key: Option<&str>) -> Result<SpeedResult, String> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(120)))
        .http_status_as_error(false)
        .build()
        .into();
    let mut req = agent
        .get("https://www.googleapis.com/pagespeedonline/v5/runPagespeed")
        .query("url", url)
        .query("strategy", strategy);
    for c in ["performance", "accessibility", "best-practices", "seo"] {
        req = req.query("category", c);
    }
    if let Some(k) = key.filter(|k| !k.is_empty()) {
        req = req.query("key", k);
    }
    let mut resp = req.call().map_err(|e| format!("PageSpeed request failed: {e}"))?;
    let bytes = resp
        .body_mut()
        .with_config()
        .limit(30 * 1024 * 1024)
        .read_to_vec()
        .map_err(|e| format!("PageSpeed response could not be read: {e}"))?;
    parse_pagespeed(&bytes)
}

/// Extracts scores and key metrics; the rest of the (large) report is skipped while parsing.
fn parse_pagespeed(bytes: &[u8]) -> Result<SpeedResult, String> {
    let parsed: PsiResponse = serde_json::from_slice(bytes).map_err(|e| format!("Unexpected PageSpeed response: {e}"))?;
    if let Some(err) = parsed.error {
        return Err(err.message.unwrap_or_else(|| "PageSpeed API error".into()));
    }
    let lh = parsed.lighthouse.ok_or("PageSpeed returned no Lighthouse result")?;
    let score = |k: &str| lh.categories.get(k).and_then(|c| c.score).map(|s| (s * 100.0).round());
    let metric = |k: &str| lh.audits.get(k).and_then(|a| a.numeric);
    Ok(SpeedResult {
        scores: [score("performance"), score("accessibility"), score("best-practices"), score("seo")],
        metrics: [
            metric("first-contentful-paint"),
            metric("speed-index"),
            metric("largest-contentful-paint"),
            metric("total-blocking-time"),
            metric("cumulative-layout-shift"),
        ],
    })
}

async fn run_pagespeed(state: &AppState, m: &Monitor) {
    let key = state.db.run(|conn| Ok(db::get_kv(conn, "setting", KEY_PAGESPEED)?)).await.ok().flatten();
    let strategies: Vec<&str> = match m.strategy.as_str() {
        "both" => vec!["mobile", "desktop"],
        "desktop" => vec!["desktop"],
        _ => vec!["mobile"],
    };
    let mut error = None;
    for strategy in strategies {
        let (url, k, st) = (m.url.clone(), key.clone(), strategy.to_string());
        let result = tokio::task::spawn_blocking(move || fetch_pagespeed(&url, &st, k.as_deref()))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        match result {
            Ok(r) => {
                let (website, st) = (m.website, strategy.to_string());
                let _ = state
                    .db
                    .run(move |conn| {
                        conn.execute(
                            "INSERT OR REPLACE INTO pagespeed (website_id, ts, strategy, perf, a11y, bp, seo, fcp, si, lcp, tbt, cls)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                            rusqlite::params![
                                website, now_ms(), st, r.scores[0], r.scores[1], r.scores[2], r.scores[3],
                                r.metrics[0], r.metrics[1], r.metrics[2], r.metrics[3], r.metrics[4]
                            ],
                        )?;
                        Ok(())
                    })
                    .await;
            }
            Err(e) => {
                tracing::warn!("monitor: PageSpeed for {} failed: {e}", m.url);
                error = Some(e);
            }
        }
    }
    let website = m.website;
    let _ = state
        .db
        .run(move |conn| Ok(conn.execute("UPDATE monitor SET speed_error = ?2 WHERE website_id = ?1", rusqlite::params![website, error])?))
        .await;
}

// ---------------------------------------------------------------------------
// Alerts (webhook and e-mail)
// ---------------------------------------------------------------------------

pub struct Alert {
    pub down: bool,
    pub website: String,
    pub url: String,
    pub reason: String,
    pub duration_ms: Option<i64>,
}

impl Alert {
    fn text(&self) -> String {
        if self.down {
            format!("🔴 {} is down ({}): {}", self.website, self.url, self.reason)
        } else {
            let dur = self.duration_ms.map(|d| format!(" after {}", human_duration(d))).unwrap_or_default();
            format!("🟢 {} is up again ({}){dur}", self.website, self.url)
        }
    }
}

fn human_duration(ms: i64) -> String {
    let s = ms / 1000;
    if s < 120 {
        format!("{s} s")
    } else if s < 7200 {
        format!("{} min", s / 60)
    } else {
        format!("{:.1} h", s as f64 / 3600.0)
    }
}

#[derive(Default)]
pub struct AlertConfig {
    pub webhook: String,
    pub emails: Vec<String>,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_user: String,
    pub smtp_pass: String,
    pub smtp_from: String,
    pub smtp_security: String,
}

pub fn load_alert_config(conn: &rusqlite::Connection) -> rusqlite::Result<AlertConfig> {
    let get = |k: &str| db::get_kv(conn, "setting", k).map(|v| v.unwrap_or_default());
    let security = get(KEY_SMTP_SECURITY)?;
    let port = get(KEY_SMTP_PORT)?.parse().ok();
    Ok(AlertConfig {
        webhook: get(KEY_WEBHOOK)?,
        emails: get(KEY_EMAILS)?.split([',', ';', '\n', ' ']).map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect(),
        smtp_host: get(KEY_SMTP_HOST)?,
        smtp_port: port.unwrap_or(match security.as_str() {
            "tls" => 465,
            "none" => 25,
            _ => 587,
        }),
        smtp_user: get(KEY_SMTP_USER)?,
        smtp_pass: get(KEY_SMTP_PASS)?,
        smtp_from: get(KEY_SMTP_FROM)?,
        smtp_security: if security.is_empty() { "starttls".into() } else { security },
    })
}

/// Sends the alert to every configured channel. Returns the errors per channel.
pub async fn notify(state: &AppState, alert: Alert) -> Vec<String> {
    let cfg = match state.db.run(|conn| Ok(load_alert_config(conn)?)).await {
        Ok(c) => c,
        Err(e) => return vec![e.to_string()],
    };
    tokio::task::spawn_blocking(move || send_all(&cfg, &alert)).await.unwrap_or_else(|e| vec![e.to_string()])
}

fn send_all(cfg: &AlertConfig, alert: &Alert) -> Vec<String> {
    let mut errors = Vec::new();
    let text = alert.text();
    if !cfg.webhook.is_empty() {
        // `text` (Slack, Mattermost, ntfy-style), `content` (Discord) plus structured fields.
        let body = json!({
            "text": text,
            "content": text,
            "event": if alert.down { "down" } else { "up" },
            "website": alert.website,
            "url": alert.url,
            "reason": alert.reason,
            "durationMs": alert.duration_ms,
            "timestamp": crate::api::auth::iso(now_ms()),
        });
        let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(10))).build().into();
        if let Err(e) = agent
            .post(&cfg.webhook)
            .header("content-type", "application/json")
            .send(&serde_json::to_vec(&body).unwrap_or_default()[..]) {
            errors.push(format!("Webhook: {e}"));
        }
    }
    if !cfg.emails.is_empty() {
        if let Err(e) = send_mail(cfg, &text, alert) {
            errors.push(format!("E-mail: {e}"));
        }
    }
    for e in &errors {
        tracing::warn!("monitor: alert delivery failed: {e}");
    }
    errors
}

fn send_mail(cfg: &AlertConfig, subject: &str, alert: &Alert) -> Result<(), String> {
    use lettre::message::header::ContentType;
    use lettre::transport::smtp::authentication::Credentials;
    use lettre::{Message, SmtpTransport, Transport};

    if cfg.smtp_host.is_empty() {
        return Err("SMTP host is not configured".into());
    }
    let from = if cfg.smtp_from.is_empty() { cfg.smtp_user.clone() } else { cfg.smtp_from.clone() };
    let mut builder = Message::builder()
        .from(from.parse().map_err(|e| format!("invalid sender '{from}': {e}"))?)
        .subject(subject)
        .header(ContentType::TEXT_PLAIN);
    for to in &cfg.emails {
        builder = builder.to(to.parse().map_err(|e| format!("invalid recipient '{to}': {e}"))?);
    }
    let body = format!(
        "{subject}\n\nWebsite: {}\nURL: {}\nStatus: {}\n{}",
        alert.website,
        alert.url,
        alert.reason,
        alert.duration_ms.map(|d| format!("Downtime: {}\n", human_duration(d))).unwrap_or_default()
    );
    let email = builder.body(body).map_err(|e| e.to_string())?;
    let transport = match cfg.smtp_security.as_str() {
        "tls" => SmtpTransport::relay(&cfg.smtp_host).map_err(|e| e.to_string())?,
        "none" => SmtpTransport::builder_dangerous(&cfg.smtp_host),
        _ => SmtpTransport::starttls_relay(&cfg.smtp_host).map_err(|e| e.to_string())?,
    };
    let mut transport = transport.port(cfg.smtp_port).timeout(Some(Duration::from_secs(15)));
    if !cfg.smtp_user.is_empty() {
        transport = transport.credentials(Credentials::new(cfg.smtp_user.clone(), cfg.smtp_pass.clone()));
    }
    transport.build().send(&email).map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pagespeed_report() {
        let json = br#"{"lighthouseResult":{"categories":{"performance":{"score":0.93},"accessibility":{"score":1},
            "best-practices":{"score":0.96},"seo":{"score":0.9}},"audits":{"first-contentful-paint":{"numericValue":1200.5},
            "speed-index":{"numericValue":2100},"largest-contentful-paint":{"numericValue":2500},
            "total-blocking-time":{"numericValue":40},"cumulative-layout-shift":{"numericValue":0.02},
            "unused":{"details":{"items":[1,2,3]}}}},"loadingExperience":{"x":1}}"#;
        let r = parse_pagespeed(json).unwrap();
        assert_eq!(r.scores, [Some(93.0), Some(100.0), Some(96.0), Some(90.0)]);
        assert_eq!(r.metrics[0], Some(1200.5));
        assert_eq!(r.metrics[4], Some(0.02));
        let err = parse_pagespeed(br#"{"error":{"message":"API key not valid"}}"#).err().unwrap();
        assert_eq!(err, "API key not valid");
    }
}
