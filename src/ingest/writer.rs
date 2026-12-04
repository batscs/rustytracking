//! Single writer thread. Every ingested event is sent through a bounded channel and
//! written in batches (one transaction per batch), which keeps SQLite fast and
//! avoids writer lock contention no matter how many requests arrive concurrently.

use std::num::NonZeroUsize;
use std::path::PathBuf;
use std::time::Instant;

use lru::LruCache;
use rusqlite::{Connection, OptionalExtension, params};
use tokio::sync::mpsc;

use super::{DataRow, EventRow, SessionRow, WriteOp};
use crate::db;

const MAX_BATCH: usize = 5000;
const CHANNEL_CAPACITY: usize = 100_000;
const SESSION_CACHE: usize = 50_000;

pub fn spawn(path: PathBuf, cache_kb: i64) -> rusqlite::Result<mpsc::Sender<WriteOp>> {
    let conn = db::open(&path, cache_kb)?;
    let (tx, mut rx) = mpsc::channel::<WriteOp>(CHANNEL_CAPACITY);

    std::thread::Builder::new()
        .name("db-writer".into())
        .spawn(move || {
            let mut sessions: LruCache<String, i64> = LruCache::new(NonZeroUsize::new(SESSION_CACHE).unwrap());
            while let Some(first) = rx.blocking_recv() {
                let mut batch = Vec::with_capacity(64);
                batch.push(first);
                while batch.len() < MAX_BATCH {
                    match rx.try_recv() {
                        Ok(op) => batch.push(op),
                        Err(_) => break,
                    }
                }
                let started = Instant::now();
                let n = batch.len();
                if let Err(e) = write_batch(&conn, &mut sessions, batch) {
                    tracing::error!("failed to write batch of {n} operations: {e}");
                    sessions.clear();
                } else if n > 500 {
                    tracing::debug!("wrote batch of {n} in {:?}", started.elapsed());
                }
            }
            tracing::info!("writer stopped");
        })
        .expect("spawn writer thread");

    Ok(tx)
}

fn write_batch(conn: &Connection, sessions: &mut LruCache<String, i64>, batch: Vec<WriteOp>) -> rusqlite::Result<()> {
    // Maintenance ops run outside the ingest transaction.
    let mut inserts = Vec::with_capacity(batch.len());
    for op in batch {
        match op {
            WriteOp::Purge { website, delete_website } => {
                flush(conn, sessions, std::mem::take(&mut inserts))?;
                purge_website(conn, website, delete_website)?;
                sessions.clear();
            }
            WriteOp::DeleteSession { session } => {
                flush(conn, sessions, std::mem::take(&mut inserts))?;
                delete_session(conn, session)?;
                sessions.clear();
            }
            WriteOp::Retention { before } => {
                flush(conn, sessions, std::mem::take(&mut inserts))?;
                retention(conn, before)?;
                sessions.clear();
            }
            other => inserts.push(other),
        }
    }
    flush(conn, sessions, inserts)
}

fn flush(conn: &Connection, sessions: &mut LruCache<String, i64>, ops: Vec<WriteOp>) -> rusqlite::Result<()> {
    if ops.is_empty() {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    {
        let mut ins_session = tx.prepare_cached(
            "INSERT INTO session (session_id, website_id, browser, os, device, screen, language, country, region, city, distinct_id, bot, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(session_id) DO NOTHING",
        )?;
        let mut sel_session = tx.prepare_cached("SELECT id FROM session WHERE session_id = ?1")?;
        let mut set_distinct = tx.prepare_cached(
            "UPDATE session SET distinct_id = ?2 WHERE id = ?1 AND coalesce(distinct_id, '') != ?2",
        )?;
        let mut set_bot = tx.prepare_cached("UPDATE session SET bot = 1 WHERE id = ?1 AND bot = 0")?;
        let mut set_engaged = tx.prepare_cached("UPDATE session SET engaged = 1 WHERE id = ?1 AND engaged = 0 AND bot = 0")?;
        let mut ins_event = tx.prepare_cached(
            "INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path, url_query,
               referrer_path, referrer_query, referrer_domain, page_title, hostname, event_name, tag,
               utm_source, utm_medium, utm_campaign, utm_content, utm_term,
               gclid, fbclid, msclkid, ttclid, li_fat_id, twclid)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)",
        )?;
        let mut ins_event_data = tx.prepare_cached(
            "INSERT INTO event_data (website_id, event_id, data_key, string_value, number_value, date_value, data_type, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )?;
        let mut ins_session_data = tx.prepare_cached(
            "INSERT INTO session_data (website_id, session_id, data_key, string_value, number_value, date_value, data_type, distinct_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(session_id, data_key) DO UPDATE SET string_value = excluded.string_value,
               number_value = excluded.number_value, date_value = excluded.date_value,
               data_type = excluded.data_type, distinct_id = excluded.distinct_id, created_at = excluded.created_at",
        )?;

        let mut session_id = |s: &SessionRow| -> rusqlite::Result<i64> {
            if let Some(id) = sessions.get(&s.uuid) {
                return Ok(*id);
            }
            let changed = ins_session.execute(params![
                s.uuid, s.website, s.browser, s.os, s.device, s.screen, s.language, s.country, s.region, s.city,
                s.distinct_id, i64::from(s.bot), s.created_at
            ])?;
            let id = if changed == 1 {
                tx.last_insert_rowid()
            } else {
                sel_session.query_row([&s.uuid], |r| r.get(0)).optional()?.unwrap_or(0)
            };
            sessions.put(s.uuid.clone(), id);
            Ok(id)
        };

        for op in ops {
            match op {
                WriteOp::Event { session, event, data } => {
                    let sid = session_id(&session)?;
                    if session.bot {
                        set_bot.execute(params![sid])?;
                    }
                    if let Some(d) = &session.distinct_id {
                        set_distinct.execute(params![sid, d])?;
                    }
                    insert_event(&mut ins_event, sid, &event)?;
                    if !data.is_empty() {
                        let eid = tx.last_insert_rowid();
                        for d in &data {
                            insert_data(&mut ins_event_data, event.website, eid, d, event.created_at)?;
                        }
                    }
                }
                WriteOp::Identify { session, data } => {
                    let sid = session_id(&session)?;
                    if session.bot {
                        set_bot.execute(params![sid])?;
                    }
                    if let Some(d) = &session.distinct_id {
                        set_distinct.execute(params![sid, d])?;
                    }
                    for d in &data {
                        ins_session_data.execute(params![
                            session.website, sid, d.key, d.string_value, d.number_value, d.date_value, d.data_type,
                            session.distinct_id, session.created_at
                        ])?;
                    }
                }
                WriteOp::Engage { session } => {
                    let sid = session_id(&session)?;
                    set_engaged.execute(params![sid])?;
                }
                WriteOp::Purge { .. } | WriteOp::DeleteSession { .. } | WriteOp::Retention { .. } => {}
            }
        }
    }
    tx.commit()
}

fn insert_event(stmt: &mut rusqlite::CachedStatement<'_>, sid: i64, e: &EventRow) -> rusqlite::Result<usize> {
    stmt.execute(params![
        e.website,
        sid,
        e.visit,
        e.created_at,
        e.event_type,
        e.url_path,
        e.url_query,
        e.referrer_path,
        e.referrer_query,
        e.referrer_domain,
        e.page_title,
        e.hostname,
        e.event_name,
        e.tag,
        e.utm[0],
        e.utm[1],
        e.utm[2],
        e.utm[3],
        e.utm[4],
        e.click_ids[0],
        e.click_ids[1],
        e.click_ids[2],
        e.click_ids[3],
        e.click_ids[4],
        e.click_ids[5],
    ])
}

fn insert_data(
    stmt: &mut rusqlite::CachedStatement<'_>,
    website: i64,
    event_id: i64,
    d: &DataRow,
    created_at: i64,
) -> rusqlite::Result<usize> {
    stmt.execute(params![website, event_id, d.key, d.string_value, d.number_value, d.date_value, d.data_type, created_at])
}

/// Deletes in chunks so very large websites do not create one gigantic transaction.
fn chunked(conn: &Connection, sql: &str, p: &[&dyn rusqlite::ToSql]) -> rusqlite::Result<usize> {
    let mut total = 0;
    loop {
        let n = conn.execute(sql, p)?;
        total += n;
        if n == 0 {
            return Ok(total);
        }
    }
}

fn purge_website(conn: &Connection, website: i64, delete_website: bool) -> rusqlite::Result<()> {
    let started = Instant::now();
    chunked(conn, "DELETE FROM event_data WHERE id IN (SELECT id FROM event_data WHERE website_id = ?1 LIMIT 20000)", &[&website])?;
    chunked(conn, "DELETE FROM session_data WHERE id IN (SELECT id FROM session_data WHERE website_id = ?1 LIMIT 20000)", &[&website])?;
    let events = chunked(
        conn,
        "DELETE FROM website_event WHERE id IN (SELECT id FROM website_event WHERE website_id = ?1 LIMIT 20000)",
        &[&website],
    )?;
    chunked(conn, "DELETE FROM session WHERE id IN (SELECT id FROM session WHERE website_id = ?1 LIMIT 20000)", &[&website])?;
    if delete_website {
        conn.execute("DELETE FROM website WHERE id = ?1", [website])?;
    }
    tracing::info!("purged website {website}: {events} events in {:?}", started.elapsed());
    Ok(())
}

fn delete_session(conn: &Connection, session: i64) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM event_data WHERE event_id IN (SELECT id FROM website_event WHERE session_id = ?1)", [session])?;
    let events = tx.execute("DELETE FROM website_event WHERE session_id = ?1", [session])?;
    tx.execute("DELETE FROM session_data WHERE session_id = ?1", [session])?;
    tx.execute("DELETE FROM session WHERE id = ?1", [session])?;
    tx.commit()?;
    tracing::info!("deleted session {session} with {events} events");
    Ok(())
}

fn retention(conn: &Connection, before: i64) -> rusqlite::Result<()> {
    let started = Instant::now();
    chunked(conn, "DELETE FROM event_data WHERE id IN (SELECT id FROM event_data WHERE created_at < ?1 LIMIT 20000)", &[&before])?;
    let events = chunked(
        conn,
        "DELETE FROM website_event WHERE id IN (SELECT id FROM website_event WHERE created_at < ?1 LIMIT 20000)",
        &[&before],
    )?;
    // Sessions without any remaining events.
    let sessions = chunked(
        conn,
        "DELETE FROM session WHERE id IN (
           SELECT s.id FROM session s WHERE s.created_at < ?1
             AND NOT EXISTS (SELECT 1 FROM website_event e WHERE e.session_id = s.id) LIMIT 20000)",
        &[&before],
    )?;
    conn.execute("DELETE FROM session_data WHERE session_id NOT IN (SELECT id FROM session)", [])?;
    if events > 0 {
        tracing::info!("retention: removed {events} events and {sessions} sessions in {:?}", started.elapsed());
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(PASSIVE);");
    }
    Ok(())
}
