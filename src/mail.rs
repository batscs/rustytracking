//! Outgoing e-mail over SMTP. Configured once by an admin (Settings → Email) and
//! used by any feature that needs to send mail (today: monitoring alerts).

use std::time::Duration;

use crate::db;

pub const KEY_SMTP_HOST: &str = "smtp_host";
pub const KEY_SMTP_PORT: &str = "smtp_port";
pub const KEY_SMTP_USER: &str = "smtp_user";
pub const KEY_SMTP_PASS: &str = "smtp_pass";
pub const KEY_SMTP_FROM: &str = "smtp_from";
pub const KEY_SMTP_SECURITY: &str = "smtp_security";

#[derive(Default, Clone)]
pub struct SmtpConfig {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub pass: String,
    pub from: String,
    /// "tls" (implicit TLS, 465), "starttls" (587) or "none" (25).
    pub security: String,
}

impl SmtpConfig {
    pub fn is_configured(&self) -> bool {
        !self.host.is_empty() && !(self.from.is_empty() && self.user.is_empty())
    }
}

pub fn load(conn: &rusqlite::Connection) -> rusqlite::Result<SmtpConfig> {
    let get = |k: &str| db::get_kv(conn, "setting", k).map(|v| v.unwrap_or_default());
    let security = get(KEY_SMTP_SECURITY)?;
    let port = get(KEY_SMTP_PORT)?.parse().ok();
    Ok(SmtpConfig {
        host: get(KEY_SMTP_HOST)?,
        port: port.unwrap_or(match security.as_str() {
            "tls" => 465,
            "none" => 25,
            _ => 587,
        }),
        user: get(KEY_SMTP_USER)?,
        pass: get(KEY_SMTP_PASS)?,
        from: get(KEY_SMTP_FROM)?,
        security: if security.is_empty() { "starttls".into() } else { security },
    })
}

/// Splits a free-form recipient list ("a@x.de, b@y.de").
pub fn parse_list(s: &str) -> Vec<String> {
    s.split([',', ';', '\n', ' ']).map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect()
}

/// Sends a plain-text mail. Blocking: call from `spawn_blocking`.
pub fn send(cfg: &SmtpConfig, to: &[String], subject: &str, body: &str) -> Result<(), String> {
    use lettre::message::header::ContentType;
    use lettre::transport::smtp::authentication::Credentials;
    use lettre::{Message, SmtpTransport, Transport};

    if cfg.host.is_empty() {
        return Err("SMTP is not configured (Settings → Email)".into());
    }
    if to.is_empty() {
        return Err("no recipients".into());
    }
    let from = if cfg.from.is_empty() { cfg.user.clone() } else { cfg.from.clone() };
    let mut builder = Message::builder()
        .from(from.parse().map_err(|e| format!("invalid sender '{from}': {e}"))?)
        .subject(subject)
        .header(ContentType::TEXT_PLAIN);
    for t in to {
        builder = builder.to(t.parse().map_err(|e| format!("invalid recipient '{t}': {e}"))?);
    }
    let email = builder.body(body.to_string()).map_err(|e| e.to_string())?;
    let transport = match cfg.security.as_str() {
        "tls" => SmtpTransport::relay(&cfg.host).map_err(|e| e.to_string())?,
        "none" => SmtpTransport::builder_dangerous(&cfg.host),
        _ => SmtpTransport::starttls_relay(&cfg.host).map_err(|e| e.to_string())?,
    };
    let mut transport = transport.port(cfg.port).timeout(Some(Duration::from_secs(15)));
    if !cfg.user.is_empty() {
        transport = transport.credentials(Credentials::new(cfg.user.clone(), cfg.pass.clone()));
    }
    transport.build().send(&email).map(|_| ()).map_err(|e| e.to_string())
}
