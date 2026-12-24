import '@fontsource/gelasio/latin-700.css';
import '@fontsource/gelasio/latin-ext-700.css';
import { CSSProperties, FunctionComponent, ReactNode, createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { channelLabel, countryName, deviceLabel, formatNumber, formatShortTime } from '../format';
import { Lang, getLang, locale, t, withLang } from '../i18n';
import { fmtDuration } from '../pages/Monitoring';
import type { ReportBrand } from '../reportBrand';

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

type Stats = { pageviews: number; visitors: number; visits: number; bounces: number; totaltime: number };
type ListRow = { x: string; y: number; prev: number };
type SearchAgg = { clicks: number; impressions: number; ctr: number; position: number };
type UptimeAgg = { monitored: boolean; availability: number | null; incidents: number; downtimeMs: number; maintenance: number };
type SearchTerm = {
  query: string;
  clicks: number;
  impressions: number;
  position: number;
  prevClicks: number | null;
  prevImpressions: number | null;
  prevPosition: number | null;
  page: string | null;
  brand: boolean;
};

export type ReportData = {
  website: { id: string; name: string; domain: string | null };
  stats: Stats;
  compareStats: Stats;
  buckets: { unit: Unit; rows: { from: string; to: string; visitors: number }[] } | null;
  sources: (ListRow & { channel: string })[];
  lists: Record<'path' | 'entry' | 'channel' | 'referrer' | 'country' | 'device' | 'event', ListRow[]>;
  conversions: {
    visitors: number;
    converted: number;
    prevVisitors: number;
    prevConverted: number;
    goals: { name: string; converted: number; prev: number }[];
    channels: { x: string; visitors: number; converted: number; prev: number }[];
  } | null;
  search: {
    hasData: boolean;
    current: SearchAgg;
    previous: SearchAgg;
    queries: SearchTerm[];
    dataUntil: string | null;
    effectiveEnd: string | null;
  } | null;
  uptime: { current: UptimeAgg; previous: UptimeAgg } | null;
  /** The last twelve weeks or months. Only sent when the section is chosen, like `bots`. */
  trend: {
    unit: 'month' | 'week';
    rows: { from: string; to: string; visitors: number; visits: number; pageviews: number; clicks: number | null }[];
    /** First day measured, when the first bar is not a whole one. */
    since?: string | null;
    /** Today, while the last bar is still running. */
    until?: string | null;
  } | null;
  bots: {
    all: number;
    real: number;
    prevAll: number;
    prevReal: number;
    buckets: { unit: Unit; rows: { from: string; to: string; visitors: number; real: number }[] } | null;
    countries: { x: string; y: number }[];
    /** Whether the other figures of the report leave them out. */
    excluded: boolean;
  } | null;
  /** Visits by weekday (Monday first) and hour, and how often each weekday occurs. */
  times: { grid: number[][]; days: number[] } | null;
  /** Towns in Germany, Austria and Switzerland. */
  places: { known: number; visitors: number; count: number; rows: (ListRow & { country: string })[] } | null;
  /** Bots that name themselves are recorded as well (DISABLE_BOT_CHECK). */
  declaredBots: boolean;
  contact: Contact | null;
  /** Company from the contact, printed as the report's author. */
  company?: string | null;
};
type Unit = 'day' | 'week' | 'month';
export type Contact = { email: string; name: string; company: string; website: string };

export const REPORT_MODULES = [
  'sources',
  'pages',
  'devices',
  'countries',
  'places',
  'goals',
  'enquiries',
  'events',
  'search',
  'uptime',
  'trend',
  'times',
  'bots',
  'glossary',
  'checklist',
  'thanks',
] as const;
/** Only worked out by the server when the report shows them. */
export const ON_REQUEST: ReportModule[] = ['trend', 'times', 'places', 'bots'];
export type ReportModule = (typeof REPORT_MODULES)[number];
export const DEFAULT_MODULES: ReportModule[] = [
  'sources',
  'pages',
  'devices',
  'countries',
  'places',
  'goals',
  'search',
  'trend',
  'times',
  'bots',
  'glossary',
  'checklist',
  'thanks',
];
export const MODULE_LABELS: Record<ReportModule, string> = {
  sources: 'Origin of visitors',
  pages: 'Pages',
  devices: 'Devices',
  countries: 'Countries',
  places: 'Places',
  goals: 'Goals reached',
  enquiries: 'Enquiries by source',
  events: 'Events',
  search: 'Google search',
  uptime: 'Availability',
  trend: 'Development over time',
  times: 'Visiting times',
  bots: 'Automated visits',
  glossary: 'What the figures mean',
  checklist: 'Checklist for more visitors',
  thanks: '“Thank you” page',
};

/** Whether there is anything to print for a section. */
export function moduleHasData(d: ReportData, m: ReportModule): boolean {
  switch (m) {
    case 'sources':
      return d.lists.channel.length > 0;
    case 'pages':
      return d.lists.path.length > 0;
    case 'devices':
      return d.lists.device.length > 0;
    case 'countries':
      return d.lists.country.length > 0;
    case 'places':
      return !!d.places && d.places.rows.length > 0;
    case 'times':
      return !!d.times && d.times.grid.flat().some(n => n > 0);
    case 'goals':
    case 'enquiries':
      return !!d.conversions && d.conversions.converted > 0;
    case 'events':
      return d.lists.event.length > 0;
    case 'search':
      return !!d.search?.hasData && d.search.current.impressions > 0;
    case 'uptime':
      return d.uptime?.current.availability != null;
    case 'trend':
      return !!d.trend && d.trend.rows.length > 1;
    case 'bots':
      return !!d.bots && d.bots.all > 0;
    case 'glossary':
    case 'checklist':
    case 'thanks':
      return true;
  }
}

export type ReportConfig = {
  modules: ReportModule[] | null;
  exclude: string[];
  /** Empty: the language of the dashboard. */
  lang: Lang | '';
  branded: boolean;
  cleanName: boolean;
  /** Accent colour and cover icon from the website's favicon. */
  brandColors: boolean;
  trendUnit: 'month' | 'week';
  /** Domain rustytracking runs on; its visits are always left out. */
  own?: string | null;
};

type Props = {
  data: ReportData;
  look: ReportBrand;
  modules: ReportModule[];
  /** First and last day, YYYY-MM-DD. */
  period: [string, string];
  compare: [string, string] | null;
  creator: { name: string | null; logo: string | null } | null;
  /** The client's name as printed. */
  name: string;
  /** The section switched last; the viewer turns to its sheet. A new object for every switch. */
  switched?: { module: ReportModule } | null;
};

// ---------------------------------------------------------------------------
// Wording: every sentence follows from a fixed rule on the numbers
// ---------------------------------------------------------------------------

/** Channel names a client understands without knowing analytics; others use the app's label. */
const CHANNEL: Record<string, { label: string; via: string }> = {
  direct: { label: 'Direct visits', via: 'Most visitors opened the address directly ({n}).' },
  organicSearch: { label: 'Search engines', via: 'Most visitors came via search engines ({n}).' },
  organicSocial: { label: 'Social media', via: 'Most visitors came via social media ({n}).' },
  organicVideo: { label: 'Video platforms', via: 'Most visitors came via video platforms ({n}).' },
  organicShopping: { label: 'Shopping platforms', via: 'Most visitors came via shopping platforms ({n}).' },
  referral: { label: 'Other websites', via: 'Most visitors came via links on other websites ({n}).' },
  email: { label: 'Emails', via: 'Most visitors came via emails ({n}).' },
  llm: { label: 'AI assistants', via: 'Most visitors came via AI assistants ({n}).' },
  other: { label: 'Other sources', via: '' },
};
const channelName = (x: string) => (CHANNEL[x] ? t(CHANNEL[x].label) : channelLabel(x));

const noon = (d: string) => new Date(`${d}T12:00:00`);
const longDay = (d: string) => noon(d).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });

/** "November 2026", "October – December 2026" for whole months, otherwise with days. */
export function periodLabel(from: string, to: string): string {
  const [a, b] = [noon(from), noon(to)];
  const after = new Date(b.getFullYear(), b.getMonth(), b.getDate() + 1);
  const whole = a.getDate() === 1 && after.getDate() === 1;
  return new Intl.DateTimeFormat(locale(), {
    ...(whole ? {} : { day: 'numeric' as const }),
    month: 'long',
    year: 'numeric',
  }).formatRange(a, b);
}

const decimal = (n: number, digits = 1) => n.toLocaleString(locale(), { maximumFractionDigits: digits });
const percent = (n: number, digits = 1) => (n / 100).toLocaleString(locale(), { style: 'percent', maximumFractionDigits: digits });

function readable(path: string): string {
  if (path === '/' || path === '') return t('Home page');
  let s = path.replace(/\/+$/, '').split('/').pop() ?? path;
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep as it is */
  }
  s = s.replace(/\.(html?|php|aspx?)$/i, '').replace(/[-_]+/g, ' ').trim();
  if (getLang() === 'de') s = s.replace(/\bueber\b/gi, 'über');
  return s ? s[0].toUpperCase() + s.slice(1) : path;
}

/** Path of a page; Google reports full URLs, the tracker only paths. */
function pathOf(page: string): string {
  let path = page;
  try {
    if (/^https?:/i.test(page)) path = new URL(page).pathname;
  } catch {
    /* keep as it is */
  }
  return path.replace(/(.)\/+$/, '$1');
}

/** Page titles made from the addresses; addresses that would read the same stay addresses. */
function pageNames(pages: string[]): (page: string) => string {
  const count = new Map<string, number>();
  for (const p of new Set(pages.map(pathOf))) count.set(readable(p), (count.get(readable(p)) ?? 0) + 1);
  return page => {
    const p = pathOf(page);
    return (count.get(readable(p)) ?? 0) > 1 ? p : readable(p);
  };
}

function overview(d: ReportData, has: (m: ReportModule) => boolean, compare: boolean, name: (p: string) => string): string[] {
  const out: string[] = [];
  const v = d.stats.visitors;
  const before = d.compareStats.visitors;
  if (compare && before > 0) {
    const c = Math.round(((v - before) / before) * 100);
    out.push(
      c === 0
        ? t('{n} visitors, about as many as in the comparison period.', { n: formatNumber(v) })
        : t(c > 0 ? '{n} visitors, {p} more than in the comparison period ({prev}).' : '{n} visitors, {p} fewer than in the comparison period ({prev}).', {
            n: formatNumber(v),
            p: percent(Math.abs(c)),
            prev: formatNumber(before),
          }),
    );
  } else if (v > 1) {
    out.push(
      t('{n} visitors made {v} visits and viewed {p} pages.', {
        n: formatNumber(v),
        v: formatNumber(d.stats.visits),
        p: formatNumber(d.stats.pageviews),
      }),
    );
  }
  const top = d.lists.channel[0];
  // "Most" needs a clear first place.
  if (has('sources') && top && CHANNEL[top.x]?.via && top.y > (d.lists.channel[1]?.y ?? 0)) {
    out.push(t(CHANNEL[top.x].via, { n: formatNumber(top.y) }));
  }
  const [a, b] = d.lists.path;
  if (has('pages') && a && b) {
    out.push(t('Viewed most: {a} ({n} visitors) and {b} ({m}).', { a: name(a.x), n: formatNumber(a.y), b: name(b.x), m: formatNumber(b.y) }));
  }
  if (has('goals') && d.conversions) {
    const k = d.conversions;
    out.push(t('Visitors who reached a goal: {n} ({p}).', { n: formatNumber(k.converted), p: percent((k.converted / Math.max(1, k.visitors)) * 100) }));
  }
  if (has('uptime') && d.uptime) {
    const u = d.uptime.current;
    const p = percent(Math.floor(u.availability! * 100) / 100, 2);
    out.push(
      u.incidents === 0
        ? t('The website was available {p} of the time, without outages.', { p })
        : t('The website was available {p} of the time; {n} outage(s), {d} in total.', { p, n: u.incidents, d: fmtDuration(u.downtimeMs) }),
    );
  }
  return out;
}

function searchFacts(s: NonNullable<ReportData['search']>, name: (p: string) => string): string[] {
  const out: string[] = [];
  const q = s.queries;
  if (!q.length) return out;
  const clicked = q.some(x => x.clicks > 0);
  const sum = (key: 'clicks' | 'impressions', list = q) => list.reduce((n, x) => n + x[key], 0);
  if (clicked) {
    const brand = q.filter(x => x.brand);
    if (brand.length && brand.length < q.length) {
      out.push(
        t('{n} of the {total} clicks in this list came from search terms with your name.', {
          n: formatNumber(sum('clicks', brand)),
          total: formatNumber(sum('clicks')),
        }),
      );
    }
    const top = q.filter(x => x.position <= 3);
    if (top.length) out.push(t('{n} of {total} search terms are at position 3 or better on average.', { n: top.length, total: q.length }));
    const low = q.filter(x => x.position > 3).sort((x, y) => y.position - x.position).slice(0, 3);
    if (low.length) out.push(t('Furthest behind: {list}.', { list: low.map(x => `${quote(x.query)} (${decimal(x.position)})`).join(', ') }));
  } else {
    const named = sum('impressions');
    if (named < s.current.impressions) {
      out.push(
        t('Google names the search term for only {n} of {total} impressions.', {
          n: formatNumber(named),
          total: formatNumber(s.current.impressions),
        }),
      );
    }
    const far = q.filter(x => x.position > 10);
    if (far.length) {
      out.push(
        t('{n} of {total} search terms are behind position 10 on average, so usually not on the first results page.', { n: far.length, total: q.length }),
      );
    }
  }
  for (const x of clicked ? [] : q.slice(0, 3)) {
    if (x.page) out.push(t('{query} leads to the page {page}.', { query: quote(x.query), page: name(x.page) }));
  }
  return out;
}
const quote = (s: string) => (getLang() === 'de' ? `„${s}“` : `“${s}”`);

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

const NEUTRAL = '#33373b';
/** Mixes a colour with white; `k` = share of the colour. */
const tint = (hex: string, k: number) =>
  `#${[1, 3, 5]
    .map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * k + 255 * (1 - k)).toString(16).padStart(2, '0'))
    .join('')}`;

/** Language of the document, which may differ from the app around it. */
const DocumentLang = createContext<Lang>('en');
function localized<P extends object>(render: (props: P) => ReactNode): FunctionComponent<P> {
  return props => {
    const lang = useContext(DocumentLang);
    return withLang(lang, () => render(props));
  };
}

type Figure = { label: string; value: string; prev?: string | null; cur?: number; before?: number | null; relative?: boolean };

function changeText(cur?: number, before?: number | null): string {
  if (cur == null || !before) return '';
  const c = Math.round(((cur - before) / before) * 100);
  return ` (${c > 0 ? '+' : c < 0 ? '−' : '±'}${percent(Math.abs(c))})`;
}

const Figures = localized(function Figures({ items, compare }: { items: Figure[]; compare: boolean }) {
  return (
    <div className="rp-figures">
      {items.map(f => (
        <div key={f.label}>
          <b>{f.value}</b>
          <span>{f.label}</span>
          {/* The empty line keeps the figures of a row level when one has no earlier value. */}
          {compare && (
            <small>
              {f.prev == null ? '\u00a0' : t('before: {v}', { v: f.prev })}
              {f.prev != null && f.relative && changeText(f.cur, f.before)}
            </small>
          )}
        </div>
      ))}
    </div>
  );
});

/** What stands in front of a row's name. */
type RowIcon = { type: 'site' | 'country' | 'device'; value: string };
type Row = { label: string; y: number; prev: number; icon?: RowIcon };

/** Line drawings in the text colour: the dashboard's coloured ones would fight with the accent. */
const DEVICE_SHAPES: Record<string, ReactNode> = {
  mobile: (
    <>
      <rect x="4.5" y="1.5" width="7" height="13" rx="1.5" />
      <path d="M7.2 12.5h1.6" />
    </>
  ),
  tablet: (
    <>
      <rect x="2.75" y="1.5" width="10.5" height="13" rx="1.5" />
      <path d="M7 12.5h2" />
    </>
  ),
  laptop: (
    <>
      <rect x="3" y="3" width="10" height="7.5" rx="1" />
      <path d="M1 13h14" />
    </>
  ),
  desktop: (
    <>
      <rect x="1.5" y="2" width="13" height="9" rx="1" />
      <path d="M8 11v3M5 14h6" />
    </>
  ),
};
const GLOBE = (
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M1.75 8h12.5M8 1.75c4.2 4 4.2 8.5 0 12.5M8 1.75c-4.2 4-4.2 8.5 0 12.5" />
  </>
);

/** Not lazy: sheets out of sight must have their icons when printed. */
function RowSign({ type, value }: RowIcon) {
  const [failed, setFailed] = useState(false);
  if (type === 'device' || failed) {
    const shape = type === 'device' ? (DEVICE_SHAPES[value] ?? DEVICE_SHAPES.desktop) : GLOBE;
    return (
      <svg className="rp-icon" viewBox="0 0 16 16" aria-hidden="true">
        {shape}
      </svg>
    );
  }
  const src = type === 'country' ? `/images/country/${(value || 'xx').toLowerCase()}.png` : `/api/favicon/${encodeURIComponent(value)}`;
  return <img className={`rp-icon rp-${type}`} src={src} alt="" onError={() => setFailed(true)} />;
}

const Bars = localized(function Bars({ rows, max, colour, compare }: { rows: Row[]; max?: number; colour?: string; compare: boolean }) {
  const top = max ?? Math.max(1, ...rows.map(r => r.y));
  const icons = rows.some(r => r.icon);
  return (
    <table className="rp-bars">
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {icons && <td className="rp-sign">{r.icon && <RowSign key={r.icon.value} {...r.icon} />}</td>}
            <td className="rp-label">
              <span>{r.label}</span>
            </td>
            <td className="rp-bar">
              <i style={{ width: `${Math.max(1, (r.y / top) * 100)}%`, background: colour }} />
            </td>
            <td className="rp-num">{formatNumber(r.y)}</td>
            {compare && <td className="rp-prev">{formatNumber(r.prev)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
});

type Column = { from: string; parts: { y: number; fill: string }[]; strong: boolean };

/** Columns over time; the parts of one stand on each other, the first at the bottom. */
const Columns = localized(function Columns({ unit, columns, label: aria }: { unit: Unit; columns: Column[]; label: string }) {
  const [W, H, top, bottom] = [642, 230, 20, 20];
  const total = (c: Column) => c.parts.reduce((sum, p) => sum + p.y, 0);
  const max = Math.max(1, ...columns.map(total));
  const step = W / columns.length;
  const bar = Math.min(step * 0.72, 56);
  const base = H - bottom;
  // As many labels as fit: numbers and dates never touch.
  const every = Math.max(1, Math.ceil(38 / step));
  const label = (from: string) =>
    noon(from).toLocaleDateString(locale(), unit === 'month' ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'numeric' });
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria}>
      {columns.map((c, i) => {
        const x = i * step + (step - bar) / 2;
        let foot = base;
        return (
          <g key={c.from}>
            {c.parts.map((p, k) => {
              if (p.y <= 0) return null;
              const from = foot;
              foot -= ((base - top) * p.y) / max;
              // A gap keeps stacked parts apart, but never swallows a small one.
              const start = from < base ? Math.max(foot + 0.5, from - 1.5) : from;
              const round = Math.min(2, start - foot);
              return (
                <path
                  key={k}
                  d={`M${x},${start}V${foot + round}q0,${-round} ${round},${-round}H${x + bar - round}q${round},0 ${round},${round}V${start}Z`}
                  fill={p.fill}
                />
              );
            })}
            {total(c) > 0 && (c.strong || step >= 30) && (
              <text className="rp-value" x={x + bar / 2} y={foot - 6}>
                {formatNumber(total(c))}
              </text>
            )}
            {i % every === 0 && (
              <text x={Math.max(12, x + bar / 2)} y={H - 4}>
                {label(c.from)}
              </text>
            )}
          </g>
        );
      })}
      <line x1="0" x2={W} y1={base} y2={base} />
    </svg>
  );
});

const PER_UNIT: Record<Unit, string> = { day: 'Visitors per day', week: 'Visitors per week', month: 'Visitors per month' };
const highest = (rows: { visitors: number }[]) => rows.reduce((b, r, i) => (r.visitors > rows[b].visitors ? i : b), 0);

const VisitorChart = localized(function VisitorChart({ buckets, accent }: { buckets: NonNullable<ReportData['buckets']>; accent: string }) {
  const { unit, rows } = buckets;
  const best = highest(rows);
  const peak = rows[best];
  const caption =
    unit === 'day'
      ? t('Strongest day: {d}, with {n} visitors.', {
          d: noon(peak.from).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' }),
          n: formatNumber(peak.visitors),
        })
      : unit === 'week'
        ? `${t('Strongest week: {d}, with {n} visitors.', { d: periodLabelShort(peak.from, peak.to), n: formatNumber(peak.visitors) })} ${t('The date below each bar is the first day of the week.')}`
        : t('Strongest month: {d}, with {n} visitors.', {
            d: noon(peak.from).toLocaleDateString(locale(), { month: 'long', year: 'numeric' }),
            n: formatNumber(peak.visitors),
          });
  return (
    <>
      <h2>{t(PER_UNIT[unit])}</h2>
      <Columns
        unit={unit}
        label={caption}
        columns={rows.map((r, i) => ({ from: r.from, parts: [{ y: r.visitors, fill: i === best ? accent : tint(accent, 0.36) }], strong: i === best }))}
      />
      <p className="rp-caption">{caption}</p>
    </>
  );
});

const Trend = localized(function Trend({ trend, accent }: { trend: NonNullable<ReportData['trend']>; accent: string }) {
  const { unit, rows, since, until } = trend;
  const month = unit === 'month';
  const google = rows.some(r => r.clicks != null);
  const best = highest(rows);
  const notes = [
    rows.length === 12
      ? t(month ? 'The last twelve months, regardless of the period of this report.' : 'The last twelve weeks, regardless of the period of this report.')
      : t(month ? 'All months since the measurement began.' : 'All weeks since the measurement began.'),
    since && t('The measurement began on {d}.', { d: longDay(since) }),
    until && t(month ? 'The last month is still running (as of {d}).' : 'The last week is still running (as of {d}).', { d: longDay(until) }),
  ];
  return (
    <>
      <h1>{t('How is the website developing?')}</h1>
      <p className="rp-caption">{notes.filter(Boolean).join(' ')}</p>
      <VisitorChart buckets={trend} accent={accent} />
      <table className="rp-trend">
        <thead>
          <tr>
            <th>{t(month ? 'Month' : 'Week')}</th>
            <th>{t('Visitors')}</th>
            <th>{t('Visits')}</th>
            <th>{t('Page views')}</th>
            {google && <th>{t('Clicks on Google')}</th>}
          </tr>
        </thead>
        <tbody>
          {rows
            .map((r, i) => (
              <tr key={r.from} className={i === best && r.visitors > 0 ? 'rp-best' : undefined}>
                <td>{month ? periodLabel(r.from, r.to) : weekLabel(r.from, r.to)}</td>
                <td>{formatNumber(r.visitors)}</td>
                <td>{formatNumber(r.visits)}</td>
                <td>{formatNumber(r.pageviews)}</td>
                {google && <td>{r.clicks == null ? '–' : formatNumber(r.clicks)}</td>}
              </tr>
            ))
            .reverse()}
        </tbody>
      </table>
    </>
  );
});
const weekLabel = (a: string, b: string) =>
  new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric' }).formatRange(noon(a), noon(b));

const GREY = '#b9b4af';
const Bots = localized(function Bots({ bots, declared, accent, compare }: { bots: NonNullable<ReportData['bots']>; declared: boolean; accent: string; compare: boolean }) {
  const [auto, before] = [bots.all - bots.real, bots.prevAll - bots.prevReal];
  const share = (n: number, all: number) => percent(all ? (n / all) * 100 : 0, 0);
  const rows = bots.buckets?.rows ?? [];
  return (
    <>
      <h1>{t('How many visits are automated?')}</h1>
      <div className="rp-band">
        <Figures
          compare={compare}
          items={[
            { label: t('Real visitors'), value: formatNumber(bots.real), prev: formatNumber(bots.prevReal), cur: bots.real, before: bots.prevReal, relative: true },
            { label: t('Automated'), value: formatNumber(auto), prev: formatNumber(before), cur: auto, before, relative: true },
            { label: t('Recorded in total'), value: formatNumber(bots.all), prev: formatNumber(bots.prevAll), cur: bots.all, before: bots.prevAll, relative: true },
            { label: t('Automated share'), value: share(auto, bots.all), prev: bots.prevAll ? share(before, bots.prevAll) : null },
          ]}
        />
      </div>
      <p className="rp-text">
        {t('Automated visits come from programs, not from people. Many of them search websites for security holes or collect content.')}{' '}
        {bots.excluded
          ? t('They are not included in the other figures of this report.')
          : t('They are included in the other figures of this report.')}
      </p>
      {bots.buckets && rows.length > 1 && (
        <>
          <h2>{t(bots.buckets.unit === 'day' ? 'Per day' : bots.buckets.unit === 'week' ? 'Per week' : 'Per month')}</h2>
          <p className="rp-key">
            <i style={{ background: accent }} />
            {t('Real visitors')}
            <i style={{ background: GREY }} />
            {t('Automated')}
          </p>
          <Columns
            unit={bots.buckets.unit}
            label={t('How many visits are automated?')}
            columns={rows.map((r, i) => ({
              from: r.from,
              parts: [
                { y: r.real, fill: accent },
                { y: r.visitors - r.real, fill: GREY },
              ],
              strong: i === highest(rows),
            }))}
          />
        </>
      )}
      {bots.countries.length > 0 && (
        <>
          <h2>{t('Where the automated visits come from')}</h2>
          <Bars
            rows={bots.countries.slice(0, 6).map(r => ({ label: countryName(r.x), y: r.y, prev: 0, icon: { type: 'country', value: r.x } }))}
            colour={GREY}
            compare={false}
          />
        </>
      )}
      <p className="rp-caption rp-note">
        {t('They are recognised by their behaviour, for example many pages within seconds, pages that do not exist, or no activity at all. Individual people can be among them.')}
        {!declared && ` ${t('Programs that identify themselves, such as those of search engines, are not recorded at all.')}`}
      </p>
    </>
  );
});

const total = (list: number[]) => list.reduce((s, n) => s + n, 0);

const Times = localized(function Times({ times, accent }: { times: NonNullable<ReportData['times']>; accent: string }) {
  const { grid, days } = times;
  // 1 January 2024 was a Monday.
  const weekday = (i: number) => noon(`2024-01-0${i + 1}`).toLocaleDateString(locale(), { weekday: 'long' });
  // Per day, because a month has five of some weekdays and four of others.
  const mean = grid.map((hours, i) => (days[i] ? total(hours) / days[i] : 0));
  const digits = Math.max(...mean) < 100 ? 1 : 0;
  const best = mean.reduce((b, n, i) => (n > mean[b] ? i : b), 0);
  const top = Math.max(...mean);
  const slots = grid.map((hours, i) => hours.map(n => (days[i] ? n / days[i] : 0)));
  const most = Math.max(...slots.flat());
  const visits = total(grid.flat());
  const byHour = Array.from({ length: 24 }, (_, h) => total(grid.map(g => g[h])));
  const window = (h: number) => total(byHour.slice(h, h + 3));
  const peak = byHour.reduce((b, _, h) => (h <= 21 && window(h) > window(b) ? h : b), 0);
  const hour = (h: number) => (getLang() === 'de' ? String(h) : `${h % 12 || 12} ${h % 24 < 12 ? 'am' : 'pm'}`);
  const facts = [
    // "Strongest" needs a clear first place.
    mean.filter(n => n === top).length === 1 && t('Strongest weekday: {d}, with {n} visits on average.', { d: weekday(best), n: decimal(top, digits) }),
    t('{p} of all visits begin between {a} and {b}.', { p: percent((window(peak) / visits) * 100, 0), a: hour(peak), b: hour(peak + 3) }),
    days[5] + days[6] > 0 && t('{p} of all visits fall on the weekend.', { p: percent(((total(grid[5]) + total(grid[6])) / visits) * 100, 0) }),
  ].filter((x): x is string => !!x);
  const [W, left, row] = [642, 80, 25];
  const cell = (W - left) / 24;
  const step = W / 7;
  return (
    <>
      <h1>{t('When do the visitors come?')}</h1>
      <h2>{t('Visits per weekday on average')}</h2>
      <svg viewBox={`0 0 ${W} 170`} role="img" aria-label={facts[0]}>
        {mean.map((n, i) => {
          const high = (128 * n) / top;
          return (
            <g key={i}>
              {n > 0 && <rect x={i * step + (step - 56) / 2} y={148 - high} width="56" height={high} rx="2" fill={i === best ? accent : tint(accent, 0.36)} />}
              <text className="rp-value" x={(i + 0.5) * step} y={142 - high}>
                {days[i] ? decimal(n, digits) : '–'}
              </text>
              <text x={(i + 0.5) * step} y="166">
                {weekday(i)}
              </text>
            </g>
          );
        })}
        <line x1="0" x2={W} y1="148" y2="148" />
      </svg>
      <h2>{t('Visits by weekday and time')}</h2>
      <svg viewBox={`0 0 ${W} ${7 * row + 20}`} role="img" aria-label={facts[1]}>
        {slots.map((hours, i) => (
          <g key={i}>
            <text className="rp-row" x="0" y={i * row + 16}>
              {weekday(i)}
            </text>
            {hours.map((n, h) => (
              <rect key={h} x={left + h * cell} y={i * row} width={cell - 2} height={row - 2} rx="2" fill={n > 0 ? tint(accent, 0.14 + (0.86 * n) / most) : '#f1efed'} />
            ))}
          </g>
        ))}
        {Array.from({ length: 12 }, (_, i) => (
          <text key={i} x={left + (i * 2 + 0.5) * cell - 1} y={7 * row + 14}>
            {i * 2}
          </text>
        ))}
      </svg>
      <p className="rp-caption">{t('The darker a field, the more visits begin in this hour.')}</p>
      <Facts title={t('What the numbers show')} items={facts} />
    </>
  );
});

/** Which channels lead to reached goals. */
const Enquiries = localized(function Enquiries({ data, compare }: { data: NonNullable<ReportData['conversions']>; compare: boolean }) {
  const rate = (n: number, all: number) => percent(all ? (n / all) * 100 : 0);
  const rows = data.channels.filter(c => c.visitors > 0).slice(0, 8);
  const [first, second] = rows;
  // A share says nothing about a handful of visitors.
  const sound = rows.filter(c => c.visitors >= 20 && c.converted > 0).sort((a, b) => b.converted / b.visitors - a.converted / a.visitors);
  const facts: string[] = [];
  if (first && second && first.converted > second.converted) {
    facts.push(t('Most goals were reached by visitors from: {c} ({n}).', { c: channelName(first.x), n: formatNumber(first.converted) }));
  }
  if (sound.length > 1) {
    const c = sound[0];
    facts.push(
      t('Highest share: {c}, where {n} of {total} visitors reached a goal.', { c: channelName(c.x), n: formatNumber(c.converted), total: formatNumber(c.visitors) }),
    );
  }
  return (
    <>
      <h1>{t('Which source brings enquiries?')}</h1>
      <div className="rp-band">
        <Figures
          compare={compare}
          items={[
            { label: t('Visitors who reached a goal'), value: formatNumber(data.converted), prev: formatNumber(data.prevConverted), cur: data.converted, before: data.prevConverted, relative: true },
            { label: t('Share of all visitors'), value: rate(data.converted, data.visitors), prev: data.prevVisitors ? rate(data.prevConverted, data.prevVisitors) : null },
          ]}
        />
      </div>
      <h2>{t('Goals reached by origin')}</h2>
      <Bars rows={rows.filter(c => c.converted > 0).map(c => ({ label: channelName(c.x), y: c.converted, prev: c.prev }))} compare={compare} />
      <table className="rp-trend">
        <thead>
          <tr>
            <th>{t('Origin')}</th>
            <th>{t('Visitors')}</th>
            <th>{t('Reached a goal')}</th>
            <th>{t('Share')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(c => (
            <tr key={c.x}>
              <td>{channelName(c.x)}</td>
              <td>{formatNumber(c.visitors)}</td>
              <td>{formatNumber(c.converted)}</td>
              <td>{rate(c.converted, c.visitors)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="rp-caption">
        {t('Goals are actions defined beforehand: {list}.', { list: data.goals.map(g => g.name).join(', ') })}{' '}
        {total(rows.map(c => c.visitors)) > data.visitors && t('Visitors who came via several sources are counted for each of them.')}
      </p>
      <Facts title={t('What the numbers show')} items={facts} />
    </>
  );
});

/** The location database names towns in English. */
const TOWNS_DE: Record<string, string> = {
  Munich: 'München',
  Cologne: 'Köln',
  Nuremberg: 'Nürnberg',
  Hanover: 'Hannover',
  Brunswick: 'Braunschweig',
  Vienna: 'Wien',
  Zurich: 'Zürich',
  Geneva: 'Genf',
  Lucerne: 'Luzern',
  Basle: 'Basel',
  Berne: 'Bern',
  'Saint Gallen': 'St. Gallen',
};
const townName = (x: string) => (getLang() === 'de' && TOWNS_DE[x]) || x;

/** Devices, countries and towns together on a page of their own. */
const Audience = localized(function Audience({ devices, countries, places, compare }: { devices: Row[]; countries: Row[]; places: ReportData['places']; compare: boolean }) {
  const lists = [
    { key: 'devices' as const, rows: devices },
    { key: 'countries' as const, rows: countries },
  ].filter(l => l.rows.length > 0);
  return (
    <>
      <h1>{t(devices.length ? 'Where and on what is the website opened?' : 'Where is the website opened?')}</h1>
      {lists.length > 0 && (
        <div className="rp-two">
          {lists.map(l => (
            <div key={l.key}>
              <h2>{t(MODULE_LABELS[l.key])}</h2>
              <Bars rows={l.rows.slice(0, 8)} compare={compare} />
            </div>
          ))}
        </div>
      )}
      {places && (
        <>
          <h2>{t('Places in Germany, Austria and Switzerland')}</h2>
          <Bars
            rows={places.rows.map(r => ({ label: townName(r.x), y: r.y, prev: r.prev, icon: { type: 'country', value: r.country } }))}
            compare={compare}
          />
          <p className="rp-caption">
            {places.count > places.rows.length && `${t('Shown are the {n} most frequent of {total} places.', { n: places.rows.length, total: formatNumber(places.count) })} `}
            {places.known < places.visitors &&
              `${t('The place is known for {n} of {total} visitors from these countries.', { n: formatNumber(places.known), total: formatNumber(places.visitors) })} `}
            {t('Places are estimated from the internet connection. On mobile networks it is often the nearest large city.')}
          </p>
        </>
      )}
    </>
  );
});

const Glossary = localized(function Glossary({ has }: { has: (m: ReportModule) => boolean }) {
  const groups: [string, [string, string][]][] = [
    [
      'Visitors to the website',
      [
        ['Visitors', 'People who opened the website. They are counted anonymously and without cookies.'],
        ['Visits', 'Continuous stays on the website. After a break of more than 30 minutes a new visit begins.'],
        ['Page views', 'All opened pages together. A page opened twice counts twice.'],
        ['Time per visit', 'Average length of a visit.'],
        ...(has('sources') ? [['Direct visits', 'The address was typed in, opened as a bookmark, or the origin was not passed on.'] as [string, string]] : []),
        ...(has('goals') || has('enquiries') ? [['Goals reached', 'Actions defined beforehand, for example a click on the phone number.'] as [string, string]] : []),
        ...(has('events') ? [['Events', 'Single actions on the website that are recorded, such as clicks on certain buttons.'] as [string, string]] : []),
      ],
    ],
  ];
  if (has('search')) {
    groups.push([
      'Google search',
      [
        ['Shown in results', 'How often the website was shown in the search results.'],
        ['Clicks', 'How often it was opened from there.'],
        ['Click rate', 'Share of these displays that led to a click.'],
        ['Position', 'Average place in the search results. 1 is at the very top, the second results page starts at about 11.'],
        ['Completeness', 'Clicks can be missing because of tracking protection in modern browsers and ad blockers. More visitors can therefore have come via Google than clicks are listed here. Rare search terms are not named for privacy reasons.'],
      ],
    ]);
  }
  if (has('uptime')) {
    groups.push(['Availability', [['Availability', 'Share of the regular checks in which the website answered.']]]);
  }
  return (
    <>
      <h1>{t('What do the figures mean?')}</h1>
      <table className="rp-glossary">
        {groups.map(([title, terms]) => (
          <tbody key={title}>
            <tr>
              <th colSpan={2}>{t(title)}</th>
            </tr>
            {terms.map(([term, text]) => (
              <tr key={term}>
                <td>{t(term)}</td>
                <td>{t(text)}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </>
  );
});

/** General advice that fits every trade; nothing here depends on the figures. */
const CHECKLIST: [string, [string, string][]][] = [
  [
    'Google and maps',
    [
      ['Google Business Profile', 'Free of charge. Add photos, services and current opening hours.'],
      ['Google reviews', 'Ask satisfied customers for a review and answer every one.'],
      ['Bing Places and Apple Maps', 'Free entries as well, for everyone who does not use Google.'],
    ],
  ],
  [
    'Directories and links',
    [
      ['Business directories', 'The free entry is usually enough. Name, address and phone number should be the same everywhere.'],
      ['Partners, clubs and associations', 'Ask for a link to the website, for example from suppliers, sponsored clubs or the chamber.'],
    ],
  ],
  [
    'Social media',
    [
      ['One or two profiles', 'Better a few that are looked after than many abandoned ones. Put the website in the profile.'],
      ['Regular posts', 'Show projects, offers and everyday work, with a link to the matching page.'],
    ],
  ],
  [
    'In everyday business',
    [
      ['E-mail signature', 'Add the address of the website to every e-mail.'],
      ['Web address and QR code', 'Show them on business cards, invoices, signs and vehicles.'],
      ['Events and local press', 'Have the website mentioned at fairs and festivals and in newspaper articles.'],
    ],
  ],
];
const Checklist = localized(function Checklist() {
  return (
    <>
      <h1>{t('How can the website get more visitors?')}</h1>
      <p className="rp-caption">{t('General tips that take little effort, to be ticked off.')}</p>
      <table className="rp-glossary rp-checklist">
        {CHECKLIST.map(([title, items]) => (
          <tbody key={title}>
            <tr>
              <th colSpan={3}>{t(title)}</th>
            </tr>
            {items.map(([what, how]) => (
              <tr key={what}>
                <td>
                  <i />
                </td>
                <td>{t(what)}</td>
                <td>{t(how)}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </>
  );
});

/** The last page. Whatever is known of the contact stands there; an e-mail address alone is enough. */
const ThanksSheet = localized(function ThanksSheet({ contact, logo }: { contact: Contact | null; logo?: string | null }) {
  const [first, ...rest] = contact ? [contact.company, contact.name, contact.email, contact.website].filter(Boolean) : [];
  const line = (x: string) => {
    if (x === contact?.email) return <a href={`mailto:${x}`}>{x}</a>;
    if (x === contact?.website) return <a href={/^https?:\/\//.test(x) ? x : `https://${x}`}>{x.replace(/^https?:\/\//, '').replace(/\/$/, '')}</a>;
    return x;
  };
  return (
    <section className="rp-sheet rp-cover">
      <div className="rp-thanks">
        <h1>{t('Thank you.')}</h1>
        <p>
          {t('Questions about this report or ideas for the website?')}
          <br />
          {t('Just get in touch.')}
        </p>
      </div>
      {(first || logo) && (
        <div className="rp-contact">
          {logo && <img src={logo} alt="" />}
          {first && (
            <div>
              <b>{line(first)}</b>
              {rest.map(x => (
                <span key={x}>{line(x)}</span>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
});
const periodLabelShort = (a: string, b: string) =>
  new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long' }).formatRange(noon(a), noon(b));

const Facts = localized(function Facts({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="rp-facts">
      <h2>{title}</h2>
      <ul>
        {items.map(x => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </div>
  );
});

const Sources = localized(function Sources({ data, accent, compare }: { data: ReportData; accent: string; compare: boolean }) {
  let channels = data.lists.channel.filter(c => c.y > 0);
  if (channels.length > 6) {
    const rest = channels.slice(5);
    channels = [...channels.slice(0, 5), { x: 'other', y: rest.reduce((s, c) => s + c.y, 0), prev: rest.reduce((s, c) => s + c.prev, 0) }];
  }
  const few = channels.length < 4;
  const colours = [accent, tint(accent, 0.5), ...(few ? ['#b9b4af'] : [tint(accent, 0.25), '#8f8a85', '#b9b4af', '#d9d5d1'])];
  const groups = channels
    .map((c, i) => {
      const own = data.sources.filter(s => s.channel === c.x);
      const rest = own.slice(4);
      const rows: Row[] = own.slice(0, rest.length > 1 ? 4 : 5).map(s => ({ label: s.x, y: s.y, prev: s.prev, icon: { type: 'site', value: s.x } }));
      if (rest.length > 1) {
        rows.push({ label: t('{n} more', { n: rest.length }), y: rest.reduce((s, r) => s + r.y, 0), prev: rest.reduce((s, r) => s + r.prev, 0) });
      }
      return { x: c.x, y: c.y, rows, colour: few ? colours[i] : accent };
    })
    .filter(g => g.rows.length > 0);
  const max = Math.max(1, ...groups.flatMap(g => g.rows.map(r => r.y)));
  const twice = groups.some(g => g.rows.reduce((s, r) => s + r.y, 0) > g.y) || channels.reduce((s, c) => s + c.y, 0) > data.stats.visitors;
  return (
    <>
      <h1>{t('How do they find the website?')}</h1>
      <div className="rp-stack">
        {channels.map((c, i) => (
          <i key={c.x} style={{ flexGrow: c.y, background: colours[i] }} />
        ))}
      </div>
      <div className={channels.length > 5 ? 'rp-legend rp-many' : 'rp-legend'}>
        {channels.map((c, i) => (
          <div key={c.x}>
            <b>{formatNumber(c.y)}</b>
            <span>
              <i style={{ background: colours[i] }} />
              {channelName(c.x)}
            </span>
            {compare && <small>{t('before: {v}', { v: formatNumber(c.prev) })}</small>}
          </div>
        ))}
      </div>
      {groups.length > 0 && (
        <div className="rp-two">
          {groups.map(g => (
            <div key={g.x}>
              <h2>{channelName(g.x)}</h2>
              <Bars rows={g.rows} max={max} colour={g.colour} compare={compare} />
            </div>
          ))}
        </div>
      )}
      {twice && <p className="rp-caption">{t('Visitors who came via several sources are counted for each of them.')}</p>}
    </>
  );
});

const SearchSection = localized(function SearchSection({ search, accent, compare, name }: { search: NonNullable<ReportData['search']>; accent: string; compare: boolean; name: (p: string) => string }) {
  const { current: c, previous: p, queries } = search;
  const clicked = queries.some(q => q.clicks > 0);
  const key = clicked ? 'clicks' : 'impressions';
  const max = Math.max(1, ...queries.map(q => q[key]));
  const mixed = clicked && queries.some(q => q.brand) && queries.some(q => !q.brand);
  const had = p.impressions > 0;
  return (
    <>
      <h1>{t('What do they search for on Google?')}</h1>
      <div className="rp-band">
        <Figures
          compare={compare}
          items={[
            { label: t('Clicks'), value: formatNumber(c.clicks), prev: formatNumber(p.clicks), cur: c.clicks, before: p.clicks, relative: true },
            { label: t('Shown in results'), value: formatNumber(c.impressions), prev: formatNumber(p.impressions), cur: c.impressions, before: p.impressions, relative: true },
            { label: t('Click rate'), value: percent(c.ctr * 100), prev: had ? percent(p.ctr * 100) : null },
            { label: t('Average position'), value: decimal(c.position), prev: had ? decimal(p.position) : null },
          ]}
        />
      </div>
      {search.effectiveEnd && (
        <p className="rp-caption">{t('Google reports with a delay; these figures run until {d}.', { d: longDay(search.effectiveEnd) })}</p>
      )}
      {queries.length > 0 && (
        <>
          <h2>{t(clicked ? 'Most frequent search terms' : 'Search terms the website was shown for')}</h2>
          {mixed && (
            <p className="rp-key">
              <i style={{ background: accent }} />
              {t('with your name')}
              <i style={{ background: '#b9b4af' }} />
              {t('without your name')}
            </p>
          )}
          <table className="rp-terms">
            <thead>
              <tr>
                <th>{t('Search term')}</th>
                <th className="rp-bar" colSpan={2}>
                  {t(clicked ? 'Clicks' : 'Shown in results')}
                </th>
                {compare && <th className="rp-prev">{t('Before')}</th>}
                <th className="rp-pos">{t('Position')}</th>
              </tr>
            </thead>
            <tbody>
              {queries.map(q => (
                <tr key={q.query}>
                  <td className="rp-term">
                    <span>{q.query}</span>
                  </td>
                  <td className="rp-bar">
                    <i style={{ width: `${Math.max(2, (q[key] / max) * 100)}%`, background: mixed && !q.brand ? '#b9b4af' : accent }} />
                  </td>
                  <td className="rp-num">{formatNumber(q[key])}</td>
                  {compare && <td className="rp-prev">{formatNumber((clicked ? q.prevClicks : q.prevImpressions) ?? 0)}</td>}
                  <td className="rp-pos">{decimal(q.position)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Facts title={t('What the numbers show')} items={searchFacts(search, name)} />
        </>
      )}
      <p className="rp-caption rp-note">{t('The figures from Google are not complete: clicks can be missing because of tracking protection in modern browsers and ad blockers, and rare search terms are not named for privacy reasons.')}</p>
    </>
  );
});

// ---------------------------------------------------------------------------
// Document: blocks are measured and packed into A4 sheets
// ---------------------------------------------------------------------------

/** `fresh`: starts on a new sheet. */
type Block = { key: string; toc: string[]; node: ReactNode; fresh?: boolean };

/** Reference length for measuring: 378 px are 100.01 mm. */
const RULER = 378;
const RULER_MM = (378 / 96) * 25.4;
/** Height for content on a sheet: 297 mm minus margins, running head and footer. */
const SHEET_MM = 243;
const GAP_MM = 14;

/** The sections a block consists of. */
const blockModules = (key: string) => (key === 'audience' ? ['devices', 'countries', 'places'] : key.split('-')) as ReportModule[];

function buildBlocks({ data: d, modules, compare: range }: Props, accent: string): Block[] {
  const compare = !!range;
  const has = (m: ReportModule) => modules.includes(m) && moduleHasData(d, m);
  const name = pageNames([...d.lists.path.map(r => r.x), ...(d.search?.queries.map(q => q.page ?? '/') ?? [])]);
  const seconds = (s: Stats) => (s.visits ? s.totaltime / s.visits : 0);
  const s = d.stats;
  const p = d.compareStats;

  const blocks: Block[] = [
    {
      key: 'visitors',
      toc: [t('Visitors')],
      node: (
        <>
          <h1>{t('How many people visit the website?')}</h1>
          <div className="rp-band rp-hero">
            <Figures
              compare={compare}
              items={[
                { label: t('Visitors'), value: formatNumber(s.visitors), prev: formatNumber(p.visitors), cur: s.visitors, before: p.visitors, relative: true },
                { label: t('Visits'), value: formatNumber(s.visits), prev: formatNumber(p.visits), cur: s.visits, before: p.visits, relative: true },
                { label: t('Page views'), value: formatNumber(s.pageviews), prev: formatNumber(p.pageviews), cur: s.pageviews, before: p.pageviews, relative: true },
                { label: t('Time per visit'), value: formatShortTime(seconds(s)), prev: p.visits ? formatShortTime(seconds(p)) : null },
              ]}
            />
          </div>
          {s.visitors > 0 && d.buckets && d.buckets.rows.length > 1 && <VisitorChart buckets={d.buckets} accent={accent} />}
          <Facts title={t('At a glance')} items={overview(d, has, compare, name)} />
          <p className="rp-caption rp-note">
            {range && `${t('Grey figures: comparison period ({period}).', { period: periodLabel(...range) })} `}
            {t('Visitors are counted anonymously and without cookies. People who return later may therefore be counted more than once.')}
          </p>
        </>
      ),
    },
  ];
  if (has('trend')) blocks.push({ key: 'trend', toc: [t(MODULE_LABELS.trend)], node: <Trend trend={d.trend!} accent={accent} />, fresh: true });
  if (has('times')) blocks.push({ key: 'times', toc: [t(MODULE_LABELS.times)], node: <Times times={d.times!} accent={accent} /> });
  if (has('sources')) blocks.push({ key: 'sources', toc: [t('Origin of visitors')], node: <Sources data={d} accent={accent} compare={compare} /> });
  if (has('enquiries')) blocks.push({ key: 'enquiries', toc: [t(MODULE_LABELS.enquiries)], node: <Enquiries data={d.conversions!} compare={compare} /> });
  if (has('pages')) {
    blocks.push({
      key: 'pages',
      toc: [t('Pages')],
      node: (
        <>
          <h1>{t('What do they look at?')}</h1>
          <Bars rows={d.lists.path.slice(0, 8).map(r => ({ ...r, label: name(r.x) }))} compare={compare} />
        </>
      ),
    });
  }

  const halves: { key: ReportModule; rows: Row[] }[] = [];
  const devices: Row[] = has('devices') ? d.lists.device.map(r => ({ ...r, icon: { type: 'device', value: r.x }, label: DEVICE[r.x] ? t(DEVICE[r.x]) : deviceLabel(r.x) })) : [];
  const countries: Row[] = has('countries') ? d.lists.country.map(r => ({ ...r, icon: { type: 'country', value: r.x }, label: countryName(r.x) })) : [];
  // On their own, the devices stay a short list between the others.
  const audience = has('countries') || has('places');
  if (devices.length && !audience) halves.push({ key: 'devices', rows: devices });
  if (has('goals')) {
    const goals = d.conversions!.goals.filter(g => g.converted > 0 || (compare && g.prev > 0));
    halves.push({ key: 'goals', rows: goals.sort((a, b) => b.converted - a.converted).map(g => ({ label: g.name, y: g.converted, prev: g.prev })) });
  }
  if (has('events')) halves.push({ key: 'events', rows: d.lists.event.map(r => ({ ...r, label: r.x })) });
  for (let i = 0; i < halves.length; i += 2) {
    const pair = halves.slice(i, i + 2);
    blocks.push({
      key: pair.map(h => h.key).join('-'),
      toc: pair.map(h => t(MODULE_LABELS[h.key])),
      node: (
        <div className="rp-two rp-pair">
          {pair.map(h => (
            <div key={h.key}>
              <h2>{t(MODULE_LABELS[h.key])}</h2>
              <Bars rows={h.rows.slice(0, 6)} compare={compare} />
            </div>
          ))}
        </div>
      ),
    });
  }

  if (audience) {
    blocks.push({
      key: 'audience',
      toc: [has('devices') && t('Devices'), t(has('countries') && has('places') ? 'Countries & places' : has('places') ? 'Places' : 'Countries')].filter((x): x is string => !!x),
      node: <Audience devices={devices} countries={countries} places={has('places') ? d.places : null} compare={compare} />,
      fresh: true,
    });
  }

  if (has('search')) {
    blocks.push({ key: 'search', toc: [t('Google search')], node: <SearchSection search={d.search!} accent={accent} compare={compare} name={name} /> });
  }
  if (has('uptime')) {
    const u = d.uptime!.current;
    const b = d.uptime!.previous.monitored ? d.uptime!.previous : null;
    const avail = (x: number) => percent(Math.floor(x * 100) / 100, 2);
    blocks.push({
      key: 'uptime',
      toc: [t('Availability')],
      node: (
        <>
          <h1>{t('Was the website available?')}</h1>
          <div className="rp-band">
            <Figures
              compare={compare}
              items={[
                { label: t('Availability'), value: avail(u.availability!), prev: b?.availability != null ? avail(b.availability) : null },
                { label: t('Outages'), value: formatNumber(u.incidents), prev: b && formatNumber(b.incidents) },
                { label: t('Downtime'), value: u.downtimeMs > 0 ? fmtDuration(u.downtimeMs) : '0', prev: b && (b.downtimeMs > 0 ? fmtDuration(b.downtimeMs) : '0') },
                ...(u.maintenance > 0 ? [{ label: t('Planned maintenance'), value: formatNumber(u.maintenance), prev: b && formatNumber(b.maintenance) }] : []),
              ]}
            />
          </div>
        </>
      ),
    });
  }
  if (has('bots')) {
    blocks.push({
      key: 'bots',
      toc: [t(MODULE_LABELS.bots)],
      node: <Bots bots={d.bots!} declared={d.declaredBots} accent={accent} compare={compare} />,
      fresh: true,
    });
  }
  if (has('glossary')) blocks.push({ key: 'glossary', toc: [t(MODULE_LABELS.glossary)], node: <Glossary has={has} />, fresh: true });
  if (has('checklist')) blocks.push({ key: 'checklist', toc: [t(MODULE_LABELS.checklist)], node: <Checklist />, fresh: true });
  return blocks;
}
const DEVICE: Record<string, string> = { desktop: 'Computer', laptop: 'Laptop', mobile: 'Smartphone', tablet: 'Tablet' };

/** Fills sheets in order; a block never splits, it moves to the next sheet as a whole. */
export function packSheets(heights: number[], room: number, gap: number, fresh: boolean[] = []): number[][] {
  const sheets: number[][] = [];
  let used = Infinity;
  heights.forEach((h, i) => {
    if (fresh[i] || used + gap + h > room) {
      sheets.push([i]);
      used = h;
    } else {
      sheets[sheets.length - 1].push(i);
      used += gap + h;
    }
  });
  return sheets;
}

/** Equal optical size for wide and tall icons, at most 44 × 22 mm. */
function CoverIcon({ src, tile }: { src: string; tile: boolean }) {
  const [size, setSize] = useState<CSSProperties>({ visibility: 'hidden' });
  return (
    <img
      className="rp-logo"
      src={src}
      alt=""
      style={size}
      onLoad={e => {
        const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
        const ratio = w && h ? w / h : 1;
        const height = Math.min(22, 44 / ratio, Math.sqrt(484 / ratio));
        const width = height * ratio;
        setSize({ height: `${height}mm`, width: `${width}mm`, borderRadius: tile ? `${Math.min(width, height) * 0.2}mm` : 0 });
      }}
    />
  );
}

const TITLE_SORTING = /^(?:[#*!_~|•>\-–—]+\s*|[^\p{L}\p{N}\s]+\s+)+/u;
/** "# Kronenhof" → "Kronenhof"; signs inside a name ("Gasthaus-Kronenhof") stay. */
export const cleanName = (name: string) => name.replace(TITLE_SORTING, '') || name;

/** Loaded before the sheets are packed, since their heights depend on it. */
export const loadReportFonts = () =>
  Promise.all(['700 20px Gelasio', '400 12px "Report Sans"', '600 12px "Report Sans"', '700 12px "Report Sans"'].map(font => document.fonts.load(font)));

export function ReportDocument({ lang, ...props }: Props & { lang: Lang }) {
  return (
    <DocumentLang.Provider value={lang}>
      <Pages {...props} />
    </DocumentLang.Provider>
  );
}

/** Width and height of a sheet in CSS pixels, and the space between two. */
const SHEET = { width: 793.7, height: 1122.5, gap: 20 };
/** On very low screens the page scrolls rather than shrinking the sheets further. */
const MIN_ZOOM = 0.4;

/** The element that scrolls the page: the app's surface on wide screens, else the window. */
function scroller(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  }
  return document.documentElement;
}

/** Lays sheets side by side on wide screens, as many whole ones as fit; below each other otherwise. */
function Viewer({ count, ruler, show, children }: { count: number; ruler: () => number; show: { sheet: number } | null; children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ zoom: 1, visible: 0 });
  const [first, setFirst] = useState(0);
  const step = SHEET.width * fit.zoom + SHEET.gap;

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const wide = window.matchMedia('(min-width: 1000px)');
    const measure = () => {
      // Screen pixels per CSS pixel: the app itself is zoomed on large screens.
      const scale = ruler();
      if (!scale || window.matchMedia('print').matches) return;
      let next = { zoom: Math.min(1, el.clientWidth / SHEET.width), visible: 0 };
      if (wide.matches) {
        const page = scroller(el);
        const scrolled = page === document.documentElement ? window.scrollY : page.scrollTop * scale;
        const top = (el.getBoundingClientRect().top + scrolled) / scale;
        const high = Math.min(1, Math.max(MIN_ZOOM, (window.innerHeight / scale - top - 72) / SHEET.height));
        // Rather two slightly smaller sheets than one with empty space beside it.
        const pair = (el.clientWidth - SHEET.gap) / 2 / SHEET.width - 0.001;
        const zoom = count > 1 && pair < high && pair >= Math.max(MIN_ZOOM, high * 0.7) ? pair : high;
        const fits = Math.floor((el.clientWidth + SHEET.gap) / (SHEET.width * zoom + SHEET.gap));
        next = { zoom, visible: Math.max(1, Math.min(fits, count)) };
      }
      setFit(old => (Math.abs(old.zoom - next.zoom) < 0.002 && old.visible === next.visible ? old : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // The controls above can wrap onto another line and push the sheets down.
    if (el.closest('.report-page')) observer.observe(el.closest('.report-page')!);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [count, ruler]);

  const paged = fit.visible > 0 && count > fit.visible;
  const last = count - fit.visible;
  const turned = useRef({ to: 0, at: 0 });
  /** Moves on by one sheet, so the right one becomes the left one. */
  const turn = (direction: 1 | -1) => {
    // Quick clicks count from where the running movement will end.
    const from = Date.now() - turned.current.at < 500 ? Math.min(turned.current.to, last) : first;
    const to = Math.max(0, Math.min(last, from + direction));
    if (to === from) return false;
    turned.current = { to, at: Date.now() };
    strip.current?.scrollTo({ left: to * step, behavior: 'smooth' });
    return true;
  };
  /** Brings a sheet into view; one that is already visible stays where it is. */
  const reveal = (sheet: number) => {
    if (!paged || (sheet >= first && sheet < first + fit.visible)) return;
    const to = Math.max(0, Math.min(last, sheet));
    turned.current = { to, at: Date.now() };
    strip.current?.scrollTo({ left: to * step, behavior: 'smooth' });
  };
  const revealRef = useRef(reveal);
  revealRef.current = reveal;
  useEffect(() => {
    if (show) revealRef.current(show.sheet);
  }, [show]);

  const turnRef = useRef(turn);
  turnRef.current = turn;

  useEffect(() => {
    const el = strip.current;
    if (!paged || !el) return;
    let blocked = 0;
    const onWheel = (e: WheelEvent) => {
      const page = scroller(el);
      // Sideways and zoom gestures work on their own; a page that scrolls itself keeps the wheel.
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || page.scrollHeight > page.clientHeight + 4) return;
      e.preventDefault();
      if (e.timeStamp < blocked) return;
      if (turnRef.current(e.deltaY > 0 ? 1 : -1)) blocked = e.timeStamp + 350;
    };
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.altKey || e.ctrlKey || e.metaKey || (target !== document.body && !root.current?.contains(target))) return;
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      turnRef.current(e.key === 'ArrowRight' ? 1 : -1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey);
    };
  }, [paged]);

  return (
    <div
      ref={root}
      className={fit.visible > 0 ? 'rp-viewer rp-book' : 'rp-viewer'}
      style={{ '--rp-zoom': fit.zoom, '--rp-width': fit.visible > 0 ? `${Math.ceil(fit.visible * step - SHEET.gap)}px` : '100%' } as CSSProperties}
    >
      <div className="rp-strip" ref={strip} onScroll={e => setFirst(Math.round(e.currentTarget.scrollLeft / step))}>
        {children}
      </div>
      {paged && (
        <div className="rp-nav no-print">
          <button type="button" className="button small" aria-label={t('Previous page')} disabled={first <= 0} onClick={() => turn(-1)}>
            ‹
          </button>
          <span>
            {fit.visible > 1
              ? t('Pages {a}–{b} of {n}', { a: first + 1, b: Math.min(count, first + fit.visible), n: count })
              : t('Page {a} of {n}', { a: first + 1, n: count })}
          </span>
          <button type="button" className="button small" aria-label={t('Next page')} disabled={first >= last} onClick={() => turn(1)}>
            ›
          </button>
        </div>
      )}
    </div>
  );
}

const Pages = localized(function Pages(props: Props) {
  const { look, period, compare, creator } = props;
  const accent = look.accent || NEUTRAL;
  const blocks = buildBlocks(props, accent);
  const measure = useRef<HTMLDivElement>(null);
  const ruler = useCallback(() => (measure.current?.firstElementChild?.getBoundingClientRect().height ?? 0) / RULER, []);
  const [sheets, setSheets] = useState<number[][]>([]);

  // Measured against a ruler in the same box, so the app's zoom does not matter.
  useLayoutEffect(() => {
    const box = measure.current;
    if (!box) return;
    const [unit, ...items] = Array.from(box.children).map(c => c.getBoundingClientRect().height);
    if (!unit) return;
    const next = packSheets(items.map(h => (h / unit) * RULER_MM), SHEET_MM, GAP_MM, blocks.map(b => !!b.fresh));
    setSheets(old => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
  });

  // Data can change a render before the sheets are repacked.
  const packed = sheets.flat().length === blocks.length ? sheets : blocks.map((_, i) => [i]);
  const { name, switched, data } = props;
  const label = periodLabel(...period);
  const longestWord = Math.max(...name.split(/\s+/).map(w => w.length), 13);
  const titleSize = Math.min(58, (58 * 13) / longestWord, name.length > 45 ? 42 : 58);
  const by = creator?.name ?? '';
  const thanks = props.modules.includes('thanks');

  // Where every section stands, kept so that one just removed still has a place to turn to.
  const places = useRef<Partial<Record<ReportModule, { sheet: number; with: ReportModule[] }>>>({});
  const handled = useRef(switched);
  const [show, setShow] = useState<{ sheet: number } | null>(null);
  useEffect(() => {
    // Waits until the sheets are packed anew; every further render starts the wait again.
    const timer = setTimeout(() => {
      const now: typeof places.current = {};
      packed.forEach((sheet, i) =>
        sheet.forEach(b => {
          const all = blockModules(blocks[b].key).filter(m => props.modules.includes(m));
          for (const m of all) now[m] = { sheet: i + 1, with: all };
        }),
      );
      if (thanks) now.thanks = { sheet: packed.length + 1, with: [] };
      const before = places.current;
      places.current = now;
      if (!switched || handled.current === switched) return;
      const { module } = switched;
      const on = props.modules.includes(module);
      // Some sections have to be fetched first.
      if (on && !now[module] && ON_REQUEST.includes(module) && !data[module as 'trend' | 'times' | 'places' | 'bots']) return;
      handled.current = switched;
      // A removed section: its former neighbours on the same block, else whatever moved into its place.
      const old = before[module];
      const mate = old?.with.find(m => m !== module && now[m]);
      const sheet = on ? now[module]?.sheet : mate ? now[mate]!.sheet : old?.sheet;
      if (sheet !== undefined) setShow({ sheet });
    }, 50);
    return () => clearTimeout(timer);
  });

  const entries = packed.flatMap((sheet, i) => {
    // Origin and pages share a line when they share a sheet.
    const at = sheet.findIndex((b, k) => blocks[b].key === 'sources' && blocks[sheet[k + 1]]?.key === 'pages');
    return sheet.flatMap((b, k) => {
      const toc = at < 0 || k < at || k > at + 1 ? blocks[b].toc : k === at ? [t('Origin & pages viewed')] : [];
      return toc.map(entry => ({ entry, page: i + 2 }));
    });
  });
  // A long table of contents stands in two columns, so it never reaches the title above.
  const half = entries.length > 11 ? Math.ceil(entries.length / 2) : entries.length;

  return (
    <div className="rp" lang={getLang()} style={{ '--rp-accent': accent } as CSSProperties}>
      <div className="rp-measure" ref={measure} aria-hidden="true">
        <div style={{ height: RULER }} />
        {blocks.map(b => (
          <div className="rp-block" key={b.key}>
            {b.node}
          </div>
        ))}
      </div>

      <Viewer count={packed.length + (thanks ? 2 : 1)} ruler={ruler} show={show}>
      <section className="rp-sheet rp-cover">
        {look.icon && <CoverIcon key={look.icon} src={look.icon} tile={look.tile} />}
        <div className="rp-title">
          <h1 style={{ fontSize: titleSize }}>{name}</h1>
        </div>
        <div className="rp-subtitle">
          <b>{t('Website report')}</b>
          <span>{label}</span>
          {compare && <span>{t('compared with {period}', { period: periodLabel(...compare) })}</span>}
        </div>
        <div className="rp-toc">
          <h2>{t('Contents')}</h2>
          <div style={{ '--rp-toc-gap': `${Math.min(6, Math.max(1, (285 / half - 21) / 2))}px` } as CSSProperties}>
            {[entries.slice(0, half), entries.slice(half)].map(
              (part, i) =>
                part.length > 0 && (
                  <table key={i}>
                    <tbody>
                      {part.map(({ entry, page }) => (
                        <tr key={entry}>
                          <td>{entry}</td>
                          <td>{page}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ),
            )}
          </div>
        </div>
        <div className="rp-by">
          <span>
            {creator?.logo && <img src={creator.logo} alt="" />}
            {by ? t('Created by {name}', { name: by }) : ''}
          </span>
          <span>{new Date().toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' })}</span>
        </div>
      </section>

      {packed.map((sheet, i) => (
        <section className="rp-sheet" key={i}>
          <div className="rp-head">
            <span>{name}</span>
            <span>{label}</span>
          </div>
          {sheet.map(b => (
            <div className="rp-block" key={blocks[b].key}>
              {blocks[b].node}
            </div>
          ))}
          <div className="rp-foot">
            <span>{by}</span>
            <span>{i + 2}</span>
          </div>
        </section>
      ))}
      {thanks && <ThanksSheet contact={props.data.contact} logo={creator?.logo} />}
      </Viewer>
    </div>
  );
});
