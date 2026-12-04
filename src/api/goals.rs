//! Conversion goals: a goal is a custom event name or a page path (with optional `*`
//! wildcards). A visitor converts when one of their visits contains a matching event.
//! Conversions are attributed to the source of that visit (its first page view).

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::{Path, Query, State};
use rusqlite::params_from_iter;
use rusqlite::types::Value as SqlValue;
use serde::Deserialize;
use serde_json::{Value, json};

use super::analytics::classify_channel;
use super::auth::{AuthUser, iso};
use super::filters::Filters;
use super::websites::{website_admin, website_for};
use crate::db::now_ms;
use crate::error::{ApiResult, AppError};
use crate::state::AppState;

type Q = Query<HashMap<String, String>>;

#[derive(Clone)]
pub(crate) struct Goal {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub value: String,
}

pub(crate) fn load_goals(conn: &rusqlite::Connection, website: i64) -> rusqlite::Result<Vec<(Goal, i64)>> {
    let mut stmt = conn.prepare("SELECT goal_id, name, kind, value, created_at FROM goal WHERE website_id = ?1 ORDER BY created_at")?;
    let rows = stmt.query_map([website], |r| {
        Ok((Goal { id: r.get(0)?, name: r.get(1)?, kind: r.get(2)?, value: r.get(3)? }, r.get(4)?))
    })?;
    rows.collect()
}

fn goal_json(g: &Goal, created: i64) -> Value {
    json!({ "id": g.id, "name": g.name, "type": g.kind, "value": g.value, "createdAt": iso(created) })
}

pub async fn list(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let wid = website.id;
    let goals = state.db.run(move |conn| Ok(load_goals(conn, wid)?)).await?;
    Ok(Json(Value::Array(goals.iter().map(|(g, c)| goal_json(g, *c)).collect())))
}

#[derive(Deserialize)]
pub struct GoalBody {
    name: Option<String>,
    #[serde(rename = "type")]
    kind: String,
    value: String,
}

fn validate(body: GoalBody) -> Result<Goal, AppError> {
    let kind = body.kind.trim().to_string();
    if kind != "event" && kind != "path" {
        return Err(AppError::bad_request("type must be 'event' or 'path'"));
    }
    let mut value = body.value.trim().to_string();
    if value.is_empty() || value.len() > 500 {
        return Err(AppError::bad_request("value is required"));
    }
    if kind == "path" && !value.starts_with('/') && !value.starts_with('*') {
        value.insert(0, '/');
    }
    let name = body.name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or_else(|| value.clone());
    Ok(Goal { id: uuid::Uuid::new_v4().to_string(), name: name.chars().take(100).collect(), kind, value })
}

pub async fn create(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Json(body): Json<GoalBody>) -> ApiResult<Json<Value>> {
    let website = website_admin(&state, &user, &id)?;
    let goal = validate(body)?;
    let wid = website.id;
    let now = now_ms();
    let g = goal.clone();
    state
        .db
        .run(move |conn| {
            let n: i64 = conn.query_row("SELECT count(*) FROM goal WHERE website_id = ?1", [wid], |r| r.get(0))?;
            if n >= 50 {
                return Err(AppError::bad_request("A website can have at most 50 goals"));
            }
            let exists: bool = conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM goal WHERE website_id = ?1 AND kind = ?2 AND value = ?3)",
                rusqlite::params![wid, g.kind, g.value],
                |r| r.get(0),
            )?;
            if exists {
                return Err(AppError::bad_request("This goal already exists"));
            }
            conn.execute(
                "INSERT INTO goal (goal_id, website_id, name, kind, value, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![g.id, wid, g.name, g.kind, g.value, now],
            )?;
            Ok(())
        })
        .await?;
    Ok(Json(goal_json(&goal, now)))
}

pub async fn delete(State(state): State<AppState>, user: AuthUser, Path((id, gid)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    let website = website_admin(&state, &user, &id)?;
    let wid = website.id;
    let n = state
        .db
        .run(move |conn| Ok(conn.execute("DELETE FROM goal WHERE website_id = ?1 AND goal_id = ?2", rusqlite::params![wid, gid])?))
        .await?;
    if n == 0 {
        return Err(AppError::not_found());
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------

/// SQL condition matching one goal on `website_event e`.
pub(crate) fn goal_sql(g: &Goal, params: &mut Vec<SqlValue>) -> String {
    if g.kind == "event" {
        params.push(SqlValue::Text(g.value.clone()));
        "(e.event_type = 2 AND e.event_name = ?)".into()
    } else if g.value.contains('*') {
        let pattern = g.value.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_").replace('*', "%");
        params.push(SqlValue::Text(pattern));
        "(e.event_type != 2 AND e.url_path LIKE ? ESCAPE '\\')".into()
    } else {
        params.push(SqlValue::Text(g.value.clone()));
        "(e.event_type != 2 AND e.url_path = ?)".into()
    }
}

pub const BREAKDOWNS: [&str; 7] = ["channel", "referrer", "utmSource", "utmMedium", "utmCampaign", "utmTerm", "entry"];

struct VisitSource {
    channel: &'static str,
    referrer: Option<String>,
    utm: [Option<String>; 4],
    entry: String,
}

impl VisitSource {
    fn key(&self, by: &str) -> Option<String> {
        match by {
            "channel" => Some(self.channel.to_string()),
            "referrer" => self.referrer.clone(),
            "utmSource" => self.utm[0].clone(),
            "utmMedium" => self.utm[1].clone(),
            "utmCampaign" => self.utm[2].clone(),
            "utmTerm" => self.utm[3].clone(),
            _ => Some(self.entry.clone()),
        }
    }
}

pub(crate) struct Computed {
    pub visitors: usize,
    pub converted: usize,
    pub per_goal: Vec<usize>,
    /// key -> (visitors, converted visitors)
    pub breakdown: Vec<(Option<String>, usize, usize)>,
}

pub(crate) fn compute(conn: &rusqlite::Connection, website: i64, f: &Filters, goals: &[Goal], selected: Option<usize>, by: Option<&str>) -> rusqlite::Result<Computed> {
    // Visits with at least one page view, and where they came from (their first view).
    let mut params = Vec::new();
    let from = f.from_where(website, false, " AND e.event_type != 2", &mut params);
    let sql = format!(
        "SELECT e.session_id, e.visit_id, min(e.created_at), coalesce(e.referrer_domain, ''), coalesce(e.url_query, ''),
                coalesce(e.utm_medium, ''), coalesce(e.utm_source, ''), coalesce(e.hostname, ''),
                e.utm_campaign, e.utm_term, e.url_path
         {from} GROUP BY e.session_id, e.visit_id"
    );
    let mut visits: HashMap<(i64, i64), VisitSource> = HashMap::new();
    let mut sessions: HashSet<i64> = HashSet::new();
    {
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query(params_from_iter(params.iter()))?;
        while let Some(r) = rows.next()? {
            let sid: i64 = r.get(0)?;
            let vid: i64 = r.get(1)?;
            let referrer: String = r.get(3)?;
            let query: String = r.get(4)?;
            let medium: String = r.get(5)?;
            let source: String = r.get(6)?;
            let hostname: String = r.get(7)?;
            let channel = match classify_channel(&referrer, &query, &medium, &source, &hostname) {
                "" => "direct",
                c => c,
            };
            let nz = |s: String| Some(s).filter(|s| !s.is_empty());
            sessions.insert(sid);
            visits.insert(
                (sid, vid),
                VisitSource {
                    channel,
                    referrer: nz(referrer),
                    utm: [nz(source), nz(medium), r.get::<_, Option<String>>(8)?, r.get::<_, Option<String>>(9)?],
                    entry: r.get(10)?,
                },
            );
        }
    }

    // Which goals each visit reached.
    let mut converted_by_goal: Vec<HashSet<i64>> = vec![HashSet::new(); goals.len()];
    let mut converted_any: HashSet<i64> = HashSet::new();
    let mut converted_visits: HashSet<(i64, i64)> = HashSet::new();
    if !goals.is_empty() {
        // Placeholder order in the SQL: flag columns, then website/start/end, then the goal
        // conditions (`extra`), then the dashboard filters.
        let mut params = Vec::new();
        let cols = goals
            .iter()
            .map(|g| format!("max(CASE WHEN {} THEN 1 ELSE 0 END)", goal_sql(g, &mut params)))
            .collect::<Vec<_>>()
            .join(", ");
        let mut extra_params = Vec::new();
        let extra = format!(" AND ({})", goals.iter().map(|g| goal_sql(g, &mut extra_params)).collect::<Vec<_>>().join(" OR "));
        let mut where_params = Vec::new();
        let from = f.from_where(website, false, &extra, &mut where_params);
        let filter_params = where_params.split_off(3);
        params.extend(where_params);
        params.extend(extra_params);
        params.extend(filter_params);
        let sql = format!("SELECT e.session_id, e.visit_id, {cols} {from} GROUP BY e.session_id, e.visit_id");
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query(params_from_iter(params.iter()))?;
        while let Some(r) = rows.next()? {
            let sid: i64 = r.get(0)?;
            let vid: i64 = r.get(1)?;
            let mut hit_selected = false;
            for (i, set) in converted_by_goal.iter_mut().enumerate() {
                if r.get::<_, i64>(2 + i)? == 1 {
                    set.insert(sid);
                    if selected.is_none_or(|s| s == i) {
                        hit_selected = true;
                    }
                }
            }
            if hit_selected {
                converted_any.insert(sid);
                converted_visits.insert((sid, vid));
            }
        }
    }

    let mut breakdown = Vec::new();
    if let Some(by) = by {
        let mut groups: HashMap<Option<String>, (HashSet<i64>, HashSet<i64>)> = HashMap::new();
        for ((sid, vid), src) in &visits {
            let entry = groups.entry(src.key(by)).or_default();
            entry.0.insert(*sid);
            if converted_visits.contains(&(*sid, *vid)) {
                entry.1.insert(*sid);
            }
        }
        breakdown = groups.into_iter().map(|(k, (v, c))| (k, v.len(), c.len())).collect();
        // Most conversions first; visits without a value for this dimension go last.
        breakdown.sort_by(|a, b| a.0.is_none().cmp(&b.0.is_none()).then(b.2.cmp(&a.2)).then(b.1.cmp(&a.1)));
        breakdown.truncate(100);
    }

    Ok(Computed {
        visitors: sessions.len(),
        converted: converted_any.len(),
        per_goal: converted_by_goal.iter().map(|s| s.len()).collect(),
        breakdown,
    })
}

pub async fn conversions(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>, Query(q): Q) -> ApiResult<Json<Value>> {
    let website = website_for(&state, &user, &id)?;
    let f = Filters::parse(&q, Some(&website), true)?;
    let by = q.get("by").cloned().unwrap_or_else(|| "channel".into());
    if !BREAKDOWNS.contains(&by.as_str()) {
        return Err(AppError::bad_request("Unknown breakdown"));
    }
    let goal_param = q.get("goal").cloned().filter(|g| !g.is_empty());
    let wid = website.id;
    let out = state
        .db
        .run(move |conn| {
            let goals: Vec<Goal> = load_goals(conn, wid)?.into_iter().map(|(g, _)| g).collect();
            let selected = goal_param.as_ref().and_then(|g| goals.iter().position(|x| &x.id == g));
            let cur = compute(conn, wid, &f, &goals, selected, Some(&by))?;
            let (cs, ce) = f.compare_range();
            let prev = compute(conn, wid, &f.with_range(cs, ce), &goals, selected, None)?;
            let goals_json: Vec<Value> = goals
                .iter()
                .enumerate()
                .map(|(i, g)| {
                    json!({
                        "id": g.id, "name": g.name, "type": g.kind, "value": g.value,
                        "converted": cur.per_goal[i], "prev": prev.per_goal[i],
                    })
                })
                .collect();
            let breakdown: Vec<Value> =
                cur.breakdown.iter().map(|(x, v, c)| json!({ "x": x, "visitors": v, "converted": c })).collect();
            Ok(json!({
                "visitors": cur.visitors,
                "converted": cur.converted,
                "comparison": { "visitors": prev.visitors, "converted": prev.converted },
                "goals": goals_json,
                "by": by,
                "breakdown": breakdown,
            }))
        })
        .await?;
    Ok(Json(out))
}
