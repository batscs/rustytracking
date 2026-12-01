//! Location lookup: CDN headers first (Cloudflare, Vercel, CloudFront, EdgeOne),
//! then an optional MaxMind GeoLite2 database that is memory-mapped (the OS page
//! cache holds it, not the process heap).

use std::net::IpAddr;
use std::path::Path;

use axum::http::HeaderMap;
use maxminddb::{Mmap, Reader, geoip2};

#[derive(Default, Debug, Clone)]
pub struct Location {
    pub country: Option<String>,
    pub region: Option<String>,
    pub city: Option<String>,
}

pub struct Geo {
    reader: Option<Reader<Mmap>>,
    skip_headers: bool,
}

const PROVIDER_HEADERS: [(&str, &str, &str); 4] = [
    ("cf-ipcountry", "cf-region-code", "cf-ipcity"),
    ("x-vercel-ip-country", "x-vercel-ip-country-region", "x-vercel-ip-city"),
    ("cloudfront-viewer-country", "cloudfront-viewer-country-region", "cloudfront-viewer-city"),
    ("eo-ipcountry", "eo-region-code", "eo-ipcity"),
];

fn region_code(country: Option<&str>, region: Option<&str>) -> Option<String> {
    match (country, region) {
        (Some(c), Some(r)) if !c.is_empty() && !r.is_empty() => {
            Some(if r.contains('-') { r.to_string() } else { format!("{c}-{r}") })
        }
        _ => None,
    }
}

fn header(headers: &HeaderMap, name: &str) -> Option<String> {
    let v = headers.get(name)?;
    // Header values are latin1 on the wire; decode UTF-8 bytes leniently.
    let s = String::from_utf8_lossy(v.as_bytes()).trim().to_string();
    let s = url::form_urlencoded::parse(format!("v={s}").as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or(s);
    if s.is_empty() { None } else { Some(s) }
}

pub fn is_local_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified(),
        IpAddr::V6(v6) => {
            v6.is_loopback() || v6.is_unspecified() || (v6.segments()[0] & 0xfe00) == 0xfc00 || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

impl Geo {
    pub fn new(path: Option<&Path>, skip_headers: bool) -> Self {
        let reader = path.and_then(|p| {
            // SAFETY: the database file is read-only and not modified while mapped.
            match unsafe { Reader::open_mmap(p) } {
                Ok(r) => {
                    tracing::info!("GeoIP database loaded from {}", p.display());
                    Some(r)
                }
                Err(e) => {
                    tracing::warn!("could not open GeoIP database {}: {e}", p.display());
                    None
                }
            }
        });
        if reader.is_none() {
            tracing::info!("no GeoIP database configured; locations only come from CDN headers");
        }
        Geo { reader, skip_headers }
    }

    pub fn lookup(&self, ip: Option<IpAddr>, headers: &HeaderMap) -> Location {
        let Some(ip) = ip else { return Location::default() };
        if is_local_ip(&ip) {
            return Location::default();
        }

        if !self.skip_headers {
            for (c, r, ci) in PROVIDER_HEADERS {
                if let Some(country) = header(headers, c) {
                    if country == "XX" || country == "T1" {
                        break;
                    }
                    let region = header(headers, r);
                    return Location {
                        region: region_code(Some(&country), region.as_deref()),
                        city: header(headers, ci),
                        country: Some(country),
                    };
                }
            }
        }

        let Some(reader) = &self.reader else { return Location::default() };
        let Ok(result) = reader.lookup(ip) else { return Location::default() };
        let Ok(Some(city)) = result.decode::<geoip2::City>() else { return Location::default() };

        let country = city.country.iso_code.or(city.registered_country.iso_code).map(str::to_string);
        let region = city.subdivisions.first().and_then(|s| s.iso_code);
        Location {
            region: region_code(country.as_deref(), region),
            city: city.city.names.english.map(str::to_string),
            country,
        }
    }
}
