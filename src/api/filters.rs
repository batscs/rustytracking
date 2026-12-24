//! Parses Umami-style analytics query parameters (date range, unit, timezone,
//! filters with operator prefixes) and turns them into SQL.

use std::collections::HashMap;

use chrono::{Datelike, TimeZone};
use rusqlite::types::Value as SqlValue;

use crate::db::parse_tz;
use crate::error::AppError;
use crate::state::{BotFilter, WebsiteInfo};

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
    pub bot_filter: BotFilter,
    /// Visits that came from these domains (or their subdomains) are left out entirely.
    pub exclude_sources: Vec<String>,
    /// Leaves out visits that came from a bare IP address or localhost.
    pub exclude_local: bool,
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
            .filter(|u| matches!(u.as_str(), "minute" | "hour" | "day" | "week" | "month" | "year"))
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
        let bot_filter = q
            .get("bots")
            .and_then(|raw| BotFilter::parse(raw))
            .unwrap_or_else(|| website.map(|w| w.bot_filter).unwrap_or_default());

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
            bot_filter,
            exclude_sources: Vec::new(),
            exclude_local: false,
        })
    }

    pub fn needs_session(&self) -> bool {
        self.conds.iter().any(|c| c.session)
    }

    pub fn has_filters(&self) -> bool {
        !self.conds.is_empty() || self.bot_filter != BotFilter::Off || !self.exclude_sources.is_empty() || self.exclude_local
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

    /// SQL subquery excluding scanner probes, 404-only bots, burst scrapers and unengaged bounce bots.
    pub fn bot_clause(&self, website: i64, params: &mut Vec<SqlValue>) -> String {
        if self.bot_filter == BotFilter::Off {
            return String::new();
        }
        for _ in 0..3 {
            params.push(SqlValue::Integer(website));
            params.push(SqlValue::Integer(self.start));
            params.push(SqlValue::Integer(self.end));
        }
        let balanced_allow = match self.bot_filter {
            BotFilter::Balanced => " OR suspicious_env(se.browser, se.os, se.device, se.screen) = 0",
            BotFilter::Strict | BotFilter::Off => "",
        };
        format!(
            " AND e.session_id IN (
               SELECT we.session_id
               FROM website_event AS we
               JOIN session AS se ON se.id = we.session_id
               WHERE we.website_id = ? AND we.created_at BETWEEN ? AND ? AND se.bot = 0
                 AND we.session_id NOT IN (
                   SELECT wb.session_id
                   FROM website_event AS wb
                   WHERE wb.website_id = ? AND wb.created_at BETWEEN ? AND ? AND wb.event_type != 2
                   GROUP BY wb.session_id, wb.created_at / 2000
                   HAVING count(*) >= 4
                 )
               GROUP BY we.session_id
               HAVING max(probe_path(we.url_path)) = 0
                  AND sum(CASE WHEN we.event_type = 2 AND is_404_event(we.event_name) = 1 THEN 1 ELSE 0 END) < 3
                  AND (
                    sum(CASE WHEN we.event_type != 2 THEN 1 ELSE 0 END) >
                    sum(CASE WHEN we.event_type = 2 AND is_404_event(we.event_name) = 1 THEN 1 ELSE 0 END)
                    OR sum(CASE WHEN we.event_type = 2 AND is_404_event(we.event_name) = 0 THEN 1 ELSE 0 END) > 0
                  )
                  AND (
                    se.engaged = 1
                    OR coalesce(se.distinct_id, '') != ''
                    OR sum(CASE WHEN we.event_type = 2 AND is_404_event(we.event_name) = 0 THEN 1 ELSE 0 END) > 0
                    OR max(CASE WHEN coalesce(we.referrer_domain, '') != ''
                                  OR coalesce(we.utm_source, '') != ''
                                  OR coalesce(we.utm_medium, '') != ''
                                  OR coalesce(we.utm_campaign, '') != ''
                                  OR coalesce(we.gclid, '') != ''
                                  OR coalesce(we.fbclid, '') != ''
                                  OR coalesce(we.msclkid, '') != ''
                                  OR coalesce(we.ttclid, '') != ''
                                  OR coalesce(we.li_fat_id, '') != ''
                                  OR coalesce(we.twclid, '') != '' THEN 1 ELSE 0 END) = 1
                    OR (
                      count(DISTINCT CASE WHEN we.event_type != 2 THEN we.url_path END) >= 2
                      AND we.session_id IN (
                        SELECT wv.session_id
                        FROM website_event AS wv
                        WHERE wv.website_id = ? AND wv.created_at BETWEEN ? AND ? AND wv.event_type != 2
                        GROUP BY wv.session_id, wv.visit_id
                        HAVING max(wv.created_at) - min(wv.created_at) >= 2000
                      )
                    ){balanced_allow}
                  )
             )"
        )
    }

    /// Drops whole visits by referrer. Kept apart from `conds` so "match any" filters cannot undo it.
    fn exclude_clause(&self, website: i64, params: &mut Vec<SqlValue>) -> String {
        if self.exclude_sources.is_empty() && !self.exclude_local {
            return String::new();
        }
        params.extend([website, self.start, self.end].map(SqlValue::Integer));
        let mut any = Vec::new();
        if self.exclude_local {
            any.push("local_host(x.referrer_domain) = 1");
        }
        for domain in &self.exclude_sources {
            params.push(SqlValue::Text(domain.clone()));
            params.push(SqlValue::Text(format!("%.{domain}")));
            any.push("x.referrer_domain = ? OR x.referrer_domain LIKE ?");
        }
        format!(
            " AND e.visit_id NOT IN (SELECT x.visit_id FROM website_event x
               WHERE x.website_id = ? AND x.created_at BETWEEN ? AND ? AND ({}))",
            any.join(" OR ")
        )
    }

    /// `FROM website_event e [JOIN session s] WHERE website/date/filters`.
    pub fn from_where(&self, website: i64, join_session: bool, extra: &str, params: &mut Vec<SqlValue>) -> String {
        params.push(SqlValue::Integer(website));
        params.push(SqlValue::Integer(self.start));
        params.push(SqlValue::Integer(self.end));
        let join = if join_session || self.needs_session() { " JOIN session s ON s.id = e.session_id" } else { "" };
        let filters = self.clauses(params);
        let bots = self.bot_clause(website, params);
        let excluded = self.exclude_clause(website, params);
        format!(
            "FROM website_event e{join} WHERE e.website_id = ? AND e.created_at BETWEEN ? AND ?{extra}{filters}{bots}{excluded}"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::analytics::stats_query;
    use crate::db;

    #[test]
    fn bot_filter_modes_distinguish_scanners_bots_and_real_guests() {
        let dir = std::env::temp_dir().join(format!("rt_bot_test_{}", uuid::Uuid::new_v4()));
        let conn = db::open(&dir, 1024).unwrap();
        db::migrate(&conn).unwrap();
        conn.execute("INSERT INTO website (id, website_id, name, created_at) VALUES (1, 'w1', 'Kronenhof', 0)", []).unwrap();

        // 1. Real guest from Google (1 pageview, referrer = google.com) -> kept in all modes
        conn.execute("INSERT INTO session (id, session_id, website_id, browser, os, device, screen, country, created_at) VALUES (1, 's1', 1, 'ios', 'iOS', 'mobile', '390x844', 'DE', 1000)", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path, referrer_domain) VALUES (1, 1, 1, 1000, 1, '/', 'google.com')", []).unwrap();

        // 2. Real Direct guest clicking "/" -> "/speisekarte" -> kept in all modes
        conn.execute("INSERT INTO session (id, session_id, website_id, browser, os, device, screen, country, created_at) VALUES (2, 's2', 1, 'chrome', 'Windows 10', 'desktop', '1920x1080', 'DE', 2000)", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path) VALUES (1, 2, 2, 2000, 1, '/')", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path, referrer_path) VALUES (1, 2, 2, 8000, 1, '/speisekarte', '/')", []).unwrap();

        // 3. Real Direct 1-page guest who scrolled (`engaged = 1`) -> kept in all modes
        conn.execute("INSERT INTO session (id, session_id, website_id, browser, os, device, screen, country, engaged, created_at) VALUES (3, 's3', 1, 'ios', 'iOS', 'mobile', '390x844', 'DE', 1, 3000)", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path) VALUES (1, 3, 3, 3000, 1, '/')", []).unwrap();

        // 4. Vulnerability scanner probing /.env + 404 event -> dropped in Balanced & Strict, kept in Off
        conn.execute("INSERT INTO session (id, session_id, website_id, browser, os, device, screen, country, created_at) VALUES (4, 's4', 1, 'chrome', 'Windows 10', 'desktop', '1920x1080', 'US', 4000)", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path) VALUES (1, 4, 4, 4000, 1, '/.env')", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path, event_name) VALUES (1, 4, 4, 4001, 2, '/.env', '404')", []).unwrap();

        // 5. Linux Headless 1-hit Direct bot on "/" -> dropped in Balanced & Strict, kept in Off
        conn.execute("INSERT INTO session (id, session_id, website_id, browser, os, device, screen, country, created_at) VALUES (5, 's5', 1, 'chrome', 'Linux', 'desktop', '800x600', 'SG', 5000)", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path) VALUES (1, 5, 5, 5000, 1, '/')", []).unwrap();

        // 6. Spoofed Windows UA silent 1-hit Direct bot on "/" (0s, unengaged, even with self-referrer_path="/") -> kept in Balanced, dropped in Strict
        conn.execute("INSERT INTO session (id, session_id, website_id, browser, os, device, screen, country, created_at) VALUES (6, 's6', 1, 'chrome', 'Windows 10', 'desktop', '1920x1080', 'US', 6000)", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path, referrer_path) VALUES (1, 6, 6, 6000, 1, '/', '/')", []).unwrap();

        // 7. 404-only scanner on random URL -> dropped in Balanced & Strict
        conn.execute("INSERT INTO session (id, session_id, website_id, browser, os, device, screen, country, created_at) VALUES (7, 's7', 1, 'chrome', 'Windows 10', 'desktop', '1920x1080', 'CN', 7000)", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path) VALUES (1, 7, 7, 7000, 1, '/old-secret-backup')", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path, event_name) VALUES (1, 7, 7, 7001, 2, '/old-secret-backup', '404')", []).unwrap();

        // 8. Multi-day pinger hitting "/" on Day 1 and "/" on Day 4 (2 visits, 2 views, 0s each, no screen) -> dropped in Balanced & Strict
        conn.execute("INSERT INTO session (id, session_id, website_id, browser, os, device, country, created_at) VALUES (8, 's8', 1, 'ios', 'iOS', 'mobile', 'BR', 10000)", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path) VALUES (1, 8, 81, 10000, 1, '/')", []).unwrap();
        conn.execute("INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path) VALUES (1, 8, 82, 90000, 1, '/')", []).unwrap();

        // 9. Same-second burst scraper opening 5 pages within 1 second -> dropped in Balanced & Strict
        conn.execute("INSERT INTO session (id, session_id, website_id, browser, os, device, screen, country, created_at) VALUES (9, 's9', 1, 'chrome', 'Android OS', 'mobile', '412x915', 'TW', 20000)", []).unwrap();
        for (offset, path) in [(0, "/"), (100, "/"), (200, "/"), (300, "/impressum"), (400, "/datenschutz")] {
            conn.execute(
                "INSERT INTO website_event (website_id, session_id, visit_id, created_at, event_type, url_path) VALUES (1, 9, 91, ?1, 1, ?2)",
                rusqlite::params![20000 + offset, path],
            )
            .unwrap();
        }

        let run = |mode: &str| -> i64 {
            let mut q = HashMap::new();
            q.insert("startAt".into(), "0".into());
            q.insert("endAt".into(), "100000".into());
            q.insert("bots".into(), mode.into());
            let f = Filters::parse(&q, None, true).unwrap();
            stats_query(&conn, 1, &f).unwrap()["visitors"].as_i64().unwrap()
        };

        assert_eq!(run("off"), 9);
        assert_eq!(run("balanced"), 4); // s1, s2, s3 + s6
        assert_eq!(run("strict"), 3); // s1, s2, s3 only!

        // Excluding a source removes its whole visits, also next to "match any" filters.
        let mut q = HashMap::new();
        q.insert("startAt".into(), "0".into());
        q.insert("endAt".into(), "100000".into());
        q.insert("bots".into(), "off".into());
        q.insert("match".into(), "any".into());
        q.insert("path".into(), "c./".into());
        let mut f = Filters::parse(&q, None, true).unwrap();
        f.exclude_sources = vec!["google.com".into()];
        assert_eq!(stats_query(&conn, 1, &f).unwrap()["visitors"].as_i64().unwrap(), 8);
        f.exclude_sources = vec!["oogle.com".into()];
        assert_eq!(stats_query(&conn, 1, &f).unwrap()["visitors"].as_i64().unwrap(), 9);

        // Development machines and bare IP addresses are no sources.
        f.exclude_sources = vec![];
        f.exclude_local = true;
        assert_eq!(stats_query(&conn, 1, &f).unwrap()["visitors"].as_i64().unwrap(), 9);
        for (domain, visitors) in [
            ("172.17.0.12", 8),
            ("127.0.0.1:8080", 8),
            ("[::1]:3000", 8),
            ("localhost", 8),
            ("app.localhost:3000", 8),
            ("mylocalhost.de", 9),
            ("1.2.3.4.example.com", 9),
        ] {
            conn.execute("UPDATE website_event SET referrer_domain = ?1 WHERE session_id = 1", [domain]).unwrap();
            assert_eq!(stats_query(&conn, 1, &f).unwrap()["visitors"].as_i64().unwrap(), visitors, "{domain}");
        }

        let _ = std::fs::remove_file(&dir);
    }
}
