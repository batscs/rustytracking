use std::path::PathBuf;

use ipnet::IpNet;

/// Runtime configuration, read from environment variables.
/// Variable names follow Umami where an equivalent exists, so existing
/// deployments can reuse their env files.
#[derive(Clone, Debug)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub app_secret: String,
    pub tracker_script_names: Vec<String>,
    pub collect_endpoint: String,
    pub geo_db_path: Option<PathBuf>,
    pub ignore_ips: Vec<IpNet>,
    pub ignore_ips_exact: Vec<String>,
    pub disable_bot_check: bool,
    pub salt_rotation: Option<String>,
    pub enable_client_salt: bool,
    pub remove_trailing_slash: bool,
    pub skip_location_headers: bool,
    pub client_ip_header: Option<String>,
    pub retention_days: Option<u32>,
    pub cors_max_age: u64,
    pub default_admin_password: String,
    pub sqlite_cache_mb: i64,
    pub read_connections: usize,
    /// File or folder with a plain `pg_dump` of an Umami database to import once.
    pub umami_import_path: Option<PathBuf>,
    /// Initial value of the "discover website IDs" setting (the dashboard setting wins once saved).
    pub discover_websites: bool,
}

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn env_flag(name: &str) -> bool {
    matches!(env(name).as_deref(), Some(v) if v != "0" && !v.eq_ignore_ascii_case("false"))
}

impl Config {
    pub fn from_env() -> Self {
        let data_dir = PathBuf::from(env("DATA_DIR").unwrap_or_else(|| "./data".into()));
        let db_path = env("DATABASE_PATH")
            .map(PathBuf::from)
            .unwrap_or_else(|| data_dir.join("rustytracking.db"));

        let mut ignore_ips = Vec::new();
        let mut ignore_ips_exact = Vec::new();
        if let Some(list) = env("IGNORE_IP") {
            for item in list.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                if let Ok(net) = item.parse::<IpNet>() {
                    ignore_ips.push(net);
                } else {
                    ignore_ips_exact.push(item.to_string());
                }
            }
        }

        let tracker_script_names = env("TRACKER_SCRIPT_NAME")
            .map(|v| {
                v.split(',')
                    .map(|s| s.trim().trim_start_matches('/').to_string())
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
            })
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| vec!["script.js".to_string()]);

        let collect_endpoint = env("COLLECT_API_ENDPOINT")
            .map(|v| if v.starts_with('/') { v } else { format!("/{v}") })
            .unwrap_or_else(|| "/api/send".to_string());

        let geo_db_path = env("GEOLITE_DB_PATH").map(PathBuf::from).or_else(|| {
            [
                data_dir.join("GeoLite2-City.mmdb"),
                PathBuf::from("./geo/GeoLite2-City.mmdb"),
                PathBuf::from("/app/geo/GeoLite2-City.mmdb"),
            ]
            .into_iter()
            .find(|p| p.exists())
        });

        let umami_import_path = env("UMAMI_IMPORT_PATH").map(PathBuf::from).or_else(|| {
            [PathBuf::from("/app/import"), data_dir.join("import")].into_iter().find(|p| p.exists())
        });

        Config {
            umami_import_path,
            discover_websites: env_flag("DISCOVER_WEBSITES"),
            host: env("HOSTNAME").filter(|h| h.parse::<std::net::IpAddr>().is_ok()).unwrap_or_else(|| "0.0.0.0".into()),
            port: env("PORT").and_then(|p| p.parse().ok()).unwrap_or(3000),
            app_secret: env("APP_SECRET").unwrap_or_default(),
            data_dir,
            db_path,
            tracker_script_names,
            collect_endpoint,
            geo_db_path,
            ignore_ips,
            ignore_ips_exact,
            disable_bot_check: env_flag("DISABLE_BOT_CHECK"),
            salt_rotation: env("SALT_ROTATION"),
            enable_client_salt: env_flag("ENABLE_CLIENT_SALT"),
            remove_trailing_slash: env_flag("REMOVE_TRAILING_SLASH"),
            skip_location_headers: env_flag("SKIP_LOCATION_HEADERS"),
            client_ip_header: env("CLIENT_IP_HEADER").map(|h| h.to_ascii_lowercase()),
            retention_days: env("DATA_RETENTION_DAYS").and_then(|v| v.parse().ok()).filter(|d| *d > 0),
            cors_max_age: env("CORS_MAX_AGE").and_then(|v| v.parse().ok()).unwrap_or(86400),
            default_admin_password: env("DEFAULT_ADMIN_PASSWORD").unwrap_or_else(|| "umami".into()),
            sqlite_cache_mb: env("SQLITE_CACHE_MB").and_then(|v| v.parse().ok()).unwrap_or(16),
            read_connections: env("READ_CONNECTIONS").and_then(|v| v.parse().ok()).unwrap_or(4).max(1),
        }
    }
}
