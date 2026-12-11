mod api;
mod bing;
mod config;
mod crypto;
mod db;
mod error;
mod favicon;
mod import;
mod ingest;
mod login_guard;
mod mail;
mod monitor;
mod pwa;
mod search;
mod state;
mod web;

use std::net::SocketAddr;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use axum::Router;
use axum::http::Method;
use axum::routing::{get, post};
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};

use crate::config::Config;
use crate::state::{AppState, AppStateInner};

fn load_or_create_secret(config: &Config) -> String {
    if !config.app_secret.is_empty() {
        return config.app_secret.clone();
    }
    let path = config.data_dir.join(".app_secret");
    if let Ok(s) = std::fs::read_to_string(&path) {
        let s = s.trim().to_string();
        if !s.is_empty() {
            return s;
        }
    }
    let secret = crypto::random_token(32);
    if let Err(e) = std::fs::write(&path, &secret) {
        tracing::warn!("could not persist generated APP_SECRET to {}: {e}", path.display());
    } else {
        tracing::info!("generated APP_SECRET and stored it in {}", path.display());
    }
    secret
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,tower_http=warn".into()),
        )
        .init();

    let config = Config::from_env();
    std::fs::create_dir_all(&config.data_dir).expect("create data directory");
    if let Some(parent) = config.db_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let secret = load_or_create_secret(&config);
    let secrets = crypto::Secrets::new(&secret);

    // Schema + initial admin
    {
        let conn = match db::open(&config.db_path, 2048) {
            Ok(c) => c,
            Err(e) => {
                tracing::error!(
                    "cannot open database {}: {e}. Is the data directory writable for this process \
                     (user id 1001 in the Docker image)?",
                    config.db_path.display()
                );
                std::process::exit(1);
            }
        };
        db::migrate(&conn).expect("migrate database");
        api::auth::ensure_admin(&conn, &config.default_admin_password).expect("create admin");
    }

    let writer_cache_kb = config.sqlite_cache_mb * 1024;
    // Analytics reads are mostly large range scans that the OS page cache serves well,
    // so readers get a smaller private cache than the writer.
    let reader_cache_kb = (config.sqlite_cache_mb * 1024 / 4).max(1024);
    let writer = ingest::writer::spawn(config.db_path.clone(), writer_cache_kb).expect("start writer");
    let pool = db::Db::new(&config.db_path, config.read_connections, reader_cache_kb).expect("open read pool");
    let geo = ingest::geo::Geo::new(config.geo_db_path.as_deref(), config.skip_location_headers);
    let tracker_js = web::build_tracker(&config.collect_endpoint, &std::env::var("COLLECT_API_HOST").unwrap_or_default());

    let state: AppState = Arc::new(AppStateInner {
        config: config.clone(),
        db: pool,
        secrets,
        geo,
        writer,
        websites: RwLock::new(Default::default()),
        tracker_js,
        discover: AtomicBool::new(false),
        discover_lock: tokio::sync::Mutex::new(()),
        import_status: Mutex::new(import::ImportStatus { state: "idle".into(), ..Default::default() }),
        monitor: Default::default(),
        search: Default::default(),
        bing: Default::default(),
        login_guard: Default::default(),
    });
    state.reload_websites().await.expect("load websites");

    // "Discover website IDs" mode: stored setting, falling back to DISCOVER_WEBSITES.
    let default_discover = config.discover_websites;
    let discover = state
        .db
        .run(move |conn| {
            Ok(db::get_kv(conn, "setting", api::settings::DISCOVER_KEY)?.map(|v| v == "1").unwrap_or(default_discover))
        })
        .await
        .unwrap_or(default_discover);
    state.set_discover(discover);
    if discover {
        tracing::info!("website discovery mode is enabled");
    }

    // One-time Umami migration from a mounted pg_dump.
    if let Some(path) = &config.umami_import_path {
        import::spawn(state.clone(), path.clone(), writer_cache_kb);
    }

    // Uptime and PageSpeed monitoring.
    monitor::spawn(state.clone());
    // Google Search Console sync (only does something once a key is stored).
    search::spawn(state.clone());
    // Bing Webmaster Tools sync (only does something once an API key is stored).
    bing::spawn(state.clone());

    // Optional data retention, checked every 6 hours.
    if let Some(days) = config.retention_days {
        let st = state.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(6 * 3600));
            loop {
                tick.tick().await;
                let before = db::now_ms() - days as i64 * 86_400_000;
                let _ = st.writer.send(ingest::WriteOp::Retention { before }).await;
            }
        });
    }

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers(Any)
        .max_age(Duration::from_secs(config.cors_max_age));

    let mut app: Router<AppState> = Router::new()
        .route("/api/send", post(ingest::collect::send))
        .route("/api/batch", post(ingest::collect::batch));
    if config.collect_endpoint != "/api/send" && config.collect_endpoint != "/api/batch" {
        app = app.route(&config.collect_endpoint, post(ingest::collect::send));
    }
    for name in &config.tracker_script_names {
        app = app.route(&format!("/{name}"), get(web::tracker));
    }
    let app = app
        .route("/api/websites/{id}/favicon", get(favicon::favicon))
        .route("/api/favicon/{domain}", get(favicon::referrer_favicon))
        .route("/manifest.webmanifest", get(pwa::manifest))
        .route("/app-icon.png", get(pwa::icon))
        .merge(api::router())
        .fallback(web::static_handler)
        .layer(CompressionLayer::new())
        .layer(cors)
        .with_state(state.clone());

    let addr: SocketAddr = format!("{}:{}", config.host, config.port).parse().expect("valid listen address");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind listen address");
    tracing::info!("rustytracking listening on http://{addr} (database: {})", config.db_path.display());

    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("server error");

    // Let the writer drain queued events before exiting.
    drop(state);
    tokio::time::sleep(Duration::from_millis(300)).await;
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("shutting down");
}
