//! User agent parsing. Browser and OS names follow the `detect-browser` package
//! that Umami uses, so stored values (and icons) are identical to Umami's.

use std::sync::LazyLock;

use regex::Regex;

struct Rule {
    name: &'static str,
    re: Regex,
    /// Emulates detect-browser's `(?!Chrom.*OPR)` lookahead.
    not_opera: bool,
}

fn rule(name: &'static str, re: &str) -> Rule {
    Rule { name, re: Regex::new(re).expect("valid browser regex"), not_opera: false }
}

static BROWSER_RULES: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    let mut chromium_webview = rule("chromium-webview", r"wv\).*Chrom(?:e|ium)/([0-9.]+)(?:\s|$)");
    chromium_webview.not_opera = true;
    let mut chrome = rule("chrome", r"Chrom(?:e|ium)/([0-9.]+)(?:\s|$)");
    chrome.not_opera = true;
    vec![
        rule("aol", r"AOLShield/([0-9._]+)"),
        rule("edge", r"Edge/([0-9._]+)"),
        rule("edge-ios", r"EdgiOS/([0-9._]+)"),
        rule("yandexbrowser", r"YaBrowser/([0-9._]+)"),
        rule("kakaotalk", r"KAKAOTALK\s([0-9.]+)"),
        rule("samsung", r"SamsungBrowser/([0-9.]+)"),
        rule("silk", r"\bSilk/([0-9._-]+)\b"),
        rule("miui", r"MiuiBrowser/([0-9.]+)$"),
        rule("beaker", r"BeakerBrowser/([0-9.]+)"),
        rule("edge-chromium", r"EdgA?/([0-9.]+)"),
        chromium_webview,
        chrome,
        rule("phantomjs", r"PhantomJS/([0-9.]+)(?:\s|$)"),
        rule("crios", r"CriOS/([0-9.]+)(?:\s|$)"),
        rule("firefox", r"Firefox/([0-9.]+)(?:\s|$)"),
        rule("fxios", r"FxiOS/([0-9.]+)"),
        rule("opera-mini", r"Opera Mini.*Version/([0-9.]+)"),
        rule("opera", r"Opera/([0-9.]+)(?:\s|$)"),
        rule("opera", r"OPR/([0-9.]+)(?:\s|$)"),
        rule("pie", r"^Microsoft Pocket Internet Explorer/(\d+\.\d+)$"),
        rule("pie", r"^Mozilla/\d\.\d+\s\(compatible;\s(?:MSP?IE|MSInternet Explorer) (\d+\.\d+);.*Windows CE.*\)$"),
        rule("netfront", r"^Mozilla/\d\.\d+.*NetFront/(\d.\d)"),
        rule("ie", r"Trident/7\.0.*rv:([0-9.]+).*\).*Gecko$"),
        rule("ie", r"MSIE\s([0-9.]+);.*Trident/[4-7].0"),
        rule("ie", r"MSIE\s(7\.0)"),
        rule("bb10", r"BB10;\sTouch.*Version/([0-9.]+)"),
        rule("android", r"Android\s([0-9.]+)"),
        rule("ios", r"Version/([0-9._]+).*Mobile.*Safari.*"),
        rule("safari", r"Version/([0-9._]+).*Safari"),
        rule("facebook", r"FB[AS]V/([0-9.]+)"),
        rule("instagram", r"Instagram\s([0-9.]+)"),
        rule("ios-webview", r"AppleWebKit/([0-9.]+).*Mobile"),
        rule("ios-webview", r"AppleWebKit/([0-9.]+).*Gecko\)$"),
        rule("curl", r"^curl/([0-9.]+)$"),
        rule("searchbot", r"(?i)alexa|bot|crawl(er|ing)|facebookexternalhit|feedburner|google web preview|nagios|postrank|pingdom|slurp|spider|yahoo!|yandex"),
    ]
});

static OS_RULES: LazyLock<Vec<(&'static str, Regex)>> = LazyLock::new(|| {
    [
        ("iOS", r"iP(hone|od|ad)"),
        ("Android OS", r"Android"),
        ("BlackBerry OS", r"BlackBerry|BB10"),
        ("Windows Mobile", r"IEMobile"),
        ("Amazon OS", r"Kindle"),
        ("Windows 3.11", r"Win16"),
        ("Windows 95", r"(Windows 95)|(Win95)|(Windows_95)"),
        ("Windows 98", r"(Windows 98)|(Win98)"),
        ("Windows 2000", r"(Windows NT 5.0)|(Windows 2000)"),
        ("Windows XP", r"(Windows NT 5.1)|(Windows XP)"),
        ("Windows Server 2003", r"(Windows NT 5.2)"),
        ("Windows Vista", r"(Windows NT 6.0)"),
        ("Windows 7", r"(Windows NT 6.1)"),
        ("Windows 8", r"(Windows NT 6.2)"),
        ("Windows 8.1", r"(Windows NT 6.3)"),
        ("Windows 10", r"(Windows NT 10.0)"),
        ("Windows ME", r"Windows ME"),
        ("Windows CE", r"Windows CE|WinCE|Microsoft Pocket Internet Explorer"),
        ("Open BSD", r"OpenBSD"),
        ("Sun OS", r"SunOS"),
        ("Chrome OS", r"CrOS"),
        ("Linux", r"(Linux)|(X11)"),
        ("Mac OS", r"(Mac_PowerPC)|(Macintosh)"),
        ("QNX", r"QNX"),
        ("BeOS", r"BeOS"),
        ("OS/2", r"OS/2"),
    ]
    .into_iter()
    .map(|(n, r)| (n, Regex::new(r).expect("valid os regex")))
    .collect()
});

static BOT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(bot\b|bot[/_;\s-]|crawl|spider|slurp|scrap|headless|lighthouse|pingdom|uptime|monitor|statuscake|gtmetrix|pagespeed|google-inspectiontool|googleother|bingpreview|facebookexternalhit|facebookcatalog|embedly|quora link preview|whatsapp|telegrambot|discordbot|slackbot|skypeuripreview|vkshare|w3c_validator|curl/|wget/|python-requests|python-urllib|aiohttp|httpx|go-http-client|java/|okhttp|axios/|node-fetch|undici|libwww|httpclient|phantomjs|selenium|puppeteer|playwright|cypress|electron/.*\bheadless|ahrefs|semrush|mj12|dotbot|petalbot|bytespider|gptbot|claudebot|anthropic-ai|ccbot|perplexitybot|amazonbot|applebot|duckduckbot|yandex(bot|images)|baiduspider|sogou|exabot|seznambot|dataprovider|feedfetcher|feedly|newsblur|archive\.org_bot|ia_archiver|preview|validator|checker|zgrab|masscan|nmap|nuclei|httrack)",
    )
    .expect("valid bot regex")
});

static MOBILE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)iPhone|iPod|Android.*Mobile|Mobile.*Firefox|Windows Phone|IEMobile|BlackBerry|BB10|Opera Mini|webOS|Mobi").unwrap()
});
static TABLET_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)iPad|Tablet|Kindle|Silk|PlayBook|Nexus (7|9|10)|SM-T\d|Tab\b").unwrap()
});
static ANDROID_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)Android").unwrap());
static TV_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)SmartTV|SMART-TV|HbbTV|AppleTV|GoogleTV|CrKey|Roku|BRAVIA|NetCast|Tizen.*TV|Web0S|AFT[A-Z]|Android TV").unwrap()
});
static CONSOLE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)PlayStation|Xbox|Nintendo|OUYA").unwrap());
static WEARABLE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)Watch|Glass\b").unwrap());
static XR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)OculusBrowser|Quest|Pico|VR\b|Vision Pro|visionOS").unwrap());

pub fn browser_name(ua: &str) -> Option<&'static str> {
    if ua.is_empty() {
        return None;
    }
    for r in BROWSER_RULES.iter() {
        if let Some(m) = r.re.find(ua) {
            if r.not_opera && ua[m.start()..].contains("OPR") {
                continue;
            }
            return Some(r.name);
        }
    }
    None
}

pub fn os_name(ua: &str) -> Option<&'static str> {
    OS_RULES.iter().find(|(_, re)| re.is_match(ua)).map(|(n, _)| *n)
}

/// Device type in the style of UAParser + Umami's laptop heuristic.
pub fn device(ua: &str, screen: Option<&str>) -> &'static str {
    let t = if XR_RE.is_match(ua) {
        "xr"
    } else if TV_RE.is_match(ua) {
        "smarttv"
    } else if CONSOLE_RE.is_match(ua) {
        "console"
    } else if WEARABLE_RE.is_match(ua) && MOBILE_RE.is_match(ua) {
        "wearable"
    } else if TABLET_RE.is_match(ua) || (ANDROID_RE.is_match(ua) && !MOBILE_RE.is_match(ua)) {
        "tablet"
    } else if MOBILE_RE.is_match(ua) {
        "mobile"
    } else {
        "desktop"
    };

    if t == "desktop"
        && let Some(screen) = screen.filter(|s| !s.is_empty()) {
            let width: u32 = screen.split('x').next().and_then(|w| w.trim().parse().ok()).unwrap_or(0);
            if width <= 1920 {
                return "laptop";
            }
        }
    t
}

pub fn is_bot(ua: &str) -> bool {
    ua.trim().is_empty() || BOT_RE.is_match(ua)
}

/// Logs each ignored, unrecognized user agent once (up to 200 distinct ones), so admins can
/// see which automated client was hitting the tracker.
pub fn log_unknown(ua: &str) {
    static SEEN: LazyLock<std::sync::Mutex<std::collections::HashSet<String>>> = LazyLock::new(Default::default);
    let ua: String = ua.chars().take(300).collect();
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    if seen.len() < 200 && seen.insert(ua.clone()) {
        tracing::info!("ignoring hits from unrecognized client (no browser/OS detected): {ua:?}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHROME_WIN: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    const EDGE: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
    const OPERA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0";
    const IPHONE: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
    const FIREFOX_MAC: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0";
    const ANDROID: &str = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    const GOOGLEBOT: &str = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

    #[test]
    fn browsers() {
        assert_eq!(browser_name(CHROME_WIN), Some("chrome"));
        assert_eq!(browser_name(EDGE), Some("edge-chromium"));
        assert_eq!(browser_name(OPERA), Some("opera"));
        assert_eq!(browser_name(IPHONE), Some("ios"));
        assert_eq!(browser_name(FIREFOX_MAC), Some("firefox"));
        assert_eq!(browser_name(ANDROID), Some("chrome"));
    }

    #[test]
    fn oses() {
        assert_eq!(os_name(CHROME_WIN), Some("Windows 10"));
        assert_eq!(os_name(IPHONE), Some("iOS"));
        assert_eq!(os_name(FIREFOX_MAC), Some("Mac OS"));
        assert_eq!(os_name(ANDROID), Some("Android OS"));
    }

    #[test]
    fn devices() {
        assert_eq!(device(CHROME_WIN, Some("1920x1080")), "laptop");
        assert_eq!(device(CHROME_WIN, Some("2560x1440")), "desktop");
        assert_eq!(device(IPHONE, Some("390x844")), "mobile");
        assert_eq!(device(ANDROID, Some("412x915")), "mobile");
    }

    #[test]
    fn bots() {
        assert!(is_bot(GOOGLEBOT));
        assert!(is_bot("curl/8.4.0"));
        assert!(!is_bot(CHROME_WIN));
        assert!(!is_bot(IPHONE));
    }
}
