//! SQLite storage: schema, connection pool and custom SQL functions.
//!
//! Design notes:
//! * All analytics live on disk in a single SQLite file (WAL mode). Only a small,
//!   bounded page cache is kept in RAM per connection.
//! * Ingest goes through a single writer thread (see `ingest::writer`) that batches
//!   many events into one transaction, so the write path scales to thousands of
//!   events per second without lock contention.
//! * Reads use a small pool of connections on blocking threads.
//! * Website and session UUIDs are mapped to integer row ids so the event table and
//!   its indexes stay compact.

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use chrono::{Datelike, TimeZone, Timelike};
use chrono_tz::Tz;
use regex::Regex;
use rusqlite::functions::FunctionFlags;
use rusqlite::{Connection, OpenFlags};
use tokio::sync::Semaphore;

use crate::error::AppError;

const SCHEMA_VERSION: i64 = 19;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS user (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS website (
  id INTEGER PRIMARY KEY,
  website_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  domain TEXT,
  allowed_domains TEXT,
  share_id TEXT UNIQUE,
  user_id TEXT,
  reset_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS session (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  website_id INTEGER NOT NULL,
  browser TEXT,
  os TEXT,
  device TEXT,
  screen TEXT,
  language TEXT,
  country TEXT,
  region TEXT,
  city TEXT,
  distinct_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_website_created ON session(website_id, created_at);

CREATE TABLE IF NOT EXISTS website_event (
  id INTEGER PRIMARY KEY,
  website_id INTEGER NOT NULL,
  session_id INTEGER NOT NULL,
  visit_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  event_type INTEGER NOT NULL DEFAULT 1,
  url_path TEXT NOT NULL DEFAULT '',
  url_query TEXT,
  referrer_path TEXT,
  referrer_query TEXT,
  referrer_domain TEXT,
  page_title TEXT,
  hostname TEXT,
  event_name TEXT,
  tag TEXT,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_content TEXT,
  utm_term TEXT,
  gclid TEXT,
  fbclid TEXT,
  msclkid TEXT,
  ttclid TEXT,
  li_fat_id TEXT,
  twclid TEXT
);
CREATE INDEX IF NOT EXISTS website_event_website_created ON website_event(website_id, created_at);
CREATE INDEX IF NOT EXISTS website_event_session_created ON website_event(session_id, created_at);

CREATE TABLE IF NOT EXISTS event_data (
  id INTEGER PRIMARY KEY,
  website_id INTEGER NOT NULL,
  event_id INTEGER NOT NULL,
  data_key TEXT NOT NULL,
  string_value TEXT,
  number_value REAL,
  date_value INTEGER,
  data_type INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS event_data_event ON event_data(event_id);
CREATE INDEX IF NOT EXISTS event_data_website_created ON event_data(website_id, created_at);

CREATE TABLE IF NOT EXISTS session_data (
  id INTEGER PRIMARY KEY,
  website_id INTEGER NOT NULL,
  session_id INTEGER NOT NULL,
  data_key TEXT NOT NULL,
  string_value TEXT,
  number_value REAL,
  date_value INTEGER,
  data_type INTEGER NOT NULL,
  distinct_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(session_id, data_key)
);
CREATE INDEX IF NOT EXISTS session_data_website_created ON session_data(website_id, created_at);
"#;

/// Opens a connection with the pragmas and SQL functions every connection needs.
pub fn open(path: &Path, cache_kb: i64) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    conn.execute_batch(&format!(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = FILE;
         PRAGMA cache_size = -{cache_kb};
         PRAGMA foreign_keys = OFF;"
    ))?;
    register_functions(&conn)?;
    Ok(conn)
}

/// v2: discovered (pending) websites, key/value settings and import bookkeeping.
const SCHEMA_V2: &str = r#"
ALTER TABLE website ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS setting (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#;

/// v3: conversion goals.
const SCHEMA_V3: &str = r#"
CREATE TABLE IF NOT EXISTS goal (
  id INTEGER PRIMARY KEY,
  goal_id TEXT NOT NULL UNIQUE,
  website_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS goal_website ON goal(website_id);
"#;

/// v4: uptime and PageSpeed monitoring. Raw uptime checks are kept for a few days and
/// rolled up per hour; PageSpeed stores only scores and key metrics (no Lighthouse JSON).
const SCHEMA_V4: &str = r#"
CREATE TABLE IF NOT EXISTS monitor (
  website_id INTEGER PRIMARY KEY,
  url TEXT NOT NULL,
  uptime_on INTEGER NOT NULL DEFAULT 0,
  uptime_interval INTEGER NOT NULL DEFAULT 60,
  speed_on INTEGER NOT NULL DEFAULT 0,
  speed_interval INTEGER NOT NULL DEFAULT 86400,
  speed_strategy TEXT NOT NULL DEFAULT 'mobile',
  speed_error TEXT
);
CREATE TABLE IF NOT EXISTS uptime_check (
  website_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  status INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  PRIMARY KEY (website_id, ts)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS uptime_hour (
  website_id INTEGER NOT NULL,
  hour INTEGER NOT NULL,
  checks INTEGER NOT NULL,
  failures INTEGER NOT NULL,
  ms_sum INTEGER NOT NULL,
  ms_max INTEGER NOT NULL,
  PRIMARY KEY (website_id, hour)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS incident (
  id INTEGER PRIMARY KEY,
  website_id INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS incident_website ON incident(website_id, started_at);
CREATE TABLE IF NOT EXISTS pagespeed (
  website_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  strategy TEXT NOT NULL,
  perf REAL, a11y REAL, bp REAL, seo REAL,
  fcp REAL, si REAL, lcp REAL, tbt REAL, cls REAL,
  PRIMARY KEY (website_id, strategy, ts)
) WITHOUT ROWID;
"#;

/// Clears referrers that point at the tracked site itself (internal navigation).
/// v5: when a public share link was last opened by someone who was not logged in.
const SCHEMA_V5: &str = r#"
CREATE TABLE IF NOT EXISTS share_view (
  website_id INTEGER PRIMARY KEY,
  last_at INTEGER NOT NULL,
  views INTEGER NOT NULL DEFAULT 0
);
"#;

/// v6: which pages a public dashboard shows (comma list; NULL = all).
const SCHEMA_V6: &str = "ALTER TABLE website ADD COLUMN share_pages TEXT;";

/// v7: default theme ("light"/"dark") and language ("en"/"de") of a public dashboard;
/// NULL = dark theme / the visitor's browser language.
const SCHEMA_V7: &str = "ALTER TABLE website ADD COLUMN share_theme TEXT; ALTER TABLE website ADD COLUMN share_lang TEXT;";

/// v8: incident management. Incidents get a category and a note, and can be added by hand
/// (e.g. planned maintenance). Categories are editable; `planned` ones (maintenance, false
/// alarms ...) are not counted as unplanned downtime. Default names are English and are
/// translated in the UI until someone renames them.
/// v9: read-only access of users to websites (besides the owner) and an e-mail address
/// for invitations.
const SCHEMA_V9: &str = r#"
CREATE TABLE IF NOT EXISTS website_user (
  website_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (website_id, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS website_user_user ON website_user(user_id);
ALTER TABLE user ADD COLUMN email TEXT;
"#;

const SCHEMA_V8: &str = r#"
CREATE TABLE IF NOT EXISTS incident_category (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  planned INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);
ALTER TABLE incident ADD COLUMN category_id INTEGER;
ALTER TABLE incident ADD COLUMN note TEXT;
ALTER TABLE incident ADD COLUMN manual INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS incident_started ON incident(started_at);
INSERT INTO incident_category (name, color, planned, position) VALUES
  ('Planned maintenance', '#3c7f71', 1, 0),
  ('Security update', '#4f7cac', 1, 1),
  ('Technical fault', '#c2553d', 0, 2),
  ('Hosting / provider', '#c08a2e', 0, 3),
  ('False alarm', '#8a8f98', 1, 4);
"#;

/// v10: Google Search Console data, copied from Google by the nightly sync (see `search.rs`).
/// Positions are stored as Google reports them (average per row) and combined weighted
/// by impressions. Pages are stored as paths. Additive only: older versions ignore it.
const SCHEMA_V10: &str = r#"
CREATE TABLE IF NOT EXISTS gsc_site (
  website_id INTEGER PRIMARY KEY,
  property TEXT NOT NULL,
  synced_at INTEGER,
  attempted_at INTEGER,
  synced_until TEXT,
  inspected_at INTEGER,
  error TEXT
);
CREATE TABLE IF NOT EXISTS gsc_day (
  website_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  clicks INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  position REAL NOT NULL,
  PRIMARY KEY (website_id, date)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS gsc_query (
  website_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  query TEXT NOT NULL,
  page TEXT NOT NULL,
  clicks INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  position REAL NOT NULL,
  PRIMARY KEY (website_id, date, query, page)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS gsc_dim (
  website_id INTEGER NOT NULL,
  dim TEXT NOT NULL,
  date TEXT NOT NULL,
  value TEXT NOT NULL,
  clicks INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  position REAL NOT NULL,
  PRIMARY KEY (website_id, dim, date, value)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS gsc_index (
  website_id INTEGER NOT NULL,
  page TEXT NOT NULL,
  verdict TEXT NOT NULL,
  coverage TEXT,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (website_id, page)
) WITHOUT ROWID;
"#;

/// v11: SEO improvement actions & history (done / dismissed opportunities and manual changes)
/// with frozen 28-day before/after snapshots so results never drift with seasonality.
const SCHEMA_V11: &str = r#"
CREATE TABLE IF NOT EXISTS gsc_action (
  id INTEGER PRIMARY KEY,
  website_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'done',
  kind TEXT NOT NULL,
  query TEXT,
  page TEXT,
  note TEXT,
  acted_date TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  base_days INTEGER NOT NULL DEFAULT 0,
  base_clicks INTEGER NOT NULL DEFAULT 0,
  base_impressions INTEGER NOT NULL DEFAULT 0,
  base_position REAL NOT NULL DEFAULT 0,
  base_conversions INTEGER,
  after_frozen INTEGER NOT NULL DEFAULT 0,
  after_clicks INTEGER,
  after_impressions INTEGER,
  after_position REAL,
  after_conversions INTEGER
);
CREATE INDEX IF NOT EXISTS gsc_action_website ON gsc_action(website_id, acted_date DESC);
"#;

/// v12: configurable bot filter per website (`strict` | `balanced` | `off`), plus ingest
/// flags on `session` (`bot` for headless/webdriver clients, `engaged` for real scroll/touch/click/key interaction).
const SCHEMA_V12: &str = r#"
ALTER TABLE website ADD COLUMN bot_filter TEXT NOT NULL DEFAULT 'strict';
ALTER TABLE session ADD COLUMN bot INTEGER NOT NULL DEFAULT 0;
ALTER TABLE session ADD COLUMN engaged INTEGER NOT NULL DEFAULT 0;
"#;

/// v13: platform-wide monitoring defaults (`setting` table) with optional per-website overrides.
/// Existing rows that already differ from the initial defaults (60s / 86400s / 'mobile')
/// keep their custom override enabled so existing custom schedules do not silently change.
const SCHEMA_V13: &str = r#"
ALTER TABLE monitor ADD COLUMN custom_uptime INTEGER NOT NULL DEFAULT 0;
ALTER TABLE monitor ADD COLUMN custom_speed INTEGER NOT NULL DEFAULT 0;
UPDATE monitor SET custom_uptime = 1 WHERE uptime_interval != 60;
UPDATE monitor SET custom_speed = 1 WHERE speed_interval != 86400 OR speed_strategy != 'mobile';
"#;

/// v14: platform-wide bot filter default (`setting` table) with optional per-website override.
const SCHEMA_V14: &str = r#"
ALTER TABLE website ADD COLUMN custom_bot_filter INTEGER NOT NULL DEFAULT 0;
"#;

/// v15: monitor SSL status, share session privacy mode, and Bing Webmaster Tools tables.
const SCHEMA_V15: &str = r#"
ALTER TABLE monitor ADD COLUMN ssl_valid INTEGER;
ALTER TABLE monitor ADD COLUMN ssl_checked_at INTEGER;
ALTER TABLE website ADD COLUMN share_session_privacy INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS bing_site (
  website_id INTEGER PRIMARY KEY,
  site_url TEXT NOT NULL,
  synced_at INTEGER,
  data_until TEXT,
  error TEXT
);
CREATE TABLE IF NOT EXISTS bing_daily (
  website_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  clicks REAL NOT NULL,
  impressions REAL NOT NULL,
  PRIMARY KEY (website_id, date)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS bing_query (
  website_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  query TEXT NOT NULL,
  clicks REAL NOT NULL,
  impressions REAL NOT NULL,
  click_pos REAL NOT NULL,
  imp_pos REAL NOT NULL,
  PRIMARY KEY (website_id, date, query)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS bing_page (
  website_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  page TEXT NOT NULL,
  clicks REAL NOT NULL,
  impressions REAL NOT NULL,
  click_pos REAL NOT NULL,
  imp_pos REAL NOT NULL,
  PRIMARY KEY (website_id, date, page)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS bing_crawl (
  website_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  crawled_pages INTEGER NOT NULL DEFAULT 0,
  crawl_errors INTEGER NOT NULL DEFAULT 0,
  in_index INTEGER NOT NULL DEFAULT 0,
  in_links INTEGER NOT NULL DEFAULT 0,
  blocked_by_robots INTEGER NOT NULL DEFAULT 0,
  code_2xx INTEGER NOT NULL DEFAULT 0,
  code_3xx INTEGER NOT NULL DEFAULT 0,
  code_4xx INTEGER NOT NULL DEFAULT 0,
  code_5xx INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (website_id, date)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS bing_backlink (
  website_id INTEGER NOT NULL,
  domain TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (website_id, domain)
) WITHOUT ROWID;
"#;

/// v16: history of replaced/disabled public share links so admins can undo/restore them.
const SCHEMA_V16: &str = r#"
CREATE TABLE IF NOT EXISTS share_link_history (
  id INTEGER PRIMARY KEY,
  website_id INTEGER NOT NULL,
  share_id TEXT NOT NULL,
  replaced_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS share_link_history_website ON share_link_history(website_id, replaced_at DESC);
"#;

/// v17: per-website settings of the client report (logo, accent colour, sections, sources left out).
const SCHEMA_V17: &str = r#"
CREATE TABLE IF NOT EXISTS report_config (
  website_id INTEGER PRIMARY KEY,
  logo TEXT NOT NULL DEFAULT '',
  accent TEXT NOT NULL DEFAULT '',
  modules TEXT,
  exclude TEXT NOT NULL DEFAULT ''
);
"#;

/// v18: language, branding and name handling of the client report. The logo and accent of v17
/// are no longer used: both come from the website's favicon.
const SCHEMA_V18: &str = "ALTER TABLE report_config ADD COLUMN lang TEXT NOT NULL DEFAULT '';
ALTER TABLE report_config ADD COLUMN branded INTEGER NOT NULL DEFAULT 1;
ALTER TABLE report_config ADD COLUMN clean_name INTEGER NOT NULL DEFAULT 1;
ALTER TABLE report_config ADD COLUMN brand_colors INTEGER NOT NULL DEFAULT 1;";

const SCHEMA_V19: &str = "ALTER TABLE report_config ADD COLUMN trend_unit TEXT NOT NULL DEFAULT 'month';";

/// Live collection already drops them; Umami stored them, so imported data has them.
pub const CLEAR_SELF_REFERRERS: &str = r#"
UPDATE website_event SET referrer_domain = NULL
WHERE referrer_domain IS NOT NULL AND (
  (CASE WHEN referrer_domain LIKE 'www.%' THEN substr(referrer_domain, 5) ELSE referrer_domain END) =
  (CASE WHEN coalesce(hostname, '') != '' THEN (CASE WHEN hostname LIKE 'www.%' THEN substr(hostname, 5) ELSE hostname END)
        ELSE (SELECT CASE WHEN w.domain LIKE 'www.%' THEN substr(w.domain, 5) ELSE w.domain END
              FROM website w WHERE w.id = website_event.website_id) END)
);
"#;

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 1 {
        conn.execute_batch(SCHEMA)?;
    }
    if version < 2 {
        conn.execute_batch(SCHEMA_V2)?;
    }
    if version < 3 {
        conn.execute_batch(SCHEMA_V3)?;
        let n = conn.execute(CLEAR_SELF_REFERRERS, [])?;
        if n > 0 {
            tracing::info!("cleared {n} self-referrals (internal navigation)");
        }
    }
    if version < 4 {
        conn.execute_batch(SCHEMA_V4)?;
    }
    if version < 5 {
        conn.execute_batch(SCHEMA_V5)?;
    }
    if version < 6 {
        conn.execute_batch(SCHEMA_V6)?;
    }
    if version < 7 {
        conn.execute_batch(SCHEMA_V7)?;
    }
    if version < 8 {
        conn.execute_batch(SCHEMA_V8)?;
    }
    if version < 9 {
        conn.execute_batch(SCHEMA_V9)?;
    }
    if version < 10 {
        conn.execute_batch(SCHEMA_V10)?;
    }
    if version < 11 {
        conn.execute_batch(SCHEMA_V11)?;
    }
    if version < 12 {
        conn.execute_batch(SCHEMA_V12)?;
    }
    if version < 13 {
        conn.execute_batch(SCHEMA_V13)?;
    }
    if version < 14 {
        conn.execute_batch(SCHEMA_V14)?;
    }
    if version < 15 {
        conn.execute_batch(SCHEMA_V15)?;
    }
    if version < 16 {
        conn.execute_batch(SCHEMA_V16)?;
    }
    if version < 17 {
        conn.execute_batch(SCHEMA_V17)?;
    }
    if version < 18 {
        conn.execute_batch(SCHEMA_V18)?;
    }
    if version < 19 {
        conn.execute_batch(SCHEMA_V19)?;
    }
    if version < SCHEMA_VERSION {
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION}"))?;
    }
    Ok(())
}

pub fn get_kv(conn: &Connection, table: &str, key: &str) -> rusqlite::Result<Option<String>> {
    use rusqlite::OptionalExtension;
    conn.query_row(&format!("SELECT value FROM {table} WHERE key = ?1"), [key], |r| r.get(0)).optional()
}

pub fn set_kv(conn: &Connection, table: &str, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        &format!("INSERT INTO {table} (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value"),
        [key, value],
    )?;
    Ok(())
}

/// A tiny connection pool for the API side. Connections run on blocking threads.
#[derive(Clone)]
pub struct Db {
    inner: Arc<DbInner>,
}

struct DbInner {
    conns: Mutex<Vec<Connection>>,
    sem: Arc<Semaphore>,
    path: std::path::PathBuf,
    cache_kb: i64,
}

impl Db {
    pub fn new(path: &Path, size: usize, cache_kb: i64) -> rusqlite::Result<Self> {
        let mut conns = Vec::with_capacity(size);
        for _ in 0..size {
            conns.push(open(path, cache_kb)?);
        }
        Ok(Db {
            inner: Arc::new(DbInner {
                conns: Mutex::new(conns),
                sem: Arc::new(Semaphore::new(size)),
                path: path.to_path_buf(),
                cache_kb,
            }),
        })
    }

    /// Runs `f` with a pooled connection on a blocking thread.
    pub async fn run<T, F>(&self, f: F) -> Result<T, AppError>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T, AppError> + Send + 'static,
    {
        let _permit = self.inner.sem.clone().acquire_owned().await.map_err(|_| AppError::internal("pool closed"))?;
        let conn = self.inner.conns.lock().unwrap().pop();
        let mut conn = match conn {
            Some(c) => c,
            None => open(&self.inner.path, self.inner.cache_kb)?,
        };
        let joined = tokio::task::spawn_blocking(move || {
            let res = f(&mut conn);
            (res, conn)
        })
        .await;
        match joined {
            Ok((res, conn)) => {
                self.inner.conns.lock().unwrap().push(conn);
                res
            }
            Err(e) => {
                // Connection was lost with the panicking task; open a replacement.
                if let Ok(c) = open(&self.inner.path, self.inner.cache_kb) {
                    self.inner.conns.lock().unwrap().push(c);
                }
                Err(AppError::internal(format!("query task failed: {e}")))
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Custom SQL functions
// ---------------------------------------------------------------------------

thread_local! {
    static TZ_CACHE: RefCell<HashMap<(i64, u8, String), String>> = RefCell::new(HashMap::new());
    static WD_CACHE: RefCell<HashMap<(i64, String), String>> = RefCell::new(HashMap::new());
    static RE_CACHE: RefCell<HashMap<String, Option<Regex>>> = RefCell::new(HashMap::new());
}

pub fn parse_tz(tz: &str) -> Tz {
    tz.parse::<Tz>().unwrap_or(Tz::UTC)
}

fn unit_code(unit: &str) -> u8 {
    match unit {
        "minute" => 0,
        "hour" => 1,
        "day" => 2,
        "month" => 3,
        "year" => 4,
        "week" => 5,
        _ => 2,
    }
}

/// Formats a timestamp truncated to `unit` in local time of `tz`, using Umami's
/// output format (`YYYY-MM-DDTHH:MM:00Z`, local wall-clock time).
pub fn bucket_label(ms: i64, unit: u8, tz: &Tz) -> String {
    let dt = match tz.timestamp_millis_opt(ms).single() {
        Some(d) => d,
        None => return String::new(),
    };
    match unit {
        0 => format!("{:04}-{:02}-{:02}T{:02}:{:02}:00Z", dt.year(), dt.month(), dt.day(), dt.hour(), dt.minute()),
        1 => format!("{:04}-{:02}-{:02}T{:02}:00:00Z", dt.year(), dt.month(), dt.day(), dt.hour()),
        2 => format!("{:04}-{:02}-{:02}T00:00:00Z", dt.year(), dt.month(), dt.day()),
        3 => format!("{:04}-{:02}-01T00:00:00Z", dt.year(), dt.month()),
        // Weeks start on Monday and are labelled with that day.
        5 => {
            let monday = dt.date_naive() - chrono::Duration::days(dt.weekday().num_days_from_monday() as i64);
            format!("{:04}-{:02}-{:02}T00:00:00Z", monday.year(), monday.month(), monday.day())
        }
        _ => format!("{:04}-01-01T00:00:00Z", dt.year()),
    }
}

/// `localhost`, `app.localhost`, `172.17.0.12`, `127.0.0.1:3000`, `[::1]`.
fn is_local_host(domain: &str) -> bool {
    let d = domain.trim().to_ascii_lowercase();
    let host = match d.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or(""),
        None if d.matches(':').count() == 1 => d.split(':').next().unwrap_or(""),
        None => &d,
    };
    host == "localhost" || host.ends_with(".localhost") || host.parse::<std::net::IpAddr>().is_ok()
}

fn register_functions(conn: &Connection) -> rusqlite::Result<()> {
    let flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC;

    // tzb(created_at_ms, unit, timezone) -> bucket label
    conn.create_scalar_function("tzb", 3, flags, |ctx| {
        let ms: i64 = ctx.get(0)?;
        let unit: String = ctx.get(1)?;
        let tz: String = ctx.get(2)?;
        let code = unit_code(&unit);
        // Results only change at most once per minute, so cache per minute (or hour).
        let granularity = if code == 0 { 60_000 } else { 900_000 };
        let key = (ms.div_euclid(granularity), code, tz);
        TZ_CACHE.with(|c| {
            let mut c = c.borrow_mut();
            if let Some(v) = c.get(&key) {
                return Ok(v.clone());
            }
            if c.len() > 20_000 {
                c.clear();
            }
            let label = bucket_label(ms, code, &parse_tz(&key.2));
            c.insert(key, label.clone());
            Ok(label)
        })
    })?;

    // wdh(created_at_ms, timezone) -> "<weekday 0=Sun>:<HH>"
    conn.create_scalar_function("wdh", 2, flags, |ctx| {
        let ms: i64 = ctx.get(0)?;
        let tz: String = ctx.get(1)?;
        let key = (ms.div_euclid(900_000), tz);
        WD_CACHE.with(|c| {
            let mut c = c.borrow_mut();
            if let Some(v) = c.get(&key) {
                return Ok(v.clone());
            }
            if c.len() > 20_000 {
                c.clear();
            }
            let tzv = parse_tz(&key.1);
            let label = match tzv.timestamp_millis_opt(ms).single() {
                Some(dt) => format!("{}:{:02}", dt.weekday().num_days_from_sunday(), dt.hour()),
                None => String::new(),
            };
            c.insert(key, label.clone());
            Ok(label)
        })
    })?;

    // regexp(pattern, value) — enables the `REGEXP` operator (case-insensitive like Umami's ~*).
    conn.create_scalar_function("regexp", 2, flags, |ctx| {
        let pattern: String = ctx.get(0)?;
        let value: Option<String> = ctx.get(1)?;
        let Some(value) = value else { return Ok(false) };
        RE_CACHE.with(|c| {
            let mut c = c.borrow_mut();
            if c.len() > 256 {
                c.clear();
            }
            let re = c
                .entry(pattern.clone())
                .or_insert_with(|| Regex::new(&format!("(?i){pattern}")).ok());
            Ok(re.as_ref().map(|r| r.is_match(&value)).unwrap_or(false))
        })
    })?;

    // probe_path(url_path) — 1 when a path is a known vulnerability/CMS/config scanner probe.
    conn.create_scalar_function("probe_path", 1, flags, |ctx| {
        let path: Option<String> = ctx.get(0)?;
        Ok(i64::from(path.as_deref().is_some_and(is_probe_path)))
    })?;

    // is_404_event(event_name) — 1 for 404 / not-found tracking events.
    conn.create_scalar_function("is_404_event", 1, flags, |ctx| {
        let name: Option<String> = ctx.get(0)?;
        Ok(i64::from(name.as_deref().is_some_and(is_not_found_event)))
    })?;

    // local_host(domain) — 1 for bare IP addresses and localhost: development and server-internal calls.
    conn.create_scalar_function("local_host", 1, flags, |ctx| {
        let domain: Option<String> = ctx.get(0)?;
        Ok(i64::from(domain.as_deref().is_some_and(is_local_host)))
    })?;

    // suspicious_env(browser, os, device, screen) — 1 for headless/automated browser environments.
    conn.create_scalar_function("suspicious_env", 4, flags, |ctx| {
        let browser: Option<String> = ctx.get(0)?;
        let os: Option<String> = ctx.get(1)?;
        let device: Option<String> = ctx.get(2)?;
        let screen: Option<String> = ctx.get(3)?;
        Ok(i64::from(is_suspicious_env(
            browser.as_deref(),
            os.as_deref(),
            device.as_deref(),
            screen.as_deref(),
        )))
    })?;

    Ok(())
}

/// Vulnerability, dotfile and CMS scanner paths that real visitors never open.
pub fn is_probe_path(raw: &str) -> bool {
    let p = raw.split(['?', '#']).next().unwrap_or("").trim().to_ascii_lowercase();
    if p.is_empty() || p == "/" {
        return false;
    }
    const PREFIXES: &[&str] = &[
        "/.env", "/.git", "/.aws", "/.ssh", "/.htaccess", "/.htpasswd", "/.ds_store", "/.vscode", "/.idea",
        "/.docker", "/.svn", "/.hg", "/.npmrc", "/.yarnrc", "/wp-admin", "/wp-login", "/wp-includes", "/wp-content",
        "/wp-json", "/wp-config", "/wordpress", "/xmlrpc.php", "/phpmyadmin", "/pma/", "/myadmin", "/adminer",
        "/cgi-bin", "/actuator", "/vendor/", "/phpunit", "/_ignition", "/telescope", "/server-status", "/server-info",
        "/owa", "/autodiscover", "/ecp/", "/boaform", "/hnap1", "/solr/", "/jenkins", "/hudson", "/web.config",
        "/docker-compose", "/dockerfile", "/elmah.axd", "/trace.axd", "/filemanager", "/tinyfilemanager",
    ];
    if PREFIXES.iter().any(|pre| p.starts_with(pre)) {
        return true;
    }
    const SUFFIXES: &[&str] = &[
        "/.env", ".env.bak", ".env.local", ".env.prod", ".env.production", ".sql", ".sql.gz", ".bak", ".old",
        ".orig", ".ini", ".log", "wp-login.php", "xmlrpc.php", "wp-config.php", "config.php", "configuration.php",
        "phpinfo.php", "info.php", "shell.php", "eval-stdin.php", "setup.php", "install.php", "admin.php",
        "upload.php", "cmd.php", "alfa.php",
    ];
    SUFFIXES.iter().any(|suf| p.ends_with(suf))
}

pub fn is_not_found_event(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "404" | "not-found" | "not_found" | "page-not-found" | "page_not_found"
    )
}

pub fn is_suspicious_env(browser: Option<&str>, os: Option<&str>, device: Option<&str>, screen: Option<&str>) -> bool {
    let b = browser.unwrap_or("").trim();
    if b.is_empty() || matches!(b, "curl" | "phantomjs" | "searchbot" | "chromium-webview" | "beaker") {
        return true;
    }
    let d = device.unwrap_or("").trim();
    if !matches!(d, "mobile" | "tablet" | "laptop" | "desktop") {
        return true;
    }
    // Headless Chrome/Firefox in cloud containers almost always reports Linux desktop,
    // and scrapers frequently hardcode ancient Windows User-Agents.
    let os_str = os.unwrap_or("").trim();
    if os_str == "Linux" && matches!(d, "desktop" | "laptop") {
        return true;
    }
    if matches!(os_str, "Windows 7" | "Windows XP" | "Windows Vista" | "Windows 8" | "Windows 8.1") {
        return true;
    }
    let sc = screen.unwrap_or("").trim();
    sc.is_empty() || matches!(sc, "0x0" | "800x600" | "1024x768" | "1280x720" | "1280x800")
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
