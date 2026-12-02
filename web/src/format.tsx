import { useEffect, useState } from 'react';
import { getLang, locale, t } from './i18n';

/** Short number with one decimal at most, in the current locale (1.5 / 1,5). */
const short = (n: number, digits: number) => (+n.toFixed(digits)).toLocaleString(locale());

export function formatLongNumber(n: number) {
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e9) return t('{n}b', { n: short(n / 1e9, 1) });
  if (abs >= 1e6) return t('{n}m', { n: short(n / 1e6, 1) });
  if (abs >= 1e4) return t('{n}k', { n: short(n / 1e3, 0) });
  if (abs >= 1e3) return t('{n}k', { n: short(n / 1e3, 1) });
  return String(Math.round(n));
}

export function formatNumber(n: number) {
  return Number.isFinite(n) ? Math.round(n).toLocaleString(locale()) : '0';
}

export function formatShortTime(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return t('{h}h {m}m', { h, m });
  if (m) return t('{m}m {s}s', { m, s: sec });
  return t('{s}s', { s: sec });
}

const BROWSERS: Record<string, string> = {
  android: 'Android',
  aol: 'AOL',
  bb10: 'BlackBerry 10',
  beaker: 'Beaker',
  chrome: 'Chrome',
  'chromium-webview': 'Chrome (webview)',
  crios: 'Chrome (iOS)',
  curl: 'Curl',
  edge: 'Edge',
  'edge-chromium': 'Edge (Chromium)',
  'edge-ios': 'Edge (iOS)',
  facebook: 'Facebook',
  firefox: 'Firefox',
  fxios: 'Firefox (iOS)',
  ie: 'IE',
  instagram: 'Instagram',
  ios: 'iOS',
  'ios-webview': 'iOS (webview)',
  kakaotalk: 'KakaoTalk',
  miui: 'MIUI',
  netfront: 'NetFront',
  opera: 'Opera',
  'opera-mini': 'Opera Mini',
  phantomjs: 'PhantomJS',
  pie: 'Pocket IE',
  safari: 'Safari',
  samsung: 'Samsung',
  searchbot: 'Searchbot',
  silk: 'Silk',
  yandexbrowser: 'Yandex',
};

const OS_NAMES: Record<string, string> = {
  'Android OS': 'Android',
  'Chrome OS': 'ChromeOS',
  'Mac OS': 'macOS',
  'Sun OS': 'SunOS',
  'Windows 10': 'Windows 10/11',
};

export const CHANNELS: Record<string, string> = {
  direct: 'Direct',
  referral: 'Referral',
  affiliate: 'Affiliate',
  email: 'Email',
  sms: 'SMS',
  llm: 'AI assistants',
  paidAds: 'Paid ads',
  organicSearch: 'Organic search',
  paidSearch: 'Paid search',
  organicSocial: 'Organic social',
  paidSocial: 'Paid social',
  organicShopping: 'Organic shopping',
  paidShopping: 'Paid shopping',
  organicVideo: 'Organic video',
  paidVideo: 'Paid video',
};

const DEVICES: Record<string, string> = {
  desktop: 'Desktop',
  laptop: 'Laptop',
  tablet: 'Tablet',
  mobile: 'Mobile',
  smarttv: 'Smart TV',
  console: 'Console',
  wearable: 'Wearable',
  xr: 'XR',
  embedded: 'Embedded',
};

/** Translated country/language names, created per language (a shared dashboard can switch it after load). */
const displayNames: Record<string, Intl.DisplayNames | null> = {};
function names(type: 'region' | 'language') {
  const key = `${getLang()}:${type}`;
  if (!(key in displayNames)) {
    try {
      displayNames[key] = new Intl.DisplayNames([getLang()], { type });
    } catch {
      displayNames[key] = null; // old browser
    }
  }
  return displayNames[key];
}

export function countryName(code?: string | null) {
  if (!code) return t('Unknown');
  try {
    return names('region')?.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

export function languageName(code?: string | null) {
  if (!code) return t('Unknown');
  try {
    return names('language')?.of(code) ?? code;
  } catch {
    return code;
  }
}

let subdivisions: Record<string, string> | null = null;
let subdivisionsPromise: Promise<void> | null = null;

export function useSubdivisions() {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (subdivisions) return;
    subdivisionsPromise ??= fetch('/iso-3166-2.json')
      .then(r => r.json())
      .then(d => {
        subdivisions = d;
      })
      .catch(() => {
        subdivisions = {};
      });
    subdivisionsPromise.then(() => setTick(n => n + 1));
  }, []);
  return subdivisions;
}

export function regionName(code?: string | null) {
  if (!code) return t('Unknown');
  return subdivisions?.[code] ?? code;
}

const osIcon = (os: string) => os.toLowerCase().replace(/\W/g, '-');

/** Icon of a referrer domain, fetched and cached by the server; ◎ when there is none. */
function ReferrerIcon({ domain }: { domain: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) {
    return (
      <span className="globe" aria-hidden>
        ◎
      </span>
    );
  }
  return <img className="metric-icon" src={`/api/favicon/${encodeURIComponent(domain)}`} alt="" loading="lazy" onError={() => setFailed(true)} />;
}

function Icon({ src, round }: { src: string; round?: boolean }) {
  return (
    <img
      className={`metric-icon${round ? ' round' : ''}`}
      src={src}
      alt=""
      loading="lazy"
      onError={e => {
        (e.target as HTMLImageElement).style.visibility = 'hidden';
      }}
    />
  );
}

export function Flag({ code }: { code?: string | null }) {
  return <Icon src={`/images/country/${(code || 'xx').toLowerCase()}.png`} />;
}

/** Human label (with icon) for a metric value. */
export function MetricLabel({ type, value, country }: { type: string; value: string | null; country?: string | null }) {
  const v = value ?? '';
  switch (type) {
    case 'browser':
      return (
        <span className="metric-label">
          <Icon src={`/images/browser/${v || 'unknown'}.png`} />
          {BROWSERS[v] ?? (v || t('Unknown'))}
        </span>
      );
    case 'os':
      return (
        <span className="metric-label">
          <Icon src={`/images/os/${osIcon(v || 'unknown')}.png`} />
          {OS_NAMES[v] ?? (v || t('Unknown'))}
        </span>
      );
    case 'device':
      return (
        <span className="metric-label">
          <Icon src={`/images/device/${v || 'unknown'}.png`} />
          {DEVICES[v] ? t(DEVICES[v]) : v || t('Unknown')}
        </span>
      );
    case 'country':
      return (
        <span className="metric-label">
          <Flag code={v} />
          {countryName(v)}
        </span>
      );
    case 'region':
      return (
        <span className="metric-label">
          <Flag code={country ?? v.split('-')[0]} />
          {regionName(v)}
        </span>
      );
    case 'city':
      return (
        <span className="metric-label">
          <Flag code={country} />
          {v || t('Unknown')}
        </span>
      );
    case 'language':
      return <span className="metric-label">{languageName(v)}</span>;
    case 'channel':
      return <span className="metric-label">{CHANNELS[v] ? t(CHANNELS[v]) : v}</span>;
    case 'referrer':
    case 'domain':
      return (
        <span className="metric-label">
          <ReferrerIcon domain={v} />
          <a href={`https://${v}`} target="_blank" rel="noreferrer noopener" onClick={e => e.stopPropagation()}>
            {v}
          </a>
        </span>
      );
    case 'website':
      return <span className="metric-label">{v}</span>;
    default:
      return <span className="metric-label mono-ish">{v || t('(none)')}</span>;
  }
}

export function browserLabel(v?: string | null) {
  return (v && BROWSERS[v]) || v || t('Unknown');
}
export function osLabel(v?: string | null) {
  return (v && OS_NAMES[v]) || v || t('Unknown');
}
export function deviceLabel(v?: string | null) {
  return (v && DEVICES[v] && t(DEVICES[v])) || v || t('Unknown');
}
/** Display name of a channel key (organicSearch → “Organic search”), translated. */
export function channelLabel(v?: string | null) {
  return (v && CHANNELS[v] && t(CHANNELS[v])) || v || t('Unknown');
}
export { osIcon };
