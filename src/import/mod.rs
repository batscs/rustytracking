//! One-time migration from Umami.
//!
//! Reads a plain-text `pg_dump` of an Umami (v2/v3, PostgreSQL) database from a file or a
//! mounted folder (`*.sql` or `*.sql.gz`) and imports users, websites, sessions, events,
//! event data and session data. Website IDs are kept, so existing tracking snippets work
//! unchanged.
//!
//! The import runs in the background while the server is already accepting traffic. It
//! commits in small chunks (so live ingest is never blocked for long) and records its
//! progress in the `meta` table, so an interrupted import resumes where it stopped and a
//! finished dump is never imported twice.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read};
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::time::Instant;

use lru::LruCache;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::crypto::visit_int;
use crate::db::{self, get_kv, set_kv};
use crate::ingest::{opt_trunc, truncate};
use crate::state::AppState;

const CHUNK: u64 = 5000;

#[derive(Clone, Debug, Default, Serialize)]
pub struct ImportStatus {
    /// idle | running | done | error
    pub state: String,
    pub file: Option<String>,
    pub step: Option<String>,
    pub websites: u64,
    pub sessions: u64,
    pub events: u64,
    pub message: Option<String>,
}

type Row = Vec<Option<String>>;
type Cols = HashMap<String, usize>;

fn col<'a>(row: &'a Row, cols: &Cols, name: &str) -> Option<&'a str> {
    cols.get(name).and_then(|&i| row.get(i)).and_then(|v| v.as_deref()).filter(|v| !v.is_empty())
}

/// Finds dump files: the path itself, or `*.sql` / `*.sql.gz` files inside a folder.
pub fn find_dumps(path: &Path) -> Vec<PathBuf> {
    if path.is_file() {
        return vec![path.to_path_buf()];
    }
    let Ok(entries) = std::fs::read_dir(path) else { return vec![] };
    let mut files: Vec<PathBuf> = entries
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            let n = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_ascii_lowercase();
            p.is_file() && (n.ends_with(".sql") || n.ends_with(".sql.gz") || n.ends_with(".dump"))
        })
        .collect();
    files.sort();
    files
}

fn open_dump(path: &Path) -> io::Result<Box<dyn BufRead>> {
    let mut magic = [0u8; 5];
    let n = File::open(path)?.read(&mut magic)?;
    if n >= 5 && &magic == b"PGDMP" {
        return Err(io::Error::other(
            "this is a pg_dump custom-format archive; create a plain SQL dump instead (pg_dump without -Fc)",
        ));
    }
    let file = File::open(path)?;
    if n >= 2 && magic[0] == 0x1f && magic[1] == 0x8b {
        Ok(Box::new(BufReader::with_capacity(1 << 20, flate2::read::MultiGzDecoder::new(file))))
    } else {
        Ok(Box::new(BufReader::with_capacity(1 << 20, file)))
    }
}

/// Decodes a field of PostgreSQL's COPY text format.
fn unescape(field: &str) -> Option<String> {
    if field == "\\N" {
        return None;
    }
    if !field.contains('\\') {
        return Some(field.to_string());
    }
    let mut out = String::with_capacity(field.len());
    let mut chars = field.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('b') => out.push('\u{8}'),
            Some('f') => out.push('\u{c}'),
            Some('n') => out.push('\n'),
            Some('r') => out.push('\r'),
            Some('t') => out.push('\t'),
            Some('v') => out.push('\u{b}'),
            Some('x') => {
                let mut v = 0u32;
                for _ in 0..2 {
                    match chars.peek().and_then(|c| c.to_digit(16)) {
                        Some(d) => {
                            v = v * 16 + d;
                            chars.next();
                        }
                        None => break,
                    }
                }
                out.push(char::from_u32(v).unwrap_or('?'));
            }
            Some(d @ '0'..='7') => {
                let mut v = d.to_digit(8).unwrap();
                for _ in 0..2 {
                    match chars.peek().and_then(|c| c.to_digit(8)) {
                        Some(d) => {
                            v = v * 8 + d;
                            chars.next();
                        }
                        None => break,
                    }
                }
                out.push(char::from_u32(v).unwrap_or('?'));
            }
            Some(other) => out.push(other),
            None => out.push('\\'),
        }
    }
    Some(out)
}

/// `COPY public.website_event (a, b, c) FROM stdin;` -> ("website_event", {a:0, b:1, c:2})
fn parse_copy(line: &str) -> Option<(String, Cols)> {
    let rest = line.strip_prefix("COPY ")?;
    let (table, rest) = rest.split_once(' ')?;
    let table = table.rsplit('.').next()?.trim_matches('"').to_string();
    let cols = rest.split_once('(')?.1.split_once(')')?.0;
    let cols = cols.split(',').enumerate().map(|(i, c)| (c.trim().trim_matches('"').to_string(), i)).collect();
    Some((table, cols))
}

/// Streams every row of `table` from the dump. `f` gets the running row index (0-based).
fn each_row<F>(path: &Path, table: &str, mut f: F) -> Result<u64, String>
where
    F: FnMut(u64, &Cols, Row) -> Result<(), String>,
{
    let mut reader = open_dump(path).map_err(|e| e.to_string())?;
    let mut buf = Vec::with_capacity(4096);
    let mut current: Option<Cols> = None;
    let mut index = 0u64;
    let mut seen_copy = false;
    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf).map_err(|e| format!("read error: {e}"))?;
        if n == 0 {
            break;
        }
        while matches!(buf.last(), Some(b'\n' | b'\r')) {
            buf.pop();
        }
        match &current {
            None => {
                if buf.starts_with(b"COPY ") {
                    seen_copy = true;
                    let line = String::from_utf8_lossy(&buf);
                    if let Some((t, cols)) = parse_copy(&line) {
                        if t == table {
                            current = Some(cols);
                        } else {
                            current = Some(HashMap::new()); // skip mode
                        }
                    }
                }
            }
            Some(cols) => {
                if buf == b"\\." {
                    current = None;
                    continue;
                }
                if cols.is_empty() {
                    continue; // other table
                }
                let line = String::from_utf8_lossy(&buf);
                let row: Row = line.split('\t').map(unescape).collect();
                f(index, cols, row)?;
                index += 1;
            }
        }
    }
    if !seen_copy {
        return Err("no COPY data found — is this a plain pg_dump of the Umami database? (pg_dump --inserts is not supported)".into());
    }
    Ok(index)
}

fn parse_ts(s: Option<&str>) -> Option<i64> {
    let s = s?;
    chrono::DateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f%#z")
        .map(|d| d.timestamp_millis())
        .ok()
        .or_else(|| {
            chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f").ok().map(|d| d.and_utc().timestamp_millis())
        })
}

/// Commits every CHUNK rows and stores the progress, so the import can resume.
struct Progress<'c> {
    conn: &'c Connection,
    key: String,
    skip: u64,
    seen: u64,
    pending: u64,
}

impl<'c> Progress<'c> {
    fn start(conn: &'c Connection, base: &str, step: &str) -> rusqlite::Result<Self> {
        let key = format!("{base}:{step}");
        let skip = get_kv(conn, "meta", &key)?.and_then(|v| v.parse().ok()).unwrap_or(0);
        conn.execute_batch("BEGIN IMMEDIATE")?;
        Ok(Progress { conn, key, skip, seen: 0, pending: 0 })
    }

    /// Returns false if this row was already imported in an earlier run.
    fn should_process(&self, index: u64) -> bool {
        index >= self.skip
    }

    fn row_done(&mut self, index: u64) -> rusqlite::Result<()> {
        self.seen = index + 1;
        self.pending += 1;
        if self.pending >= CHUNK {
            self.commit()?;
            self.conn.execute_batch("BEGIN IMMEDIATE")?;
        }
        Ok(())
    }

    fn commit(&mut self) -> rusqlite::Result<()> {
        if self.seen > self.skip {
            set_kv(self.conn, "meta", &self.key, &self.seen.to_string())?;
        }
        self.conn.execute_batch("COMMIT")?;
        self.pending = 0;
        Ok(())
    }

    fn finish(mut self) -> rusqlite::Result<()> {
        self.commit()
    }
}

fn sql_err(e: rusqlite::Error) -> String {
    format!("database error: {e}")
}

struct Importer<'a> {
    conn: Connection,
    path: &'a Path,
    base: String,
    state: AppState,
}

impl Importer<'_> {
    fn status(&self, f: impl FnOnce(&mut ImportStatus)) {
        f(&mut self.state.import_status.lock().unwrap());
    }

    fn step(&self, step: &str) {
        tracing::info!("umami import: {step}");
        self.status(|s| s.step = Some(step.to_string()));
    }

    fn website_map(&self) -> Result<HashMap<String, i64>, String> {
        let mut stmt = self.conn.prepare("SELECT website_id, id FROM website WHERE deleted_at IS NULL").map_err(sql_err)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?.to_ascii_lowercase(), r.get::<_, i64>(1)?)))
            .map_err(sql_err)?
            .collect::<Result<HashMap<_, _>, _>>()
            .map_err(sql_err);
        rows
    }

    fn users(&self) -> Result<(), String> {
        self.step("users");
        let conn = &self.conn;
        let mut p = Progress::start(conn, &self.base, "user").map_err(sql_err)?;
        each_row(self.path, "user", |i, cols, row| {
            if !p.should_process(i) {
                return Ok(());
            }
            let (Some(uid), Some(username), Some(password)) =
                (col(&row, cols, "user_id"), col(&row, cols, "username"), col(&row, cols, "password"))
            else {
                return p.row_done(i).map_err(sql_err);
            };
            if col(&row, cols, "deleted_at").is_none() {
                let existing: Option<String> = conn
                    .query_row("SELECT user_id FROM user WHERE username = ?1", [username], |r| r.get(0))
                    .optional()
                    .map_err(sql_err)?;
                let local = match existing {
                    Some(id) => id,
                    None => {
                        let role = if col(&row, cols, "role") == Some("admin") { "admin" } else { "user" };
                        let created = parse_ts(col(&row, cols, "created_at")).unwrap_or_else(db::now_ms);
                        conn.execute(
                            "INSERT OR IGNORE INTO user (user_id, username, password, role, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                            params![uid, username, password, role, created],
                        )
                        .map_err(sql_err)?;
                        uid.to_string()
                    }
                };
                set_kv(conn, "meta", &format!("umami_user:{uid}"), &local).map_err(sql_err)?;
            }
            p.row_done(i).map_err(sql_err)
        })?;
        p.finish().map_err(sql_err)
    }

    fn websites(&self) -> Result<(), String> {
        self.step("websites");
        let conn = &self.conn;
        let mut p = Progress::start(conn, &self.base, "website").map_err(sql_err)?;
        let mut count = 0;
        each_row(self.path, "website", |i, cols, row| {
            if !p.should_process(i) {
                return Ok(());
            }
            if let (Some(id), None) = (col(&row, cols, "website_id"), col(&row, cols, "deleted_at")) {
                let id = id.to_ascii_lowercase();
                let name = truncate(col(&row, cols, "name").unwrap_or("Imported website"), 100);
                let domain = opt_trunc(col(&row, cols, "domain"), 500);
                let created = parse_ts(col(&row, cols, "created_at")).unwrap_or_else(db::now_ms);
                let owner = col(&row, cols, "user_id").or(col(&row, cols, "created_by"));
                let owner: Option<String> = match owner {
                    Some(o) => get_kv(conn, "meta", &format!("umami_user:{o}")).map_err(sql_err)?,
                    None => None,
                };
                let existing: Option<i64> = conn
                    .query_row("SELECT id FROM website WHERE website_id = ?1", [&id], |r| r.get(0))
                    .optional()
                    .map_err(sql_err)?;
                match existing {
                    // Discovered/pending or created by hand: adopt Umami's name and approve it.
                    Some(local) => {
                        conn.execute(
                            "UPDATE website SET name = ?2, domain = coalesce(domain, ?3), pending = 0, deleted_at = NULL,
                               user_id = coalesce(user_id, ?4), created_at = min(created_at, ?5) WHERE id = ?1",
                            params![local, name, domain, owner, created],
                        )
                        .map_err(sql_err)?;
                    }
                    None => {
                        conn.execute(
                            "INSERT INTO website (website_id, name, domain, user_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                            params![id, name, domain, owner, created],
                        )
                        .map_err(sql_err)?;
                    }
                }
                count += 1;
            }
            p.row_done(i).map_err(sql_err)
        })?;
        p.finish().map_err(sql_err)?;
        self.status(|s| s.websites += count);
        Ok(())
    }

    /// Remembers which events have event data, so only those need an id mapping.
    fn needed_events(&self) -> Result<(), String> {
        self.step("scanning event data");
        let conn = &self.conn;
        let mut p = Progress::start(conn, &self.base, "needed").map_err(sql_err)?;
        let mut stmt = conn.prepare("INSERT OR IGNORE INTO _umami_needed (uuid) VALUES (?1)").map_err(sql_err)?;
        each_row(self.path, "event_data", |i, cols, row| {
            if !p.should_process(i) {
                return Ok(());
            }
            if let Some(id) = col(&row, cols, "website_event_id") {
                stmt.execute([id]).map_err(sql_err)?;
            }
            p.row_done(i).map_err(sql_err)
        })?;
        drop(stmt);
        p.finish().map_err(sql_err)
    }

    fn sessions(&self, websites: &HashMap<String, i64>) -> Result<(), String> {
        self.step("sessions");
        let conn = &self.conn;
        let mut p = Progress::start(conn, &self.base, "session").map_err(sql_err)?;
        let mut stmt = conn
            .prepare(
                "INSERT INTO session (session_id, website_id, browser, os, device, screen, language, country, region, city, distinct_id, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12) ON CONFLICT(session_id) DO NOTHING",
            )
            .map_err(sql_err)?;
        let mut count = 0u64;
        each_row(self.path, "session", |i, cols, row| {
            if !p.should_process(i) {
                return Ok(());
            }
            let website = col(&row, cols, "website_id").and_then(|w| websites.get(&w.to_ascii_lowercase()));
            if let (Some(sid), Some(website)) = (col(&row, cols, "session_id"), website) {
                stmt.execute(params![
                    sid,
                    website,
                    opt_trunc(col(&row, cols, "browser"), 20),
                    opt_trunc(col(&row, cols, "os"), 20),
                    opt_trunc(col(&row, cols, "device"), 20),
                    opt_trunc(col(&row, cols, "screen"), 11),
                    opt_trunc(col(&row, cols, "language"), 35),
                    opt_trunc(col(&row, cols, "country"), 2),
                    opt_trunc(col(&row, cols, "region"), 20),
                    opt_trunc(col(&row, cols, "city"), 50),
                    opt_trunc(col(&row, cols, "distinct_id"), 50),
                    parse_ts(col(&row, cols, "created_at")).unwrap_or(0),
                ])
                .map_err(sql_err)?;
                count += 1;
                if count % 50_000 == 0 {
                    self.status(|s| s.sessions = count);
                }
            }
            p.row_done(i).map_err(sql_err)
        })?;
        drop(stmt);
        p.finish().map_err(sql_err)?;
        self.status(|s| s.sessions = count);
        Ok(())
    }

    fn events(&self, websites: &HashMap<String, i64>) -> Result<(), String> {
        self.step("events");
        let conn = &self.conn;
        let any_needed: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM _umami_needed)", [], |r| r.get(0)).map_err(sql_err)?;
        let mut p = Progress::start(conn, &self.base, "website_event").map_err(sql_err)?;
        let mut ins = conn
            .prepare(
                "INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path, url_query,
                   referrer_path, referrer_query, referrer_domain, page_title, hostname, event_name, tag,
                   utm_source, utm_medium, utm_campaign, utm_content, utm_term, gclid, fbclid, msclkid, ttclid, li_fat_id, twclid)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)",
            )
            .map_err(sql_err)?;
        let mut sel_session = conn.prepare("SELECT id FROM session WHERE session_id = ?1").map_err(sql_err)?;
        let mut is_needed = conn.prepare("SELECT 1 FROM _umami_needed WHERE uuid = ?1").map_err(sql_err)?;
        let mut map = conn.prepare("INSERT OR REPLACE INTO _umami_event_map (uuid, id) VALUES (?1, ?2)").map_err(sql_err)?;
        let mut sessions: LruCache<String, Option<i64>> = LruCache::new(NonZeroUsize::new(100_000).unwrap());
        let mut count = 0u64;
        let started = Instant::now();

        each_row(self.path, "website_event", |i, cols, row| {
            if !p.should_process(i) {
                return Ok(());
            }
            let event_type: i64 = col(&row, cols, "event_type").and_then(|t| t.parse().ok()).unwrap_or(1);
            let website = col(&row, cols, "website_id").and_then(|w| websites.get(&w.to_ascii_lowercase()));
            let sid = col(&row, cols, "session_id");
            // Only page views and custom events; performance, link and pixel events are not supported.
            if let (true, Some(website), Some(sid)) = (event_type == 1 || event_type == 2, website, sid) {
                let local_session = match sessions.get(sid) {
                    Some(v) => *v,
                    None => {
                        let v: Option<i64> = sel_session.query_row([sid], |r| r.get(0)).optional().map_err(sql_err)?;
                        sessions.put(sid.to_string(), v);
                        v
                    }
                };
                if let Some(local_session) = local_session {
                    let visit = col(&row, cols, "visit_id")
                        .and_then(|v| uuid::Uuid::parse_str(v).ok())
                        .map(|u| visit_int(&u))
                        .unwrap_or(0);
                    let s = |name: &str, max: usize| opt_trunc(col(&row, cols, name), max);
                    ins.execute(params![
                        website,
                        local_session,
                        visit,
                        parse_ts(col(&row, cols, "created_at")).unwrap_or(0),
                        event_type,
                        col(&row, cols, "url_path").map(|v| truncate(v, 500)).unwrap_or_default(),
                        s("url_query", 500),
                        s("referrer_path", 500),
                        s("referrer_query", 500),
                        s("referrer_domain", 500),
                        s("page_title", 500),
                        s("hostname", 100),
                        s("event_name", 50),
                        s("tag", 50),
                        s("utm_source", 255),
                        s("utm_medium", 255),
                        s("utm_campaign", 255),
                        s("utm_content", 255),
                        s("utm_term", 255),
                        s("gclid", 255),
                        s("fbclid", 255),
                        s("msclkid", 255),
                        s("ttclid", 255),
                        s("li_fat_id", 255),
                        s("twclid", 255),
                    ])
                    .map_err(sql_err)?;
                    if any_needed {
                        if let Some(eid) = col(&row, cols, "event_id") {
                            if is_needed.exists([eid]).map_err(sql_err)? {
                                map.execute(params![eid, conn.last_insert_rowid()]).map_err(sql_err)?;
                            }
                        }
                    }
                    count += 1;
                    if count % 50_000 == 0 {
                        let rate = count as f64 / started.elapsed().as_secs_f64().max(0.001);
                        self.status(|s| s.events = count);
                        tracing::info!("umami import: {count} events ({rate:.0}/s)");
                    }
                }
            }
            p.row_done(i).map_err(sql_err)
        })?;
        drop((ins, sel_session, is_needed, map));
        p.finish().map_err(sql_err)?;
        // Umami keeps internal navigation as a referrer; drop it like live collection does.
        conn.execute(crate::db::CLEAR_SELF_REFERRERS, []).map_err(sql_err)?;
        self.status(|s| s.events = count);
        Ok(())
    }

    fn event_data(&self, websites: &HashMap<String, i64>) -> Result<(), String> {
        self.step("event data");
        let conn = &self.conn;
        let mut p = Progress::start(conn, &self.base, "event_data").map_err(sql_err)?;
        let mut sel = conn.prepare("SELECT id FROM _umami_event_map WHERE uuid = ?1").map_err(sql_err)?;
        let mut ins = conn
            .prepare(
                "INSERT INTO event_data (website_id, event_id, data_key, string_value, number_value, date_value, data_type, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )
            .map_err(sql_err)?;
        each_row(self.path, "event_data", |i, cols, row| {
            if !p.should_process(i) {
                return Ok(());
            }
            let website = col(&row, cols, "website_id").and_then(|w| websites.get(&w.to_ascii_lowercase()));
            if let (Some(website), Some(eid), Some(key)) = (website, col(&row, cols, "website_event_id"), col(&row, cols, "data_key")) {
                if let Some(local) = sel.query_row([eid], |r| r.get::<_, i64>(0)).optional().map_err(sql_err)? {
                    insert_data(&mut ins, website, local, key, &row, cols)?;
                }
            }
            p.row_done(i).map_err(sql_err)
        })?;
        drop((sel, ins));
        p.finish().map_err(sql_err)
    }

    fn session_data(&self, websites: &HashMap<String, i64>) -> Result<(), String> {
        self.step("session data");
        let conn = &self.conn;
        let mut p = Progress::start(conn, &self.base, "session_data").map_err(sql_err)?;
        let mut sel = conn.prepare("SELECT id FROM session WHERE session_id = ?1").map_err(sql_err)?;
        let mut ins = conn
            .prepare(
                "INSERT INTO session_data (website_id, session_id, data_key, string_value, number_value, date_value, data_type, distinct_id, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(session_id, data_key) DO UPDATE SET string_value = excluded.string_value,
                   number_value = excluded.number_value, date_value = excluded.date_value, data_type = excluded.data_type",
            )
            .map_err(sql_err)?;
        each_row(self.path, "session_data", |i, cols, row| {
            if !p.should_process(i) {
                return Ok(());
            }
            let website = col(&row, cols, "website_id").and_then(|w| websites.get(&w.to_ascii_lowercase()));
            if let (Some(website), Some(sid), Some(key)) = (website, col(&row, cols, "session_id"), col(&row, cols, "data_key")) {
                if let Some(local) = sel.query_row([sid], |r| r.get::<_, i64>(0)).optional().map_err(sql_err)? {
                    ins.execute(params![
                        website,
                        local,
                        truncate(key, 500),
                        string_value(&row, cols),
                        col(&row, cols, "number_value").and_then(|v| v.parse::<f64>().ok()),
                        parse_ts(col(&row, cols, "date_value")),
                        col(&row, cols, "data_type").and_then(|v| v.parse::<i64>().ok()).unwrap_or(1),
                        opt_trunc(col(&row, cols, "distinct_id"), 50),
                        parse_ts(col(&row, cols, "created_at")).unwrap_or(0),
                    ])
                    .map_err(sql_err)?;
                }
            }
            p.row_done(i).map_err(sql_err)
        })?;
        drop((sel, ins));
        p.finish().map_err(sql_err)
    }

    fn run(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS _umami_needed (uuid TEXT PRIMARY KEY) WITHOUT ROWID;
                 CREATE TABLE IF NOT EXISTS _umami_event_map (uuid TEXT PRIMARY KEY, id INTEGER NOT NULL) WITHOUT ROWID;",
            )
            .map_err(sql_err)?;
        self.users()?;
        self.websites()?;
        let websites = self.website_map()?;
        self.needed_events()?;
        self.sessions(&websites)?;
        self.events(&websites)?;
        self.event_data(&websites)?;
        self.session_data(&websites)?;
        self.conn
            .execute_batch("DROP TABLE IF EXISTS _umami_needed; DROP TABLE IF EXISTS _umami_event_map;")
            .map_err(sql_err)?;
        Ok(())
    }
}

fn string_value(row: &Row, cols: &Cols) -> Option<String> {
    // Umami stores numbers as "12.0000" in string_value; trim like Umami does when reading.
    col(row, cols, "string_value").map(|v| truncate(v.strip_suffix(".0000").unwrap_or(v), 500))
}

fn insert_data(
    ins: &mut rusqlite::Statement<'_>,
    website: &i64,
    event: i64,
    key: &str,
    row: &Row,
    cols: &Cols,
) -> Result<(), String> {
    ins.execute(params![
        website,
        event,
        truncate(key, 500),
        string_value(row, cols),
        col(row, cols, "number_value").and_then(|v| v.parse::<f64>().ok()),
        parse_ts(col(row, cols, "date_value")),
        col(row, cols, "data_type").and_then(|v| v.parse::<i64>().ok()).unwrap_or(1),
        parse_ts(col(row, cols, "created_at")).unwrap_or(0),
    ])
    .map_err(sql_err)?;
    Ok(())
}

fn dump_key(path: &Path) -> String {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("dump");
    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    format!("umami_import:{name}:{size}")
}

/// Starts the import in a background thread if dump files are present.
pub fn spawn(state: AppState, path: PathBuf, cache_kb: i64) {
    let files = find_dumps(&path);
    if files.is_empty() {
        return;
    }
    let handle = tokio::runtime::Handle::current();
    std::thread::Builder::new()
        .name("umami-import".into())
        .spawn(move || {
            for file in files {
                let base = dump_key(&file);
                let conn = match db::open(&state.config.db_path, cache_kb) {
                    Ok(c) => c,
                    Err(e) => {
                        tracing::error!("umami import: cannot open database: {e}");
                        return;
                    }
                };
                if get_kv(&conn, "meta", &format!("{base}:done")).ok().flatten().is_some() {
                    tracing::info!("umami import: {} was already imported, skipping", file.display());
                    let mut s = state.import_status.lock().unwrap();
                    if s.state.is_empty() || s.state == "idle" {
                        *s = ImportStatus {
                            state: "done".into(),
                            file: Some(file.display().to_string()),
                            message: Some("Already imported earlier.".into()),
                            ..Default::default()
                        };
                    }
                    continue;
                }
                tracing::info!("umami import: starting {}", file.display());
                *state.import_status.lock().unwrap() = ImportStatus {
                    state: "running".into(),
                    file: Some(file.display().to_string()),
                    ..Default::default()
                };
                let started = Instant::now();
                let importer = Importer { conn, path: &file, base: base.clone(), state: state.clone() };
                let result = importer.run();
                // Make the imported websites visible right away.
                let _ = handle.block_on(state.reload_websites());
                let mut s = state.import_status.lock().unwrap();
                match result {
                    Ok(()) => {
                        let _ = set_kv(&importer.conn, "meta", &format!("{base}:done"), &db::now_ms().to_string());
                        s.state = "done".into();
                        s.step = None;
                        s.message = Some(format!("Finished in {:.0?}.", started.elapsed()));
                        tracing::info!(
                            "umami import: done — {} websites, {} sessions, {} events in {:?}",
                            s.websites,
                            s.sessions,
                            s.events,
                            started.elapsed()
                        );
                    }
                    Err(e) => {
                        let _ = importer.conn.execute_batch("ROLLBACK");
                        tracing::error!("umami import of {} failed: {e}", file.display());
                        s.state = "error".into();
                        s.message = Some(e);
                    }
                }
            }
        })
        .expect("spawn import thread");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copy_header() {
        let (t, c) = parse_copy("COPY public.\"user\" (user_id, username, \"password\") FROM stdin;").unwrap();
        assert_eq!(t, "user");
        assert_eq!(c["password"], 2);
    }

    #[test]
    fn escapes() {
        assert_eq!(unescape("\\N"), None);
        assert_eq!(unescape("a\\tb\\\\c\\nd").unwrap(), "a\tb\\c\nd");
        assert_eq!(unescape("plain").unwrap(), "plain");
    }

    #[test]
    fn timestamps() {
        assert_eq!(parse_ts(Some("2024-05-01 12:00:00+00")), Some(1714564800000));
        assert_eq!(parse_ts(Some("2024-05-01 12:00:00.5+02")), Some(1714557600500));
        assert_eq!(parse_ts(Some("2024-05-01 12:00:00")), Some(1714564800000));
    }
}
