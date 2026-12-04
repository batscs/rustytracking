pub mod collect;
pub mod geo;
pub mod ua;
pub mod writer;

use serde_json::Value;

pub const EVENT_TYPE_PAGEVIEW: i64 = 1;
pub const EVENT_TYPE_CUSTOM: i64 = 2;

pub const DATA_STRING: i64 = 1;
pub const DATA_NUMBER: i64 = 2;
pub const DATA_BOOLEAN: i64 = 3;
pub const DATA_DATE: i64 = 4;
pub const DATA_ARRAY: i64 = 5;

#[derive(Debug, Clone, Default)]
pub struct SessionRow {
    pub uuid: String,
    pub website: i64,
    pub browser: Option<String>,
    pub os: Option<String>,
    pub device: Option<String>,
    pub screen: Option<String>,
    pub language: Option<String>,
    pub country: Option<String>,
    pub region: Option<String>,
    pub city: Option<String>,
    pub distinct_id: Option<String>,
    pub bot: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Default)]
pub struct EventRow {
    pub website: i64,
    pub visit: i64,
    pub created_at: i64,
    pub event_type: i64,
    pub url_path: String,
    pub url_query: Option<String>,
    pub referrer_path: Option<String>,
    pub referrer_query: Option<String>,
    pub referrer_domain: Option<String>,
    pub page_title: Option<String>,
    pub hostname: Option<String>,
    pub event_name: Option<String>,
    pub tag: Option<String>,
    pub utm: [Option<String>; 5],
    pub click_ids: [Option<String>; 6],
}

#[derive(Debug, Clone)]
pub struct DataRow {
    pub key: String,
    pub string_value: Option<String>,
    pub number_value: Option<f64>,
    pub date_value: Option<i64>,
    pub data_type: i64,
}

#[derive(Debug)]
pub enum WriteOp {
    Event { session: SessionRow, event: EventRow, data: Vec<DataRow> },
    Identify { session: SessionRow, data: Vec<DataRow> },
    Engage { session: SessionRow },
    /// Delete all analytics for a website (reset); optionally the website row too.
    Purge { website: i64, delete_website: bool },
    /// Delete one session (by row id) with all its events and data.
    DeleteSession { session: i64 },
    /// Delete analytics older than the given timestamp (ms).
    Retention { before: i64 },
}

pub fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max { s.to_string() } else { s.chars().take(max).collect() }
}

pub fn opt_trunc(s: Option<&str>, max: usize) -> Option<String> {
    s.map(str::trim).filter(|s| !s.is_empty()).map(|s| truncate(s, max))
}

fn is_iso_date(s: &str) -> Option<i64> {
    if s.len() < 10 || !s.as_bytes()[0].is_ascii_digit() {
        return None;
    }
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.timestamp_millis())
}

/// Flattens event/session data the way Umami does (nested keys joined with `.`,
/// arrays stored as JSON strings, max 50 properties, strings max 500 chars).
pub fn flatten_data(value: &Value) -> Vec<DataRow> {
    let mut out = Vec::new();
    if let Value::Object(map) = value {
        flatten_into(&mut out, "", map, 0);
    }
    out.truncate(100);
    out
}

fn flatten_into(out: &mut Vec<DataRow>, prefix: &str, map: &serde_json::Map<String, Value>, depth: usize) {
    if depth > 8 {
        return;
    }
    for (k, v) in map {
        let key = truncate(&if prefix.is_empty() { k.clone() } else { format!("{prefix}.{k}") }, 500);
        let row = |data_type, s: Option<String>, n: Option<f64>, d: Option<i64>| DataRow {
            key: key.clone(),
            string_value: s,
            number_value: n,
            date_value: d,
            data_type,
        };
        match v {
            Value::Null => {}
            Value::Bool(b) => out.push(row(DATA_BOOLEAN, Some(b.to_string()), None, None)),
            Value::Number(n) => {
                let f = n.as_f64().unwrap_or(0.0);
                let rounded = (f * 10000.0).round() / 10000.0;
                out.push(row(DATA_NUMBER, Some(format_number(rounded)), Some(rounded), None))
            }
            Value::String(s) => match is_iso_date(s) {
                Some(ms) => out.push(row(DATA_DATE, Some(s.clone()), None, Some(ms))),
                None => out.push(row(DATA_STRING, Some(truncate(s, 500)), None, None)),
            },
            Value::Array(_) => out.push(row(DATA_ARRAY, Some(truncate(&v.to_string(), 500)), None, None)),
            Value::Object(inner) => flatten_into(out, &key, inner, depth + 1),
        }
    }
}

pub fn format_number(f: f64) -> String {
    if f.fract() == 0.0 && f.abs() < 1e15 { format!("{}", f as i64) } else { format!("{f}") }
}
