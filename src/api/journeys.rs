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

/// Steps per column that are shown on their own; the rest is grouped as "other".
const TOP_PER_COLUMN: usize = 7;
const OTHER: &str = "::other";
const EXIT: &str = "::exit";
const ENTRY: &str = "::entry";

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
    /// Visits must go through one of these tokens (alternatives).
    contains: Option<Vec<String>>,
    anchor_end: bool,
    /// Only visits whose source is one of these referrer domains ("" = direct / none).
    sources: Option<HashSet<String>>,
    /// Only visits whose first page view is this path.
    entry: Option<String>,
}

/// What is known about a visit besides its steps.
#[derive(Default)]
struct VisitInfo {
    /// First external referrer domain seen in the visit (internal navigation has none).
    source: Option<String>,
    /// Path of the first page view.
    entry: Option<String>,
}

impl Journey {
    fn accepts(&self, v: &VisitInfo) -> bool {
        self.sources.as_ref().is_none_or(|s| s.contains(v.source.as_deref().unwrap_or("")))
            && self.entry.as_ref().is_none_or(|e| v.entry.as_ref() == Some(e))
    }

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
                let pos = seq.iter().position(|s| t.contains(s))?;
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

/// Streams the events of all visits in range (and matching the filters), reduces each visit
/// with `j.cut` and counts identical results. Returns (visits counted, counts per journey).
fn count_journeys(conn: &rusqlite::Connection, wid: i64, f: &Filters, j: &Journey) -> rusqlite::Result<(i64, HashMap<Vec<String>, i64>)> {
    // Visits that match the dashboard filters (referrer, UTM, country, event, bot filter, ...).
    let allowed: Option<HashSet<(i64, i64)>> = if !f.has_filters() {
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
            "SELECT session_id, visit_id, event_type, url_path, event_name, referrer_domain FROM website_event
             WHERE website_id = ?1 AND created_at BETWEEN ?2 AND ?3 ORDER BY session_id, visit_id, created_at",
        )?;
        let mut rows = stmt.query(rusqlite::params![wid, f.start, f.end])?;
        let mut current: Option<(i64, i64)> = None;
        let mut seq: Vec<String> = Vec::new();
        let mut info = VisitInfo::default();
        let mut flush = |key: Option<(i64, i64)>, seq: &mut Vec<String>, info: &mut VisitInfo| {
            if let Some(k) = key
                && allowed.as_ref().is_none_or(|a| a.contains(&k))
                && j.accepts(info)
                && let Some(cut) = j.cut(std::mem::take(seq))
            {
                visits += 1;
                *counts.entry(cut).or_default() += 1;
            }
            seq.clear();
            *info = VisitInfo::default();
        };
        while let Some(r) = rows.next()? {
            let key = (r.get::<_, i64>(0)?, r.get::<_, i64>(1)?);
            if current != Some(key) {
                flush(current, &mut seq, &mut info);
                current = Some(key);
            }
            let event_type: i64 = r.get(2)?;
            let path: String = r.get(3)?;
            if info.source.is_none()
                && let Some(d) = r.get::<_, Option<String>>(5)?.filter(|d| !d.is_empty())
            {
                info.source = Some(d);
            }
            if info.entry.is_none() && event_type != 2 {
                info.entry = Some(path.clone());
            }
            // Long visits only need enough steps to find the anchor; cap to bound memory.
            if seq.len() < 500 {
                let name: Option<String> = r.get(4)?;
                seq.push(token(event_type, &path, name.as_deref()));
            }
        }
        flush(current, &mut seq, &mut info);
    }
    Ok((visits, counts))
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
    // Visit sources (referrer domains, "direct" for none) and the entry page.
    let sources = q.get("sources").filter(|s| !s.is_empty()).map(|s| {
        s.split(',').map(str::trim).map(|d| if d == "direct" { String::new() } else { d.to_string() }).collect::<HashSet<_>>()
    });
    let entry = q.get("entryPage").map(|e| e.trim()).filter(|e| !e.is_empty()).map(String::from);
    let wid = website.id;
    let j = Journey { steps, contains: contains.map(|c| vec![c]), anchor_end, sources, entry };

    let out = state
        .db
        .run(move |conn| {
            let (visits, mut counts) = count_journeys(conn, wid, &f, &j)?;

            // Column index of a token within a journey (right-aligned when anchored at the end).
            let col = |seq: &Vec<String>, i: usize| if j.anchor_end { steps - seq.len() + i } else { i };
            if let Some((c, tok)) = &through {
                counts.retain(|seq, _| seq.iter().enumerate().any(|(i, s)| col(seq, i) == *c && s == tok));
            }
            let shown: i64 = counts.values().sum();

            // Flow graph: the most frequent steps per column stay, the rest is grouped.
            let mut per_col: Vec<HashMap<&str, i64>> = vec![HashMap::new(); steps];
            for (seq, n) in &counts {
                for (i, s) in seq.iter().enumerate() {
                    *per_col[col(seq, i)].entry(s.as_str()).or_default() += n;
                }
            }
            let keep: Vec<HashSet<&str>> = per_col
                .iter()
                .map(|c| {
                    let mut v: Vec<(&str, i64)> = c.iter().map(|(k, n)| (*k, *n)).collect();
                    v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
                    v.into_iter().take(TOP_PER_COLUMN).map(|x| x.0).collect()
                })
                .collect();
            let node_key = |c: usize, t: &str| if keep[c].contains(t) { t.to_string() } else { OTHER.to_string() };
            let mut nodes: HashMap<(usize, String), i64> = HashMap::new();
            let mut links: HashMap<((usize, String), (usize, String)), i64> = HashMap::new();
            for (seq, n) in &counts {
                let mut prev: Option<(usize, String)> = None;
                // Visits shorter than the graph begin (anchor end) or end (otherwise) inside it.
                if j.anchor_end && seq.len() < steps {
                    prev = Some((steps - seq.len() - 1, ENTRY.to_string()));
                    *nodes.entry(prev.clone().unwrap()).or_default() += n;
                }
                for (i, s) in seq.iter().enumerate() {
                    let c = col(seq, i);
                    let id = (c, node_key(c, s));
                    *nodes.entry(id.clone()).or_default() += n;
                    if let Some(p) = prev.take() {
                        *links.entry((p, id.clone())).or_default() += n;
                    }
                    prev = Some(id);
                }
                if !j.anchor_end && seq.len() < steps
                    && let Some(p) = prev
                {
                    let id = (seq.len(), EXIT.to_string());
                    *nodes.entry(id.clone()).or_default() += n;
                    *links.entry((p, id)).or_default() += n;
                }
            }
            let node_json = |(c, k): &(usize, String), n: i64| {
                let mut o = match k.as_str() {
                    OTHER => json!({ "type": "other", "value": "Other" }),
                    EXIT => json!({ "type": "exit", "value": "Visit ended" }),
                    ENTRY => json!({ "type": "entry", "value": "Visit started" }),
                    t => token_json(t),
                };
                o["id"] = json!(format!("{c}|{k}"));
                o["key"] = json!(k);
                o["col"] = json!(c);
                o["count"] = json!(n);
                o
            };
            let mut nodes: Vec<((usize, String), i64)> = nodes.into_iter().collect();
            // Per column: real steps by size, then "other", then entry/exit at the bottom.
            let rank = |k: &str| match k {
                OTHER => 1,
                EXIT | ENTRY => 2,
                _ => 0,
            };
            nodes.sort_by(|a, b| a.0.0.cmp(&b.0.0).then(rank(&a.0.1).cmp(&rank(&b.0.1))).then(b.1.cmp(&a.1)).then(a.0.1.cmp(&b.0.1)));
            let nodes: Vec<Value> = nodes.iter().map(|(id, n)| node_json(id, *n)).collect();
            let mut links: Vec<Value> = links
                .into_iter()
                .map(|((f, t), n)| json!({ "from": format!("{}|{}", f.0, f.1), "to": format!("{}|{}", t.0, t.1), "count": n }))
                .collect();
            links.sort_by(|a, b| b["count"].as_i64().cmp(&a["count"].as_i64()));

            let mut paths: Vec<(Vec<String>, i64)> = counts.into_iter().collect();
            paths.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.len().cmp(&b.0.len())));
            let paths: Vec<Value> = paths
                .into_iter()
                .take(30)
                .map(|(seq, n)| json!({ "steps": seq.iter().map(|s| token_json(s)).collect::<Vec<_>>(), "count": n }))
                .collect();

            Ok(json!({ "visits": visits, "shown": shown, "steps": steps, "anchor": if anchor_end { "end" } else { "start" }, "nodes": nodes, "links": links, "paths": paths }))
        })
        .await?;
    Ok(Json(out))
}

/// Umami-compatible `POST /api/reports/journey`, used by external dashboards:
/// one row per distinct path `{ items: [step, ..., null], count }`, where a step is the
/// page path or the custom event name and `null` means the visit ended.
pub async fn report(State(state): State<AppState>, user: AuthUser, Json(body): Json<Value>) -> ApiResult<Json<Value>> {
    let id = body["websiteId"].as_str().unwrap_or_default().to_string();
    let website = website_for(&state, &user, &id)?;
    let params = &body["parameters"];
    let range = &body["dateRange"];
    let pick = |k: &str| params[k].as_str().or_else(|| range[k].as_str()).map(String::from);
    let num = |v: &Value| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok()));

    let mut q: HashMap<String, String> = HashMap::new();
    for (k, v) in [("startDate", pick("startDate")), ("endDate", pick("endDate")), ("timezone", range["timezone"].as_str().map(String::from))] {
        if let Some(v) = v {
            q.insert(k.into(), v);
        }
    }
    if let Some(filters) = body["filters"].as_object() {
        for (k, v) in filters {
            let v = match v {
                Value::String(s) => s.clone(),
                Value::Array(a) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(","),
                Value::Number(n) => n.to_string(),
                _ => continue,
            };
            q.insert(k.clone(), v);
        }
    }
    let f = Filters::parse(&q, Some(&website), true)?;
    let steps = num(&params["steps"]).unwrap_or(5).clamp(2, 7) as usize;
    let step_of = |k: &str| params[k].as_str().map(str::trim).filter(|s| !s.is_empty()).map(|s| vec![format!("p:{s}"), format!("e:{s}")]);
    let (contains, anchor_end) = match (step_of("startStep"), step_of("endStep")) {
        (Some(s), _) => (Some(s), false),
        (None, Some(e)) => (Some(e), true),
        _ => (None, false),
    };
    let j = Journey { steps, contains, anchor_end, sources: None, entry: None };
    let wid = website.id;
    let rows = state
        .db
        .run(move |conn| {
            let (_, counts) = count_journeys(conn, wid, &f, &j)?;
            let mut rows: Vec<(Vec<String>, i64)> = counts.into_iter().collect();
            rows.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
            Ok(rows
                .into_iter()
                .take(500)
                .map(|(seq, n)| {
                    let mut items: Vec<Value> = seq.iter().map(|t| json!(&t[2..])).collect();
                    items.resize(steps, Value::Null);
                    json!({ "items": items, "count": n })
                })
                .collect::<Vec<_>>())
        })
        .await?;
    Ok(Json(json!(rows)))
}
