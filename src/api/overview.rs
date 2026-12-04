//! Global overview: totals, traffic over time and top sources across every website the
//! user can see. Each website is queried with the same helpers as its own dashboard and
//! the results are added up, so the numbers always match the per-site pages.

use std::collections::{BTreeMap, HashMap};

use axum::Json;
use axum::extract::{Query, State};
use rusqlite::params;
use serde_json::{Value, json};

use super::analytics::{metrics_query, series, stats_query};
use super::auth::{AuthUser, iso};
use super::filters::Filters;
use crate::db::now_ms;
use crate::error::{ApiResult, AppError};
use crate::state::{AppState, BotFilter};

type Q = Query<HashMap<String, String>>;

struct Site {
    id: i64,
    uuid: String,
    name: String,
    domain: Option<String>,
    reset_at: Option<i64>,
    bot_filter: BotFilter,
}

fn visible_sites(conn: &rusqlite::Connection, admin: bool, uid: &str, default_bf: BotFilter) -> rusqlite::Result<Vec<Site>> {
    let mut stmt = conn.prepare(
        "SELECT w.id, w.website_id, w.name, w.domain, w.reset_at, w.bot_filter, w.custom_bot_filter FROM website w
         WHERE w.deleted_at IS NULL AND w.pending = 0 AND (?1 OR w.user_id = ?2 OR w.id IN (SELECT website_id FROM website_user WHERE user_id = ?2)) ORDER BY w.name COLLATE NOCASE",
    )?;
    stmt.query_map(params![admin, uid], |r| {
        let bf: Option<String> = r.get(5)?;
        let custom = r.get::<_, i64>(6)? != 0;
        let bot_filter = if custom { bf.as_deref().and_then(BotFilter::parse).unwrap_or(default_bf) } else { default_bf };
        Ok(Site {
            id: r.get(0)?,
            uuid: r.get(1)?,
            name: r.get(2)?,
            domain: r.get(3)?,
            reset_at: r.get(4)?,
            bot_filter,
        })
    })?
    .collect()
}

/// The filter range of one site, respecting its "reset statistics" date and default bot filter.
fn for_site(f: &Filters, s: &Site, start: i64, end: i64, explicit_bots: Option<BotFilter>) -> Filters {
    let mut sf = f.with_range(start.max(s.reset_at.unwrap_or(0)), end);
    sf.bot_filter = explicit_bots.unwrap_or(s.bot_filter);
    sf
}

const STAT_KEYS: [&str; 5] = ["pageviews", "visitors", "visits", "bounces", "totaltime"];

fn add_stats(total: &mut Value, one: &Value) {
    for k in STAT_KEYS {
        total[k] = json!(total[k].as_i64().unwrap_or(0) + one[k].as_i64().unwrap_or(0));
    }
}

fn add_points(into: &mut BTreeMap<String, i64>, points: &[Value]) {
    for p in points {
        if let (Some(x), Some(y)) = (p["x"].as_str(), p["y"].as_i64()) {
            *into.entry(x.to_string()).or_default() += y;
        }
    }
}

fn top(map: HashMap<String, i64>, limit: usize) -> Vec<Value> {
    let mut v: Vec<(String, i64)> = map.into_iter().collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    v.into_iter().take(limit).map(|(x, y)| json!({ "x": x, "y": y })).collect()
}

pub async fn overview(State(state): State<AppState>, user: AuthUser, Query(q): Q) -> ApiResult<Json<Value>> {
    if user.share.is_some() {
        return Err(AppError::unauthorized());
    }
    let explicit_bots = q.get("bots").and_then(|raw| BotFilter::parse(raw));
    let f = Filters::parse(&q, None, true)?;
    let (cs, ce) = f.compare_range();
    let admin = user.is_admin();
    let uid = user.id.clone();
    let out = state
        .db
        .run(move |conn| {
            let default_bf = crate::api::settings::load_default_bot_filter(conn)?;
            let sites = visible_sites(conn, admin, &uid, default_bf)?;
            let zero = || json!({ "pageviews": 0, "visitors": 0, "visits": 0, "bounces": 0, "totaltime": 0 });
            let (mut totals, mut previous) = (zero(), zero());
            let (mut views, mut sessions) = (BTreeMap::new(), BTreeMap::new());
            let mut by_site = Vec::new();
            let mut websites = Vec::new();
            let mut referrers: HashMap<String, i64> = HashMap::new();
            let mut countries: HashMap<String, i64> = HashMap::new();

            for s in &sites {
                let sf = for_site(&f, s, f.start, f.end, explicit_bots);
                let now = stats_query(conn, s.id, &sf)?;
                let before = stats_query(conn, s.id, &for_site(&f, s, cs, ce, explicit_bots))?;
                add_stats(&mut totals, &now);
                add_stats(&mut previous, &before);
                websites.push(json!({
                    "id": s.uuid, "name": s.name, "domain": s.domain,
                    "visitors": now["visitors"], "visits": now["visits"], "pageviews": now["pageviews"],
                    "prevVisitors": before["visitors"],
                }));
                if now["pageviews"].as_i64().unwrap_or(0) == 0 {
                    continue;
                }
                let (pv, ss) = series(conn, s.id, &sf)?;
                add_points(&mut views, &pv);
                add_points(&mut sessions, &ss);
                for p in &ss {
                    by_site.push(json!({ "x": s.name, "t": p["x"], "y": p["y"] }));
                }
                for (kind, into) in [("referrer", &mut referrers), ("country", &mut countries)] {
                    for r in metrics_query(conn, s.id, kind, &sf, 100, 0)? {
                        if let (Some(x), Some(y)) = (r["x"].as_str(), r["y"].as_i64()) {
                            *into.entry(x.to_string()).or_default() += y;
                        }
                    }
                }
            }
            totals["comparison"] = previous;
            let points = |m: BTreeMap<String, i64>| m.into_iter().map(|(x, y)| json!({ "x": x, "y": y })).collect::<Vec<_>>();

            // Monitoring at a glance: sites that are down right now and incidents in the range.
            let mut stmt = conn.prepare(
                "SELECT w.website_id, w.name, i.started_at FROM incident i JOIN website w ON w.id = i.website_id
                 WHERE i.ended_at IS NULL AND w.deleted_at IS NULL AND (?1 OR w.user_id = ?2 OR w.id IN (SELECT website_id FROM website_user WHERE user_id = ?2)) ORDER BY i.started_at",
            )?;
            let down = stmt
                .query_map(params![admin, uid], |r| {
                    Ok(json!({ "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "since": iso(r.get(2)?) }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            let (incidents, downtime): (i64, i64) = conn.query_row(
                "SELECT count(*), coalesce(sum(min(coalesce(i.ended_at, ?4), ?4) - max(i.started_at, ?3)), 0)
                 FROM incident i JOIN website w ON w.id = i.website_id
                 LEFT JOIN incident_category c ON c.id = i.category_id
                 WHERE w.deleted_at IS NULL AND (?1 OR w.user_id = ?2 OR w.id IN (SELECT website_id FROM website_user WHERE user_id = ?2))
                   AND i.started_at <= ?4 AND coalesce(i.ended_at, ?4) >= ?3 AND coalesce(c.planned, 0) = 0",
                params![admin, uid, f.start, f.end.min(now_ms())],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let monitored: i64 = conn.query_row(
                "SELECT count(*) FROM monitor m JOIN website w ON w.id = m.website_id
                 WHERE m.uptime_on = 1 AND w.deleted_at IS NULL AND (?1 OR w.user_id = ?2 OR w.id IN (SELECT website_id FROM website_user WHERE user_id = ?2))",
                params![admin, uid],
                |r| r.get(0),
            )?;

            Ok(json!({
                "defaultBotFilter": default_bf.as_str(),
                "websites": websites,
                "totals": totals,
                "series": { "pageviews": points(views), "sessions": points(sessions) },
                "bySite": by_site,
                "referrers": top(referrers, 100),
                "countries": top(countries, 300),
                "uptime": { "monitored": monitored, "down": down, "incidents": incidents, "downtimeMs": downtime },
            }))
        })
        .await?;
    Ok(Json(out))
}

/// First and last event across all visible websites (for the "all time" range).
pub async fn daterange(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Value>> {
    if user.share.is_some() {
        return Err(AppError::unauthorized());
    }
    let admin = user.is_admin();
    let uid = user.id.clone();
    let (min, max): (Option<i64>, Option<i64>) = state
        .db
        .run(move |conn| {
            Ok(conn.query_row(
                "SELECT min(e.created_at), max(e.created_at) FROM website_event e JOIN website w ON w.id = e.website_id
                 WHERE w.deleted_at IS NULL AND w.pending = 0 AND (?1 OR w.user_id = ?2 OR w.id IN (SELECT website_id FROM website_user WHERE user_id = ?2)) AND e.created_at >= coalesce(w.reset_at, 0)",
                params![admin, uid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .await?;
    Ok(Json(json!({ "startDate": min.map(iso), "endDate": max.map(iso) })))
}
