//! User journeys: the sequence of pages and events within a visit.
//!
//! Events are streamed in (session, visit, time) order and each visit is reduced to at
//! most `steps` tokens before it is counted, so memory is bounded by the number of
//! distinct journeys, not by the number of events.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::{Path, Query, State};
use rusqlite::params_from_iter;
use serde_json::{Value, json};

use super::auth::AuthUser;
use super::filters::Filters;
use super::websites::website_for;
use crate::error::ApiResult;
use crate::state::AppState;

type Q = Query<HashMap<String, String>>;

/// "p:/path" for a page view, "e:name" for a custom event.
fn token(event_type: i64, path: &str, name: Option<&str>) -> String {
    match (event_type, name) {
        (2, Some(n)) if !n.is_empty() => format!("e:{n}"),
        _ => format!("p:{path}"),
    }
}

fn token_json(t: &str) -> Value {
    let (kind, value) = t.split_at(2);
    json!({ "type": if kind == "e:" { "event" } else { "page" }, "value": value })
}

struct Journey {
    steps: usize,
    contains: Option<String>,
    anchor_end: bool,
}

impl Journey {
    /// Reduces a visit to the part that is shown, or None if it does not qualify.
    fn cut(&self, mut seq: Vec<String>) -> Option<Vec<String>> {
        seq.dedup();
        if seq.is_empty() {
            return None;
        }
        match &self.contains {
            None => {
                seq.truncate(self.steps);
                Some(seq)
            }
            Some(t) => {
                let pos = seq.iter().position(|s| s == t)?;
                if self.anchor_end {
                    let from = (pos + 1).saturating_sub(self.steps);
                    Some(seq[from..=pos].to_vec())
                } else {
                    Some(seq[pos..].iter().take(self.steps).cloned().collect())
                }
            }
        }
    }
}

pub async fn journeys(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), true)?;
    let steps = q.get("steps").and_then(|v| v.parse().ok()).unwrap_or(5usize).clamp(2, 8);
    let contains = q.get("contains").filter(|c| c.starts_with("p:") || c.starts_with("e:")).filter(|c| c.len() > 2).cloned();
    let anchor_end = q.get("anchor").map(String::as_str) == Some("end");
    // Optional "through" filter from clicking a node: "<column>|<token>".
    let through = q.get("through").and_then(|t| {
        let (i, tok) = t.split_once('|')?;
        Some((i.parse::<usize>().ok()?, tok.to_string()))
    });
    let wid = website.id;
    let j = Journey { steps, contains, anchor_end };

    let out = state
        .db
        .run(move |conn| {
            // Visits that match the dashboard filters (referrer, UTM, country, event, ...).
            let allowed: Option<HashSet<(i64, i64)>> = if f.conds.is_empty() {
                None
            } else {
                let mut params = Vec::new();
                let from = f.from_where(wid, false, "", &mut params);
                let mut stmt = conn.prepare(&format!("SELECT DISTINCT e.session_id, e.visit_id {from}"))?;
                let rows = stmt.query_map(params_from_iter(params.iter()), |r| Ok((r.get(0)?, r.get(1)?)))?;
                Some(rows.collect::<Result<_, _>>()?)
            };

            let mut counts: HashMap<Vec<String>, i64> = HashMap::new();
            let mut visits = 0i64;
            {
                let mut stmt = conn.prepare(
                    "SELECT session_id, visit_id, event_type, url_path, event_name FROM website_event
                     WHERE website_id = ?1 AND created_at BETWEEN ?2 AND ?3 ORDER BY session_id, visit_id, created_at",
                )?;
                let mut rows = stmt.query(rusqlite::params![wid, f.start, f.end])?;
                let mut current: Option<(i64, i64)> = None;
                let mut seq: Vec<String> = Vec::new();
                let mut flush = |key: Option<(i64, i64)>, seq: &mut Vec<String>| {
                    if let Some(k) = key
                        && allowed.as_ref().is_none_or(|a| a.contains(&k))
                        && let Some(cut) = j.cut(std::mem::take(seq))
                    {
                        visits += 1;
                        *counts.entry(cut).or_default() += 1;
                    }
                    seq.clear();
                };
                while let Some(r) = rows.next()? {
                    let key = (r.get::<_, i64>(0)?, r.get::<_, i64>(1)?);
                    if current != Some(key) {
                        flush(current, &mut seq);
                        current = Some(key);
                    }
                    // Long visits only need enough steps to find the anchor; cap to bound memory.
                    if seq.len() < 500 {
                        let path: String = r.get(3)?;
                        let name: Option<String> = r.get(4)?;
                        seq.push(token(r.get(2)?, &path, name.as_deref()));
                    }
                }
                flush(current, &mut seq);
            }

            // Column index of a token within a journey (right-aligned when anchored at the end).
            let col = |seq: &Vec<String>, i: usize| if j.anchor_end { steps - seq.len() + i } else { i };
            if let Some((c, tok)) = &through {
                counts.retain(|seq, _| seq.iter().enumerate().any(|(i, s)| col(seq, i) == *c && s == tok));
            }
            let shown: i64 = counts.values().sum();

            let mut columns: Vec<HashMap<&str, i64>> = vec![HashMap::new(); steps];
            for (seq, n) in &counts {
                for (i, s) in seq.iter().enumerate() {
                    *columns[col(seq, i)].entry(s.as_str()).or_default() += n;
                }
            }
            let columns: Vec<Value> = columns
                .into_iter()
                .map(|c| {
                    let total: i64 = c.values().sum();
                    let mut v: Vec<(&str, i64)> = c.into_iter().collect();
                    v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
                    let other: i64 = v.iter().skip(8).map(|x| x.1).sum();
                    json!({
                        "total": total,
                        "other": other,
                        "nodes": v.iter().take(8).map(|(t, n)| { let mut o = token_json(t); o["key"] = json!(t); o["count"] = json!(n); o }).collect::<Vec<_>>(),
                    })
                })
                .collect();

            let mut paths: Vec<(Vec<String>, i64)> = counts.into_iter().collect();
            paths.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.len().cmp(&b.0.len())));
            let paths: Vec<Value> = paths
                .into_iter()
                .take(30)
                .map(|(seq, n)| json!({ "steps": seq.iter().map(|s| token_json(s)).collect::<Vec<_>>(), "count": n }))
                .collect();

            Ok(json!({ "visits": visits, "shown": shown, "steps": steps, "anchor": if anchor_end { "end" } else { "start" }, "columns": columns, "paths": paths }))
        })
        .await?;
    Ok(Json(out))
}
