//! Parses Umami-style analytics query parameters (date range, unit, timezone,
//! filters with operator prefixes) and turns them into SQL.

use std::collections::HashMap;

use chrono::{Datelike, TimeZone};
use rusqlite::types::Value as SqlValue;

use crate::db::parse_tz;
use crate::error::AppError;
use crate::state::WebsiteInfo;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Op {
    Eq,
    Neq,
    Contains,
    NotContains,
    Regex,
    NotRegex,
    Set,
    NotSet,
}

#[derive(Debug, Clone)]
pub struct Cond {
    pub column: &'static str,
    pub session: bool,
    pub op: Op,
    pub values: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Filters {
    pub start: i64,
    pub end: i64,
    pub unit: String,
    pub tz: String,
    pub compare: Option<String>,
    pub conds: Vec<Cond>,
    pub match_any: bool,
    pub search: Option<String>,
    pub page: i64,
    pub page_size: i64,
}

/// Maps a filter/metric name to (column, is_session_column).
pub fn column_for(name: &str) -> Option<(&'static str, bool)> {
    Some(match name {
        "path" | "entry" | "exit" => ("url_path", false),
        "referrer" | "domain" => ("referrer_domain", false),
        "hostname" => ("hostname", false),
        "title" => ("page_title", false),
        "query" => ("url_query", false),
        "event" => ("event_name", false),
        "tag" => ("tag", false),
        "eventType" => ("event_type", false),
        "utmSource" => ("utm_source", false),
        "utmMedium" => ("utm_medium", false),
        "utmCampaign" => ("utm_campaign", false),
        "utmContent" => ("utm_content", false),
        "utmTerm" => ("utm_term", false),
        "browser" => ("browser", true),
        "os" => ("os", true),
        "device" => ("device", true),
        "screen" => ("screen", true),
        "language" => ("language", true),
        "country" => ("country", true),
        "region" => ("region", true),
        "city" => ("city", true),
        "distinctId" => ("distinct_id", true),
        _ => return None,
    })
}

fn parse_op(raw: &str) -> (Op, String) {
    if let Some((prefix, rest)) = raw.split_once('.') {
        let op = match prefix {
            "eq" => Some(Op::Eq),
            "neq" => Some(Op::Neq),
            "c" => Some(Op::Contains),
            "dnc" => Some(Op::NotContains),
            "re" => Some(Op::Regex),
            "nre" => Some(Op::NotRegex),
            "s" => Some(Op::Set),
            "ns" => Some(Op::NotSet),
            _ => None,
        };
        if let Some(op) = op {
            return (op, rest.to_string());
        }
    }
    (Op::Eq, raw.to_string())
}

/// Picks a sensible bucket size, mirroring Umami's `getMinimumUnit`.
pub fn minimum_unit(start: i64, end: i64) -> &'static str {
    let mins = (end - start) / 60_000;
    if mins <= 60 {
        "minute"
    } else if mins <= 60 * 48 {
        "hour"
    } else if mins <= 60 * 24 * 31 * 7 {
        "day"
    } else if mins <= 60 * 24 * 31 * 24 {
        "month"
    } else {
        "year"
    }
}

fn parse_ms(v: Option<&String>) -> Option<i64> {
    let v = v?;
    if let Ok(n) = v.parse::<i64>() {
        return Some(n);
    }
    chrono::DateTime::parse_from_rfc3339(v).ok().map(|d| d.timestamp_millis())
}

/// Resolves Umami's `period` presets (today, 24h, 7d, 30d, 0day, 7day, 0month, ...).
fn period_range(period: &str, tz: &str) -> Option<(i64, i64)> {
    let tz = parse_tz(tz);
    let now = chrono::Utc::now().with_timezone(&tz);
    let end = now.timestamp_millis();
    let start_of_day = |d: chrono::DateTime<chrono_tz::Tz>| {
        tz.with_ymd_and_hms(d.year(), d.month(), d.day(), 0, 0, 0).earliest().map(|x| x.timestamp_millis())
    };
    let day_ms = 86_400_000;
    Some(match period {
        "today" | "0day" => (start_of_day(now)?, end),
        "24h" | "24hour" => (end - day_ms, end),
        "7d" | "7day" => (start_of_day(now)? - 6 * day_ms, end),
        "30d" | "30day" => (start_of_day(now)? - 29 * day_ms, end),
        "90d" | "90day" => (start_of_day(now)? - 89 * day_ms, end),
        "0week" => {
            let back = now.weekday().num_days_from_sunday() as i64;
            (start_of_day(now)? - back * day_ms, end)
        }
        "0month" => (tz.with_ymd_and_hms(now.year(), now.month(), 1, 0, 0, 0).earliest()?.timestamp_millis(), end),
        "0year" => (tz.with_ymd_and_hms(now.year(), 1, 1, 0, 0, 0).earliest()?.timestamp_millis(), end),
        "6month" => (start_of_day(now)? - 182 * day_ms, end),
        "12month" => (start_of_day(now)? - 365 * day_ms, end),
        _ => return None,
    })
}

impl Filters {
    pub fn parse(q: &HashMap<String, String>, website: Option<&WebsiteInfo>, require_range: bool) -> Result<Self, AppError> {
        let tz = q.get("timezone").filter(|t| t.parse::<chrono_tz::Tz>().is_ok()).cloned().unwrap_or_else(|| "UTC".into());

        let range = match (parse_ms(q.get("startAt")), parse_ms(q.get("endAt"))) {
            (Some(s), Some(e)) => Some((s, e)),
            _ => match (parse_ms(q.get("startDate")), parse_ms(q.get("endDate"))) {
                (Some(s), Some(e)) => Some((s, e)),
                _ => q.get("period").and_then(|p| period_range(p, &tz)),
            },
        };
        let (mut start, end) = match range {
            Some(r) => r,
            None if require_range => {
                return Err(AppError::bad_request("Either startAt+endAt, startDate+endDate, or period must be provided"));
            }
            None => (0, crate::db::now_ms()),
        };
        if let Some(reset) = website.and_then(|w| w.reset_at) {
            start = start.max(reset);
        }

        let unit = q
            .get("unit")
            .filter(|u| matches!(u.as_str(), "minute" | "hour" | "day" | "month" | "year"))
            .cloned()
            .unwrap_or_else(|| minimum_unit(start, end).to_string());

        let mut conds = Vec::new();
        let mut keys: Vec<&String> = q.keys().collect();
        keys.sort();
        for key in keys {
            let base = key.trim_end_matches(|c: char| c.is_ascii_digit());
            let Some((column, session)) = column_for(base) else { continue };
            let raw = &q[key];
            if raw.is_empty() {
                continue;
            }
            let (op, value) = parse_op(raw);
            let values = match op {
                Op::Eq | Op::Neq => value.split(',').map(str::to_string).collect(),
                _ => vec![value],
            };
            conds.push(Cond { column, session, op, values });
        }

        let page = q.get("page").and_then(|v| v.parse().ok()).filter(|p: &i64| *p > 0).unwrap_or(1);
        let page_size = q.get("pageSize").and_then(|v| v.parse().ok()).filter(|p: &i64| *p > 0).unwrap_or(20).min(1000);

        Ok(Filters {
            start,
            end,
            unit,
            tz,
            compare: q.get("compare").cloned(),
            conds,
            match_any: q.get("match").map(|m| m == "any").unwrap_or(false),
            search: q.get("search").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
            page,
            page_size,
        })
    }

    pub fn needs_session(&self) -> bool {
        self.conds.iter().any(|c| c.session)
    }

    /// Returns the comparison period (previous period by default, or year over year).
    pub fn compare_range(&self) -> (i64, i64) {
        match self.compare.as_deref() {
            Some("yoy") => {
                let shift = |ms: i64| {
                    chrono::DateTime::from_timestamp_millis(ms)
                        .and_then(|d| d.with_year(d.year() - 1))
                        .map(|d| d.timestamp_millis())
                        .unwrap_or(ms - 365 * 86_400_000)
                };
                (shift(self.start), shift(self.end))
            }
            _ => {
                let diff = ((self.end - self.start) / 60_000) * 60_000;
                (self.start - diff, self.end - diff)
            }
        }
    }

    pub fn with_range(&self, start: i64, end: i64) -> Self {
        let mut f = self.clone();
        f.start = start;
        f.end = end;
        f
    }

    /// Builds `AND ...` clauses for the filters; appends parameters.
    pub fn clauses(&self, params: &mut Vec<SqlValue>) -> String {
        let mut parts = Vec::new();
        for c in &self.conds {
            let col = format!("{}.{}", if c.session { "s" } else { "e" }, c.column);
            let numeric = c.column == "event_type";
            let mut push = |v: &str| {
                if numeric {
                    params.push(SqlValue::Integer(v.trim().parse().unwrap_or(0)));
                } else {
                    params.push(SqlValue::Text(v.to_string()));
                }
            };
            let clause = match c.op {
                Op::Eq => {
                    for v in &c.values {
                        push(v);
                    }
                    format!("{col} IN ({})", vec!["?"; c.values.len()].join(","))
                }
                Op::Neq => {
                    for v in &c.values {
                        push(v);
                    }
                    format!("coalesce({col}, '') NOT IN ({})", vec!["?"; c.values.len()].join(","))
                }
                Op::Contains => {
                    params.push(SqlValue::Text(format!("%{}%", c.values[0])));
                    format!("{col} LIKE ?")
                }
                Op::NotContains => {
                    params.push(SqlValue::Text(format!("%{}%", c.values[0])));
                    format!("coalesce({col}, '') NOT LIKE ?")
                }
                Op::Regex => {
                    params.push(SqlValue::Text(c.values[0].clone()));
                    format!("{col} REGEXP ?")
                }
                Op::NotRegex => {
                    params.push(SqlValue::Text(c.values[0].clone()));
                    format!("NOT (coalesce({col}, '') REGEXP ?)")
                }
                Op::Set => format!("coalesce({col}, '') != ''"),
                Op::NotSet => format!("coalesce({col}, '') = ''"),
            };
            parts.push((clause, c.column == "event_type"));
        }
        if parts.is_empty() {
            return String::new();
        }
        if self.match_any {
            let (always, any): (Vec<_>, Vec<_>) = parts.into_iter().partition(|(_, always)| *always);
            let mut out = String::new();
            for (c, _) in always {
                out.push_str(&format!(" AND {c}"));
            }
            if !any.is_empty() {
                out.push_str(&format!(" AND ({})", any.into_iter().map(|(c, _)| c).collect::<Vec<_>>().join(" OR ")));
            }
            out
        } else {
            parts.into_iter().map(|(c, _)| format!(" AND {c}")).collect()
        }
    }

    /// `FROM website_event e [JOIN session s] WHERE website/date/filters`.
    pub fn from_where(&self, website: i64, join_session: bool, extra: &str, params: &mut Vec<SqlValue>) -> String {
        params.push(SqlValue::Integer(website));
        params.push(SqlValue::Integer(self.start));
        params.push(SqlValue::Integer(self.end));
        let join = if join_session || self.needs_session() { " JOIN session s ON s.id = e.session_id" } else { "" };
        let filters = self.clauses(params);
        format!(
            "FROM website_event e{join} WHERE e.website_id = ? AND e.created_at BETWEEN ? AND ?{extra}{filters}"
        )
    }
}
