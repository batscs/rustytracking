import { ReactNode, useMemo, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { canEdit, isShared, useApi } from '../api';
import { SearchChart } from '../components/charts';
import { DateRangePicker } from '../components/controls';
import { MetricsBar, Metric } from '../components/metrics';
import { SortHeader, compareBy } from '../components/Sort';
import { Empty, ErrorMessage, Loading, Tabs } from '../components/ui';
import { ALPHA3_TO_ALPHA2 } from '../countryCodes';
import { Flag, countryName, deviceLabel, formatLongNumber, formatNumber, formatShortTime } from '../format';
import { ALL_WEBSITES, useDashboard } from '../hooks';
import { locale, t } from '../i18n';

// ---------------------------------------------------------------------------
// Types and formatting
// ---------------------------------------------------------------------------

type Totals = { clicks: number; impressions: number; ctr: number; position: number };

export type Opportunity = {
  kind: 'nearTop' | 'snippet' | 'drop' | 'cannibal' | 'bounce' | 'index';
  query?: string;
  page?: string | null;
  position?: number;
  prevPosition?: number;
  impressions?: number;
  clicks?: number;
  prevClicks?: number;
  ctr?: number;
  targetCtr?: number;
  expectedCtr?: number;
  gain: number;
  convRate?: number;
  extraConversions?: number;
  pages?: { page: string; impressions: number; clicks: number; position: number }[];
  visitors?: number;
  bounceRate?: number;
  duration?: number;
  conversions?: number;
  verdict?: string;
  coverage?: string | null;
  website?: { id: string; name: string };
};

type QueryRow = Totals & { query: string; page: string | null; prevPosition?: number; prevClicks?: number };
type PageRow = Totals & { page: string; visitors?: number; visits?: number; bounceRate?: number; duration?: number; conversions?: number };
type DimRow = Totals & { x: string };

type Report = {
  connected: boolean;
  configured: boolean;
  property?: string;
  syncedAt?: string | null;
  dataUntil?: string | null;
  inspectedAt?: string | null;
  error?: string | null;
  range?: { start: string; end: string; days: number };
  totals?: Totals;
  prev?: Totals;
  googleVisitors?: number;
  conversions?: number | null;
  series?: { date: string; clicks: number; impressions: number; position: number }[];
  queries?: QueryRow[];
  pages?: PageRow[];
  countries?: DimRow[];
  devices?: DimRow[];
  opportunities?: Opportunity[];
  rises?: { query: string; into: number; position: number; prevPosition: number; clicks: number; prevClicks: number }[];
  indexChecked?: number;
  notIndexed?: number;
  index?: { page: string; verdict: string; coverage: string | null; visitors: number; intended?: boolean }[];
};

const dec = (n: number, d = 1) => n.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (n: number) => `${(n * 100).toLocaleString(locale(), { maximumFractionDigits: n < 0.1 ? 1 : 0 })} %`;
const fmtDay = (d?: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) : '–');

function Pos({ value }: { value: number }) {
  const cls = value <= 3 ? 'top' : value <= 10 ? 'first' : 'later';
  return <span className={`pos-badge ${cls}`}>{dec(value)}</span>;
}

function PosChange({ now, before }: { now: number; before?: number }) {
  if (before === undefined) return <span className="tag-new">{t('new')}</span>;
  const diff = before - now;
  if (Math.abs(diff) < 0.1) return <span className="muted">–</span>;
  return (
    <span className={`metric-change ${diff > 0 ? 'up' : 'down'}`}>
      {diff > 0 ? '▲' : '▼'} {dec(Math.abs(diff))}
    </span>
  );
}

function totalsToMetrics(cur: Totals, prev: Totals | undefined, extra: Metric[] = []): Metric[] {
  return [
    { label: t('Clicks'), value: cur.clicks, prev: prev?.clicks },
    { label: t('Impressions'), value: cur.impressions, prev: prev?.impressions },
    { label: t('Click rate'), value: cur.ctr * 100, prev: prev && prev.impressions ? prev.ctr * 100 : undefined, format: n => `${dec(n)} %` },
    { label: t('Ø position'), value: cur.position, prev: prev && prev.impressions ? prev.position : undefined, format: n => (cur.impressions ? dec(n) : '–'), reverseColors: true },
    ...extra,
  ];
}

// ---------------------------------------------------------------------------
// Opportunities
// ---------------------------------------------------------------------------

const KIND: Record<Opportunity['kind'], { label: string; tone: 'up' | 'warn' | 'bad' }> = {
  nearTop: { label: 'Close to the top 3', tone: 'up' },
  snippet: { label: 'Good position, few clicks', tone: 'warn' },
  drop: { label: 'Losing ground', tone: 'bad' },
  cannibal: { label: 'Pages competing', tone: 'warn' },
  bounce: { label: 'Ranks, but visitors leave', tone: 'bad' },
  index: { label: "Not in Google's index", tone: 'bad' },
};

/** Position 10+ means page 2: the first step is page 1, not the top 3. */
const kindLabel = (o: Opportunity) => (o.kind === 'nearTop' && (o.position ?? 0) > 10 ? 'Almost on page 1' : KIND[o.kind].label);

const COVERAGE: Record<string, string> = {
  FAIL: 'Not indexed',
  NEUTRAL: 'Excluded from the index',
  PARTIAL: 'Indexed with problems',
};

function opportunityText(o: Opportunity): { big: ReactNode; unit: string; text: string; todo: string; extra?: string } {
  const per = t('clicks/month');
  switch (o.kind) {
    case 'nearTop':
      return {
        big: `+${formatNumber(o.gain)}`,
        unit: per,
        text: t('Position {pos} with {impr} impressions, but only {ctr} click. In the top 3 it would be about {target}.', {
          pos: dec(o.position ?? 0),
          impr: formatNumber(o.impressions ?? 0),
          ctr: pct(o.ctr ?? 0),
          target: pct(o.targetCtr ?? 0),
        }),
        todo: t('Improve the page for this search: answer it better and earlier, update the content and link to it from related pages.'),
        extra:
          o.extraConversions !== undefined && o.extraConversions >= 0.5
            ? t('≈ +{n} conversions per month at the page’s current conversion rate ({rate}).', { n: dec(o.extraConversions, o.extraConversions < 10 ? 1 : 0), rate: pct(o.convRate ?? 0) })
            : undefined,
      };
    case 'snippet':
      return {
        big: `+${formatNumber(o.gain)}`,
        unit: per,
        text: t('Position {pos}, but only {ctr} click (usual there: about {exp}). The title and description in Google do not convince.', {
          pos: dec(o.position ?? 0),
          ctr: pct(o.ctr ?? 0),
          exp: pct(o.expectedCtr ?? 0),
        }),
        todo: t('Rewrite the page title and meta description so they promise exactly what people search for.'),
        extra:
          o.extraConversions !== undefined && o.extraConversions >= 0.5
            ? t('≈ +{n} conversions per month at the page’s current conversion rate ({rate}).', { n: dec(o.extraConversions, o.extraConversions < 10 ? 1 : 0), rate: pct(o.convRate ?? 0) })
            : undefined,
      };
    case 'drop': {
      const change = o.prevClicks ? Math.round(((o.clicks ?? 0) / o.prevClicks - 1) * 100) : 0;
      return {
        big: `−${Math.abs(change)} %`,
        unit: t('clicks'),
        text: t('Position {from} → {to}, clicks {before} → {now} compared with the previous period.', {
          from: dec(o.prevPosition ?? 0),
          to: dec(o.position ?? 0),
          before: formatNumber(o.prevClicks ?? 0),
          now: formatNumber(o.clicks ?? 0),
        }),
        todo: t('Check what changed: the page itself, competitors or technical problems. Refresh the content.'),
      };
    }
    case 'cannibal':
      return {
        big: String(o.pages?.length ?? 2),
        unit: t('pages'),
        text: t('Google switches between {pages} for this search. They take impressions from each other.', {
          pages: (o.pages ?? []).map(p => p.page).join(', '),
        }),
        todo: t('Choose one page as the target for this search and link the others to it, or merge them.'),
      };
    case 'bounce':
      return {
        big: pct(o.bounceRate ?? 0),
        unit: t('bounce rate'),
        text:
          t('{clicks} clicks from Google, visits last {dur} on average.', { clicks: formatNumber(o.clicks ?? 0), dur: formatShortTime(o.duration ?? 0) }) +
          (o.conversions !== undefined ? ' ' + t('{n} of these visitors converted.', { n: formatNumber(o.conversions) }) : ''),
        todo: t('Give the answer right at the top and offer an obvious next step (product, contact, related article).'),
      };
    case 'index':
      return {
        big: formatNumber(o.visitors ?? 0),
        unit: t('visitors from other sources'),
        text: t('Google: {state}.', { state: o.coverage || t(COVERAGE[o.verdict ?? ''] ?? 'Not indexed') }),
        todo: t('Link the page from other pages and request indexing in Search Console. Check that it is not blocked (noindex, robots.txt, canonical).'),
      };
  }
}

export function OpportunityCard({ o }: { o: Opportunity }) {
  const k = KIND[o.kind];
  const x = opportunityText(o);
  const subject = o.query ?? o.page ?? '';
  return (
    <div className="opp-card">
      <div className={`opp-kind ${k.tone}`}>
        {t(kindLabel(o))}
        {o.website && <span className="muted"> · {o.website.name}</span>}
      </div>
      <code className="opp-subject" title={subject}>
        {subject}
      </code>
      {o.query && o.page && o.kind !== 'cannibal' && <div className="muted small opp-page">{o.page}</div>}
      <div className="opp-big">
        {x.big}
        <span>{x.unit}</span>
      </div>
      <p>{x.text}</p>
      {x.extra && <p className="opp-extra">{x.extra}</p>}
      <div className="opp-todo">{x.todo}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

type Col<R> = { key: string; label: string; numeric?: boolean; value: (r: R) => string | number | undefined; render?: (r: R) => ReactNode };

function SortTable<R>({ rows, cols, initial, rowKey, fillKey }: { rows: R[]; cols: Col<R>[]; initial: string; rowKey: (r: R) => string; fillKey?: (r: R) => number }) {
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: initial, dir: 'desc' });
  const sorted = useMemo(() => {
    const col = cols.find(c => c.key === sort.key) ?? cols[0];
    return [...rows].sort((a, b) => compareBy(col.value(a), col.value(b), sort.dir));
  }, [rows, cols, sort]);
  const max = fillKey ? Math.max(1, ...rows.map(fillKey)) : 1;
  if (!rows.length) return <Empty>{t('No data')}</Empty>;
  return (
    <div className="table-wrap">
      <table className="table search-table">
        <thead>
          <tr>
            {cols.map(c => (
              <th key={c.key} className={c.numeric ? 'num' : undefined}>
                <SortHeader
                  label={t(c.label)}
                  k={c.key}
                  sort={sort}
                  numeric={c.numeric}
                  onSort={(key, first) => setSort(s => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: first }))}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.slice(0, 200).map(r => (
            <tr key={rowKey(r)}>
              {cols.map((c, i) => (
                <td key={c.key} className={c.numeric ? 'num' : i === 0 ? 'fill-cell' : undefined}>
                  {i === 0 && fillKey && <i style={{ width: `${(fillKey(r) / max) * 100}%` }} />}
                  <span>{c.render ? c.render(r) : c.value(r)}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const baseCols = <R extends Totals>(): Col<R>[] => [
  { key: 'clicks', label: 'Clicks', numeric: true, value: r => r.clicks, render: r => formatNumber(r.clicks) },
  { key: 'impressions', label: 'Impressions', numeric: true, value: r => r.impressions, render: r => formatNumber(r.impressions) },
  { key: 'ctr', label: 'Click rate', numeric: true, value: r => r.ctr, render: r => pct(r.ctr) },
  { key: 'position', label: 'Position', numeric: true, value: r => r.position, render: r => <Pos value={r.position} /> },
];

type TableTab = 'queries' | 'pages' | 'countries' | 'devices' | 'index';

function SearchTables({ data }: { data: Report }) {
  const [tab, setTab] = useState<TableTab>('queries');
  const hasConv = (data.pages ?? []).some(p => p.conversions !== undefined);
  const tabs: { id: TableTab; label: string }[] = [
    { id: 'queries', label: t('Search terms') },
    { id: 'pages', label: t('Pages') },
    { id: 'countries', label: t('Countries') },
    { id: 'devices', label: t('Devices') },
  ];
  if (data.indexChecked) tabs.push({ id: 'index', label: t('Index') });
  return (
    <section className="panel">
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'queries' && (
        <SortTable<QueryRow>
          rows={data.queries ?? []}
          initial="clicks"
          rowKey={r => r.query}
          fillKey={r => r.clicks}
          cols={[
            { key: 'query', label: 'Search term', value: r => r.query, render: r => <span title={r.page ?? undefined}>{r.query}</span> },
            ...baseCols<QueryRow>(),
            { key: 'change', label: 'Change', numeric: true, value: r => (r.prevPosition === undefined ? undefined : r.prevPosition - r.position), render: r => <PosChange now={r.position} before={r.prevPosition} /> },
          ]}
        />
      )}
      {tab === 'pages' && (
        <>
          <SortTable<PageRow>
            rows={data.pages ?? []}
            initial="clicks"
            rowKey={r => r.page}
            fillKey={r => r.clicks}
            cols={[
              { key: 'page', label: 'Page', value: r => r.page },
              ...baseCols<PageRow>().slice(0, 2),
              { key: 'position', label: 'Position', numeric: true, value: r => r.position, render: r => <Pos value={r.position} /> },
              { key: 'visitors', label: 'Visitors from Google', numeric: true, value: r => r.visitors, render: r => (r.visitors === undefined ? '–' : formatNumber(r.visitors)) },
              {
                key: 'bounce',
                label: 'Bounce rate',
                numeric: true,
                value: r => r.bounceRate,
                render: r => (r.bounceRate === undefined ? '–' : <span className={r.bounceRate >= 0.65 ? 'text-danger' : undefined}>{pct(r.bounceRate)}</span>),
              },
              { key: 'duration', label: 'Visit duration', numeric: true, value: r => r.duration, render: r => (r.duration === undefined ? '–' : formatShortTime(r.duration)) },
              ...(hasConv
                ? [{ key: 'conv', label: 'Conversions', numeric: true, value: (r: PageRow) => r.conversions, render: (r: PageRow) => (r.conversions === undefined ? '–' : formatNumber(r.conversions)) }]
                : []),
            ]}
          />
          <p className="muted small table-note">{t('Clicks and positions come from Google, visitors, bounce rate and duration from this site’s own tracking (visits that came from Google).')}</p>
        </>
      )}
      {tab === 'countries' && (
        <SortTable<DimRow>
          rows={data.countries ?? []}
          initial="clicks"
          rowKey={r => r.x}
          fillKey={r => r.clicks}
          cols={[
            {
              key: 'x',
              label: 'Country',
              value: r => countryName(ALPHA3_TO_ALPHA2[r.x] ?? r.x),
              render: r => (
                <span className="label-with-icon">
                  <Flag code={ALPHA3_TO_ALPHA2[r.x]} /> {r.x === 'ZZZ' ? t('Unknown') : countryName(ALPHA3_TO_ALPHA2[r.x] ?? r.x)}
                </span>
              ),
            },
            ...baseCols<DimRow>(),
          ]}
        />
      )}
      {tab === 'devices' && (
        <SortTable<DimRow>
          rows={data.devices ?? []}
          initial="clicks"
          rowKey={r => r.x}
          fillKey={r => r.clicks}
          cols={[{ key: 'x', label: 'Device', value: r => deviceLabel(r.x.toLowerCase()) }, ...baseCols<DimRow>()]}
        />
      )}
      {tab === 'index' && (
        <>
          {(data.index ?? []).length === 0 ? (
            <Empty>{t('All {n} checked pages are in Google’s index.', { n: data.indexChecked ?? 0 })}</Empty>
          ) : (
            <SortTable
              rows={data.index ?? []}
              initial="visitors"
              rowKey={r => r.page}
              cols={[
                { key: 'page', label: 'Page', value: r => r.page },
                {
                  key: 'state',
                  label: 'Status',
                  value: r => r.coverage ?? r.verdict,
                  render: r => (
                    <>
                      {r.coverage || t(COVERAGE[r.verdict] ?? 'Not indexed')}
                      {r.intended && <span className="muted small"> · {t('usually on purpose')}</span>}
                    </>
                  ),
                },
                { key: 'visitors', label: 'Visitors', numeric: true, value: r => r.visitors, render: r => formatNumber(r.visitors) },
              ]}
            />
          )}
          <p className="muted small table-note">
            {t('Checked weekly for the {n} most visited pages.', { n: data.indexChecked ?? 0 })}
            {data.inspectedAt && ' ' + t('Last check: {date}.', { date: new Date(data.inspectedAt).toLocaleDateString(locale()) })}
          </p>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Website page
// ---------------------------------------------------------------------------

function NotConnected({ configured, websiteId }: { configured: boolean; websiteId?: string }) {
  const admin = canEdit() && !isShared();
  return (
    <section className="panel">
      <Empty>
        <p>
          {websiteId
            ? t('This website is not connected to Google Search Console yet.')
            : t('No website is connected to Google Search Console yet.')}
        </p>
        <p className="muted small">
          {t('Once connected you see which searches bring visitors, where a page is close to the top and which pages Google does not show.')}
        </p>
        {admin && (
          <Link className="button primary" to="/settings/search">
            {configured ? t('Connect website') : t('Set up Google Search Console')}
          </Link>
        )}
      </Empty>
    </section>
  );
}

function fillDays(r: Report) {
  const days: string[] = [];
  if (!r.range) return { days, clicks: [], impressions: [] };
  const map = new Map((r.series ?? []).map(s => [s.date, s]));
  const d = new Date(`${r.range.start}T12:00:00Z`);
  const end = new Date(`${r.range.end}T12:00:00Z`);
  while (d <= end && days.length < 1000) {
    days.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return { days, clicks: days.map(x => map.get(x)?.clicks ?? 0), impressions: days.map(x => map.get(x)?.impressions ?? 0) };
}

export function SearchReport() {
  const { websiteId = '' } = useParams();
  const { query } = useDashboard(websiteId);
  const { data, error } = useApi<Report>(`/websites/${websiteId}/search`, { startAt: query.startAt, endAt: query.endAt, timezone: query.timezone });
  const chart = useMemo(() => (data ? fillDays(data) : null), [data]);
  const [allOpps, setAllOpps] = useState(false);

  if (error) return <div className="page"><ErrorMessage error={error} /></div>;
  if (!data) return <Loading />;
  if (!data.connected) return <div className="page"><NotConnected configured={data.configured} websiteId={websiteId} /></div>;

  const waiting = !data.syncedAt && !data.error;
  const extra: Metric[] = [{ label: t('Visitors from Google'), value: data.googleVisitors ?? 0 }];
  if (data.conversions !== null && data.conversions !== undefined) extra.push({ label: t('Conversions from Google'), value: data.conversions });
  const opps = data.opportunities ?? [];

  return (
    <div className="page search-page">
      <div className="search-meta muted small">
        <span className={`dot ${data.error ? 'bad' : 'ok'}`} />
        {data.property?.replace(/^sc-domain:/, '')}
        {data.dataUntil && <> · {t('Google data until {date}', { date: fmtDay(data.dataUntil) })}</>}
        <span className="search-meta-note">{t('Google reports with a delay of 2–3 days; the range ends with its last day.')}</span>
      </div>
      {data.error && <div className="error-message">{t('Last sync failed: {error}', { error: data.error })}</div>}
      {waiting ? (
        <section className="panel">
          <Empty>{t('The first sync with Google is running. Depending on the size of the website this takes a few minutes.')}</Empty>
        </section>
      ) : (
        <>
          <MetricsBar metrics={totalsToMetrics(data.totals!, data.prev, extra)} />
          <section className="panel">
            <h2 className="panel-title">{t('Clicks and impressions from Google search')}</h2>
            {chart && <SearchChart days={chart.days} clicks={chart.clicks} impressions={chart.impressions} />}
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">{t('Opportunities')}</h2>
              <span className="muted small">{t('Found automatically in Google’s numbers and this site’s visits, biggest effect first. Estimates per month.')}</span>
            </div>
            {opps.length === 0 ? (
              <Empty>{t('Nothing stands out in this period.')}</Empty>
            ) : (
              <>
                <div className="opp-grid">
                  {opps.slice(0, allOpps ? 12 : 3).map((o, i) => (
                    <OpportunityCard key={`${o.kind}-${o.query ?? o.page}-${i}`} o={o} />
                  ))}
                </div>
                {opps.length > 3 && (
                  <button className="button small opp-more" onClick={() => setAllOpps(!allOpps)}>
                    {allOpps ? t('Show fewer') : t('Show all {n} opportunities', { n: Math.min(opps.length, 12) })}
                  </button>
                )}
              </>
            )}
            {(data.rises ?? []).length > 0 && (
              <div className="rises">
                <h3>{t('Moving up')}</h3>
                <ul>
                  {data.rises!.map(r => (
                    <li key={r.query}>
                      <code>{r.query}</code> {t('now in the top {n}', { n: r.into })}: {dec(r.prevPosition)} → {dec(r.position)}
                      <span className="muted"> · {t('{n} clicks', { n: formatNumber(r.clicks) })}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <SearchTables data={data} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// All websites
// ---------------------------------------------------------------------------

type OverviewData = {
  configured: boolean;
  totals: Totals;
  prev: Totals;
  notIndexed: number;
  sites: {
    id: string;
    name: string;
    domain: string | null;
    property: string;
    error: string | null;
    dataUntil: string | null;
    totals: Totals;
    prev: Totals;
    topQuery: string | null;
    opportunities: number;
    gain: number;
    notIndexed: number;
  }[];
  unmapped: { id: string; name: string; domain: string | null }[];
  opportunities: Opportunity[];
  changes: {
    type: 'drop' | 'rise' | 'siteDrop' | 'index';
    website: { id: string; name: string };
    query?: string;
    position?: number;
    prevPosition?: number;
    clicks?: number;
    prevClicks?: number;
    into?: number;
    count?: number;
  }[];
};

function changeText(c: OverviewData['changes'][number]) {
  switch (c.type) {
    case 'rise':
      return t('“{query}” now in the top {n} ({from} → {to}).', { query: c.query ?? '', n: c.into ?? 10, from: dec(c.prevPosition ?? 0), to: dec(c.position ?? 0) });
    case 'drop':
      return t('“{query}” drops from position {from} to {to}; clicks {before} → {now}.', {
        query: c.query ?? '',
        from: dec(c.prevPosition ?? 0),
        to: dec(c.position ?? 0),
        before: formatNumber(c.prevClicks ?? 0),
        now: formatNumber(c.clicks ?? 0),
      });
    case 'siteDrop':
      return t('Clicks from Google fell from {before} to {now}.', { before: formatNumber(c.prevClicks ?? 0), now: formatNumber(c.clicks ?? 0) });
    case 'index':
      return c.count === 1 ? t('1 visited page is not in Google’s index.') : t('{n} visited pages are not in Google’s index.', { n: c.count ?? 0 });
  }
}

export function SearchOverview() {
  const { query } = useDashboard(ALL_WEBSITES);
  const { data, error } = useApi<OverviewData>('/search/overview', { startAt: query.startAt, endAt: query.endAt, timezone: query.timezone });
  const { search } = useLocation();
  const gain = (data?.sites ?? []).reduce((n, s) => n + s.gain, 0);
  const count = (data?.sites ?? []).reduce((n, s) => n + s.opportunities, 0);
  const max = Math.max(1, ...(data?.sites ?? []).map(s => s.totals.clicks));

  return (
    <div className="page search-page">
      <div className="page-header">
        <h1>{t('Google Search')}</h1>
        <span className="muted">
          {data && data.sites.length > 0 && (data.sites.length === 1 ? t('1 website') : t('{n} websites', { n: data.sites.length }))}
        </span>
        <div className="header-controls">
          <DateRangePicker websiteId={ALL_WEBSITES} />
        </div>
      </div>
      <ErrorMessage error={error} />
      {!data ? (
        <Loading />
      ) : data.sites.length === 0 ? (
        <NotConnected configured={data.configured} />
      ) : (
        <>
          <MetricsBar
            metrics={totalsToMetrics(data.totals, data.prev, [
              { label: t('Opportunities'), value: count, format: n => `${formatNumber(n)}${gain ? ` · +${formatLongNumber(gain)}` : ''}` },
            ])}
          />
          <section className="panel">
            <h2 className="panel-title">{t('Websites in Google search')}</h2>
            <div className="table-wrap">
              <table className="table search-table">
                <thead>
                  <tr>
                    <th>{t('Website')}</th>
                    <th className="num">{t('Clicks')}</th>
                    <th className="num">{t('Change')}</th>
                    <th className="num">{t('Impressions')}</th>
                    <th className="num">{t('Position')}</th>
                    <th>{t('Top search term')}</th>
                    <th className="num">{t('Opportunities')}</th>
                    <th className="num">{t('Not indexed')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sites.map(s => {
                    const ch = s.prev.clicks ? Math.round((s.totals.clicks / s.prev.clicks - 1) * 100) : null;
                    return (
                      <tr key={s.id}>
                        <td className="fill-cell">
                          <i style={{ width: `${(s.totals.clicks / max) * 100}%` }} />
                          <span>
                            <Link to={`/websites/${s.id}/search${search}`}>
                              <b>{s.name}</b>
                            </Link>
                            <div className="muted small">{s.error ? <span className="text-danger">{t('Sync failed')}</span> : s.domain}</div>
                          </span>
                        </td>
                        <td className="num">{formatNumber(s.totals.clicks)}</td>
                        <td className="num">
                          {ch === null ? '–' : <span className={`metric-change ${ch >= 0 ? 'up' : 'down'}`}>{ch >= 0 ? '+' : '−'}{Math.abs(ch)} %</span>}
                        </td>
                        <td className="num">{formatNumber(s.totals.impressions)}</td>
                        <td className="num">{s.totals.impressions ? <Pos value={s.totals.position} /> : '–'}</td>
                        <td>{s.topQuery ?? <span className="muted">–</span>}</td>
                        <td className="num">
                          {s.opportunities}
                          {s.gain > 0 && <span className="muted small"> · +{formatLongNumber(s.gain)}</span>}
                        </td>
                        <td className={`num${s.notIndexed ? ' text-danger' : ''}`}>{s.notIndexed || '–'}</td>
                      </tr>
                    );
                  })}
                  {data.unmapped.map(w => (
                    <tr key={w.id} className="muted">
                      <td>
                        <b>{w.name}</b>
                        <div className="small">{w.domain}</div>
                      </td>
                      <td colSpan={7}>
                        {t('Not connected to Search Console')}
                        {canEdit() && (
                          <>
                            {' · '}
                            <Link to="/settings/search">{t('Connect')}</Link>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small table-note">{t('“+” after the opportunities: estimated extra clicks per month if they are fixed.')}</p>
          </section>

          <div className="grid two">
            <section className="panel">
              <h2 className="panel-title">{t('What changed')}</h2>
              {data.changes.length === 0 ? (
                <Empty>{t('No notable changes in this period.')}</Empty>
              ) : (
                <ul className="change-feed">
                  {data.changes.map((c, i) => (
                    <li key={i} className={c.type === 'rise' ? 'good' : 'bad'}>
                      <Link to={`/websites/${c.website.id}/search${search}`}>
                        <b>{c.website.name}</b>
                      </Link>{' '}
                      {changeText(c)}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="panel">
              <h2 className="panel-title">{t('Biggest opportunities')}</h2>
              {data.opportunities.length === 0 ? (
                <Empty>{t('Nothing stands out in this period.')}</Empty>
              ) : (
                <div className="table-wrap">
                  <table className="table search-table">
                    <thead>
                      <tr>
                        <th>{t('Search term / page')}</th>
                        <th>{t('Website')}</th>
                        <th>{t('Type')}</th>
                        <th className="num">{t('Effect')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.opportunities.map((o, i) => (
                        <tr key={i}>
                          <td className="wrap">{o.query ?? o.page}</td>
                          <td>
                            <Link to={`/websites/${o.website?.id}/search${search}`}>{o.website?.name}</Link>
                          </td>
                          <td className="muted">{t(kindLabel(o))}</td>
                          <td className="num">+{formatNumber(o.gain)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
