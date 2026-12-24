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
  buckets: { unit: 'day' | 'week' | 'month'; rows: { from: string; to: string; visitors: number }[] } | null;
  sources: (ListRow & { channel: string })[];
  lists: Record<'path' | 'entry' | 'channel' | 'referrer' | 'country' | 'device' | 'event', ListRow[]>;
  conversions: {
    visitors: number;
    converted: number;
    prevVisitors: number;
    prevConverted: number;
    goals: { name: string; converted: number; prev: number }[];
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
};

export const REPORT_MODULES = ['sources', 'pages', 'devices', 'countries', 'goals', 'events', 'search', 'uptime'] as const;
export type ReportModule = (typeof REPORT_MODULES)[number];
export const DEFAULT_MODULES: ReportModule[] = ['sources', 'pages', 'devices', 'goals', 'search'];
export const MODULE_LABELS: Record<ReportModule, string> = {
  sources: 'Origin of visitors',
  pages: 'Pages',
  devices: 'Devices',
  countries: 'Countries',
  goals: 'Goals reached',
  events: 'Events',
  search: 'Google search',
  uptime: 'Availability',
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
    case 'goals':
      return !!d.conversions && d.conversions.converted > 0;
    case 'events':
      return d.lists.event.length > 0;
    case 'search':
      return !!d.search?.hasData && d.search.current.impressions > 0;
    case 'uptime':
      return d.uptime?.current.availability != null;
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
        t('Google names the search term for only {n} of {total} impressions. It withholds rare terms for privacy.', {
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

const VisitorChart = localized(function VisitorChart({ buckets, accent }: { buckets: NonNullable<ReportData['buckets']>; accent: string }) {
  const { unit, rows } = buckets;
  const [W, H, top, bottom] = [642, 230, 20, 20];
  const max = Math.max(1, ...rows.map(r => r.visitors));
  const best = rows.reduce((b, r, i) => (r.visitors > rows[b].visitors ? i : b), 0);
  const step = W / rows.length;
  const bar = Math.min(step * 0.72, 56);
  const base = H - bottom;
  // As many labels as fit: numbers and dates never touch.
  const every = Math.max(1, Math.ceil(38 / step));
  const label = (r: { from: string }) =>
    noon(r.from).toLocaleDateString(locale(), unit === 'month' ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'numeric' });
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
      <h2>{t(unit === 'day' ? 'Visitors per day' : unit === 'week' ? 'Visitors per week' : 'Visitors per month')}</h2>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={caption}>
        {rows.map((r, i) => {
          const x = i * step + (step - bar) / 2;
          const y = top + (base - top) * (1 - r.visitors / max);
          const round = Math.min(2, base - y);
          return (
            <g key={r.from}>
              {r.visitors > 0 && (
                <path
                  d={`M${x},${base}V${y + round}q0,${-round} ${round},${-round}H${x + bar - round}q${round},0 ${round},${round}V${base}Z`}
                  fill={i === best ? accent : tint(accent, 0.36)}
                />
              )}
              {r.visitors > 0 && (i === best || step >= 30) && (
                <text className="rp-value" x={x + bar / 2} y={y - 6}>
                  {formatNumber(r.visitors)}
                </text>
              )}
              {i % every === 0 && (
                <text x={Math.max(12, x + bar / 2)} y={H - 4}>
                  {label(r)}
                </text>
              )}
            </g>
          );
        })}
        <line x1="0" x2={W} y1={base} y2={base} />
      </svg>
      <p className="rp-caption">{caption}</p>
    </>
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
    </>
  );
});

// ---------------------------------------------------------------------------
// Document: blocks are measured and packed into A4 sheets
// ---------------------------------------------------------------------------

type Block = { key: string; toc: string[]; node: ReactNode };

/** Reference length for measuring: 378 px are 100.01 mm. */
const RULER = 378;
const RULER_MM = (378 / 96) * 25.4;
/** Height for content on a sheet: 297 mm minus margins, running head and footer. */
const SHEET_MM = 248;
const GAP_MM = 14;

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
  if (has('sources')) blocks.push({ key: 'sources', toc: [t('Origin of visitors')], node: <Sources data={d} accent={accent} compare={compare} /> });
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
  if (has('devices')) halves.push({ key: 'devices', rows: d.lists.device.map(r => ({ ...r, icon: { type: 'device', value: r.x }, label: DEVICE[r.x] ? t(DEVICE[r.x]) : deviceLabel(r.x) })) });
  if (has('goals')) {
    const goals = d.conversions!.goals.filter(g => g.converted > 0 || (compare && g.prev > 0));
    halves.push({ key: 'goals', rows: goals.sort((a, b) => b.converted - a.converted).map(g => ({ label: g.name, y: g.converted, prev: g.prev })) });
  }
  if (has('countries')) halves.push({ key: 'countries', rows: d.lists.country.map(r => ({ ...r, icon: { type: 'country', value: r.x }, label: countryName(r.x) })) });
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
  return blocks;
}
const DEVICE: Record<string, string> = { desktop: 'Computer', laptop: 'Laptop', mobile: 'Smartphone', tablet: 'Tablet' };

/** Fills sheets in order; a block never splits, it moves to the next sheet as a whole. */
export function packSheets(heights: number[], room: number, gap: number): number[][] {
  const sheets: number[][] = [];
  let used = Infinity;
  heights.forEach((h, i) => {
    if (used + gap + h > room) {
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
function Viewer({ count, ruler, children }: { count: number; ruler: () => number; children: ReactNode }) {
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
        const zoom = Math.min(1, Math.max(MIN_ZOOM, (window.innerHeight / scale - top - 72) / SHEET.height));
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
    const next = packSheets(items.map(h => (h / unit) * RULER_MM), SHEET_MM, GAP_MM);
    setSheets(old => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
  });

  // Data can change a render before the sheets are repacked.
  const packed = sheets.flat().length === blocks.length ? sheets : blocks.map((_, i) => [i]);
  const { name } = props;
  const label = periodLabel(...period);
  const longestWord = Math.max(...name.split(/\s+/).map(w => w.length), 13);
  const titleSize = Math.min(58, (58 * 13) / longestWord, name.length > 45 ? 42 : 58);
  const by = creator?.name ?? '';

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

      <Viewer count={packed.length + 1} ruler={ruler}>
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
          <table>
            <tbody>
              {packed.flatMap((sheet, i) =>
                sheet.flatMap(b =>
                  blocks[b].toc.map(entry => (
                    <tr key={entry}>
                      <td>{entry}</td>
                      <td>{i + 2}</td>
                    </tr>
                  )),
                ),
              )}
            </tbody>
          </table>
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
      </Viewer>
    </div>
  );
});
