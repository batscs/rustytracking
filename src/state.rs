use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use tokio::sync::mpsc;

use crate::config::Config;
use crate::crypto::Secrets;
use crate::db::Db;
use crate::error::AppError;
use crate::ingest::WriteOp;
use crate::ingest::geo::Geo;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum BotFilter {
    Off,
    Balanced,
    #[default]
    Strict,
}

impl BotFilter {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "off" | "0" | "false" | "none" | "raw" => Some(Self::Off),
            "balanced" => Some(Self::Balanced),
            "strict" => Some(Self::Strict),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Balanced => "balanced",
            Self::Strict => "strict",
        }
    }
}

/// Website metadata kept in memory for fast ingest checks. Websites are few and small.
#[derive(Clone, Debug)]
pub struct WebsiteInfo {
    pub id: i64,
    pub uuid: String,
    pub user_id: Option<String>,
    pub allowed_domains: Vec<String>,
    pub reset_at: Option<i64>,
    /// Public read-only share id, if sharing is on.
    pub share_id: Option<String>,
    /// Pages a share link may open besides the overview; None = all.
    pub share_pages: Option<Vec<String>>,
    /// Privacy mode for shared sessions (coarsens timestamps, hides browser/OS/screen/language/id).
    pub share_session_privacy: bool,
    /// Default bot filter mode (`strict`, `balanced` or `off`).
    pub bot_filter: BotFilter,
    /// Discovered via "discover website IDs" mode and not yet approved.
    pub pending: bool,
    /// Users with read-only access besides the owner.
    pub viewers: Vec<String>,
}

/// Pages of a website dashboard that can be hidden from a share link (overview always shows).
/// `sessions`, `search`, `bing`, `seo` and `reports` are opt-in: a link without an explicit page list does not show them.
pub const SHARE_PAGES: [&str; 11] = [
    "events",
    "conversions",
    "journeys",
    "sessions",
    "realtime",
    "reports",
    "uptime",
    "performance",
    "search",
    "bing",
    "seo",
];

pub fn parse_share_pages(s: &str) -> Vec<String> {
    s.split(',').map(str::trim).filter(|p| SHARE_PAGES.contains(p)).map(String::from).collect()
}

impl WebsiteInfo {
    /// Whether a share link of this website may open `page`.
    pub fn shares_page(&self, page: &str) -> bool {
        match &self.share_pages {
            None => page != "sessions" && page != "search" && page != "bing" && page != "seo" && page != "reports",
            Some(p) => p.iter().any(|x| x == page),
        }
    }

    /// Checks a hostname against the optional allow-list.
    /// `example.com` matches `example.com` and `www.example.com`;
    /// `*.example.com` matches the apex and every subdomain.
    pub fn host_allowed(&self, host: &str) -> bool {
        if self.allowed_domains.is_empty() {
            return true;
        }
        let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
        let host = host.split(':').next().unwrap_or("");
        self.allowed_domains.iter().any(|pattern| {
            if let Some(base) = pattern.strip_prefix("*.") {
                host == base || host.ends_with(&format!(".{base}"))
            } else {
                host == pattern || host.strip_prefix("www.") == Some(pattern.as_str())
            }
        })
    }
}

pub fn parse_allowed_domains(raw: Option<&str>) -> Vec<String> {
    raw.unwrap_or("")
        .split([',', '\n', ' ', ';'])
        .map(|s| {
            let s = s.trim().to_ascii_lowercase();
            let s = s.trim_start_matches("https://").trim_start_matches("http://");
            s.split('/').next().unwrap_or("").to_string()
        })
        .filter(|s| !s.is_empty())
        .collect()
}

pub struct AppStateInner {
    pub config: Config,
    pub db: Db,
    pub secrets: Secrets,
    pub geo: Geo,
    pub writer: mpsc::Sender<WriteOp>,
    pub websites: RwLock<HashMap<String, WebsiteInfo>>,
    pub tracker_js: String,
    /// Accept unknown website IDs and register them as pending websites.
    pub discover: AtomicBool,
    /// Serializes creation of discovered websites.
    pub discover_lock: tokio::sync::Mutex<()>,
    pub import_status: Mutex<crate::import::ImportStatus>,
    pub monitor: crate::monitor::MonitorControl,
    pub search: crate::search::SearchControl,
    pub bing: crate::bing::BingControl,
    pub login_guard: crate::login_guard::LoginGuard,
}

pub type AppState = Arc<AppStateInner>;

impl AppStateInner {
    pub fn website(&self, uuid: &str) -> Option<WebsiteInfo> {
        self.websites.read().unwrap().get(&uuid.to_ascii_lowercase()).cloned()
    }

    pub fn discover_enabled(&self) -> bool {
        self.discover.load(Ordering::Relaxed)
    }

    pub fn set_discover(&self, on: bool) {
        self.discover.store(on, Ordering::Relaxed)
    }

    pub async fn reload_websites(&self) -> Result<(), AppError> {
        let list = self
            .db
            .run(|conn| {
                let default_bf = crate::api::settings::load_default_bot_filter(conn)?;
                let mut stmt = conn.prepare(
                    "SELECT id, website_id, user_id, allowed_domains, reset_at, pending, share_id, share_pages, bot_filter, custom_bot_filter, share_session_privacy FROM website WHERE deleted_at IS NULL",
                )?;
                let rows = stmt
                    .query_map([], |r| {
                        let allowed: Option<String> = r.get(3)?;
                        let bf: Option<String> = r.get(8)?;
                        let custom_bf = r.get::<_, i64>(9)? != 0;
                        let bot_filter = if custom_bf {
                            bf.as_deref().and_then(BotFilter::parse).unwrap_or(default_bf)
                        } else {
                            default_bf
                        };
                        Ok(WebsiteInfo {
                            id: r.get(0)?,
                            uuid: r.get::<_, String>(1)?.to_ascii_lowercase(),
                            user_id: r.get(2)?,
                            allowed_domains: parse_allowed_domains(allowed.as_deref()),
                            reset_at: r.get(4)?,
                            pending: r.get::<_, i64>(5)? != 0,
                            share_id: r.get(6)?,
                            share_pages: r.get::<_, Option<String>>(7)?.map(|s| parse_share_pages(&s)),
                            share_session_privacy: r.get::<_, i64>(10)? != 0,
                            bot_filter,
                            viewers: Vec::new(),
                        })
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                let mut rows = rows;
                let mut stmt = conn.prepare("SELECT website_id, user_id FROM website_user")?;
                let pairs = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?.collect::<Result<Vec<_>, _>>()?;
                for (wid, uid) in pairs {
                    if let Some(w) = rows.iter_mut().find(|w| w.id == wid) {
                        w.viewers.push(uid);
                    }
                }
                Ok(rows)
            })
            .await?;
        let map = list.into_iter().map(|w| (w.uuid.clone(), w)).collect();
        *self.websites.write().unwrap() = map;
        Ok(())
    }
}
