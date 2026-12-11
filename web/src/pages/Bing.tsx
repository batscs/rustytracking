import { ReactNode, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { canEdit, isShared, useApi } from '../api';
import { SearchChart } from '../components/charts';
import { Metric, MetricsBar } from '../components/metrics';
import { SortHeader, compareBy } from '../components/Sort';
import { Empty, ErrorMessage, Loading, Tabs } from '../components/ui';
import { formatNumber } from '../format';
import { useDashboard } from '../hooks';
import { locale, t } from '../i18n';

type BingTotals = { clicks: number; impressions: number; ctr: number; position: number };
type BingRow = BingTotals & { query?: string; page?: string };
type CrawlRow = {
  date: string;
  crawledPages: number;
  crawlErrors: number;
  inIndex: number;
  inLinks: number;
  blockedByRobots: number;
  code2xx: number;
  code3xx: number;
  code4xx: number;
  code5xx: number;
};

type BingData = {
  connected: boolean;
  configured: boolean;
  siteUrl?: string;
  syncedAt?: string | null;
  dataUntil?: string | null;
  error?: string | null;
  range?: { start: string; end: string; days: number };
  totals?: BingTotals;
  prev?: BingTotals;
  bingVisitors?: number;
  series?: { date: string; clicks: number; impressions: number; position: number }[];
  queries?: BingRow[];
  pages?: BingRow[];
  crawl?: { latest: CrawlRow | null; series: CrawlRow[] };
  backlinks?: { total: number; domains: { domain: string; count: number }[] };
};

const dec = (n: number, d = 1) => n.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (n: number) => `${(n * 100).toLocaleString(locale(), { maximumFractionDigits: n < 0.1 ? 1 : 0 })} %`;
const fmtDay = (d?: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) : '–');

function Pos({ value }: { value: number }) {
  if (!value) return <span className="muted">–</span>;
  const cls = value <= 3 ? 'top' : value <= 10 ? 'first' : 'later';
  return <span className={`pos-badge ${cls}`}>{dec(value)}</span>;
}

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

const baseCols = <R extends BingTotals>(): Col<R>[] => [
  { key: 'clicks', label: 'Clicks', numeric: true, value: r => r.clicks, render: r => formatNumber(r.clicks) },
  { key: 'impressions', label: 'Impressions', numeric: true, value: r => r.impressions, render: r => formatNumber(r.impressions) },
  { key: 'ctr', label: 'Click rate', numeric: true, value: r => r.ctr, render: r => pct(r.ctr) },
  { key: 'position', label: 'Position', numeric: true, value: r => r.position, render: r => <Pos value={r.position} /> },
];

function fillDays(r: BingData) {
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

type BingTab = 'queries' | 'pages' | 'backlinks' | 'crawl';

function BingTables({ data }: { data: BingData }) {
  const [tab, setTab] = useState<BingTab>('queries');
  const latest = data.crawl?.latest;
  const tabs: { id: BingTab; label: string }[] = [
    { id: 'queries', label: t('Search terms') },
    { id: 'pages', label: t('Pages') },
    { id: 'backlinks', label: t('Backlinks') },
    { id: 'crawl', label: t('Crawl & Index') },
  ];
  return (
    <section className="panel">
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'queries' && (
        <SortTable<BingRow>
          rows={data.queries ?? []}
          initial="clicks"
          rowKey={r => r.query ?? ''}
          fillKey={r => r.clicks}
          cols={[{ key: 'query', label: 'Search term', value: r => r.query ?? '' }, ...baseCols<BingRow>()]}
        />
      )}
      {tab === 'pages' && (
        <SortTable<BingRow>
          rows={data.pages ?? []}
          initial="clicks"
          rowKey={r => r.page ?? ''}
          fillKey={r => r.clicks}
          cols={[{ key: 'page', label: 'Page', value: r => r.page ?? '' }, ...baseCols<BingRow>()]}
        />
      )}
      {tab === 'backlinks' && (
        <>
          <SortTable<{ domain: string; count: number }>
            rows={data.backlinks?.domains ?? []}
            initial="count"
            rowKey={r => r.domain}
            fillKey={r => r.count}
            cols={[
              { key: 'domain', label: 'Referring domain', value: r => r.domain },
              { key: 'count', label: 'Inbound links', numeric: true, value: r => r.count, render: r => formatNumber(r.count) },
            ]}
          />
          <p className="muted small table-note">{t('Backlink counts and referring domains reported by Bing Webmaster Tools.')}</p>
        </>
      )}
      {tab === 'crawl' && (
        <>
          {latest ? (
            <div className="metrics-bar compact" style={{ marginBottom: 14 }}>
              <div className="metric-card">
                <div className="metric-card-label">{t('Pages in index')}</div>
                <div className="metric-card-value">{formatNumber(latest.inIndex)}</div>
              </div>
              <div className="metric-card">
                <div className="metric-card-label">{t('Crawled pages')}</div>
                <div className="metric-card-value">{formatNumber(latest.crawledPages)}</div>
              </div>
              <div className="metric-card">
                <div className="metric-card-label">{t('Crawl errors')}</div>
                <div className="metric-card-value">{formatNumber(latest.crawlErrors)}</div>
              </div>
              <div className="metric-card">
                <div className="metric-card-label">{t('Blocked by robots.txt')}</div>
                <div className="metric-card-value">{formatNumber(latest.blockedByRobots)}</div>
              </div>
            </div>
          ) : (
            <Empty>{t('No crawl statistics available yet.')}</Empty>
          )}
          {(data.crawl?.series ?? []).length > 0 && (
            <SortTable<CrawlRow>
              rows={[...(data.crawl?.series ?? [])].reverse()}
              initial="date"
              rowKey={r => r.date}
              cols={[
                { key: 'date', label: 'Date', value: r => r.date, render: r => fmtDay(r.date) },
                { key: 'inIndex', label: 'Pages in index', numeric: true, value: r => r.inIndex, render: r => formatNumber(r.inIndex) },
                { key: 'crawledPages', label: 'Crawled pages', numeric: true, value: r => r.crawledPages, render: r => formatNumber(r.crawledPages) },
                { key: 'crawlErrors', label: 'Crawl errors', numeric: true, value: r => r.crawlErrors, render: r => formatNumber(r.crawlErrors) },
                { key: 'code2xx', label: '2xx', numeric: true, value: r => r.code2xx, render: r => formatNumber(r.code2xx) },
                { key: 'code4xx', label: '4xx', numeric: true, value: r => r.code4xx, render: r => formatNumber(r.code4xx) },
                { key: 'code5xx', label: '5xx', numeric: true, value: r => r.code5xx, render: r => formatNumber(r.code5xx) },
              ]}
            />
          )}
        </>
      )}
    </section>
  );
}

export function BingReport() {
  const { websiteId = '' } = useParams();
  const { query } = useDashboard(websiteId);
  const { data, error } = useApi<BingData>(`/websites/${websiteId}/bing`, { startAt: query.startAt, endAt: query.endAt, timezone: query.timezone });
  const chart = useMemo(() => (data ? fillDays(data) : null), [data]);

  if (error) return <div className="page"><ErrorMessage error={error} /></div>;
  if (!data) return <Loading />;
  if (!data.connected) {
    return (
      <div className="page">
        <section className="panel">
          <Empty>
            <p>{t('This website is not connected to Bing Webmaster Tools yet.')}</p>
            <p className="muted small">
              {t('Once connected you see Bing search queries, top pages, crawl statistics and referring backlinks.')}
            </p>
            {canEdit() && !isShared() && (
              <Link className="button primary" to="/settings/search?tab=bing">
                {data.configured ? t('Connect website') : t('Set up Bing Webmaster Tools')}
              </Link>
            )}
          </Empty>
        </section>
      </div>
    );
  }

  const waiting = !data.syncedAt && !data.error;
  const cur = data.totals;
  const prev = data.prev;
  const metrics: Metric[] | null = cur
    ? [
        { label: t('Clicks'), value: cur.clicks, prev: prev?.clicks },
        { label: t('Impressions'), value: cur.impressions, prev: prev?.impressions },
        { label: t('Click rate'), value: cur.ctr * 100, prev: prev && prev.impressions ? prev.ctr * 100 : undefined, format: n => `${dec(n)} %` },
        { label: t('Ø position'), value: cur.position, prev: prev && prev.impressions ? prev.position : undefined, format: n => (cur.position ? dec(n) : '–'), reverseColors: true },
        { label: t('Visitors from Bing'), value: data.bingVisitors ?? 0 },
        { label: t('Inbound links'), value: data.backlinks?.total ?? data.crawl?.latest?.inLinks ?? 0 },
      ]
    : null;

  return (
    <div className="page search-page">
      <div className="search-meta muted small">
        <span className={`dot ${data.error ? 'bad' : 'ok'}`} />
        {data.siteUrl}
        {data.dataUntil && <> · {t('Bing data until {date}', { date: fmtDay(data.dataUntil) })}</>}
      </div>
      {data.error && <div className="error-message">{t('Last sync failed: {error}', { error: data.error })}</div>}
      {waiting ? (
        <section className="panel">
          <Empty>{t('The first sync with Bing is running. This usually takes only a moment.')}</Empty>
        </section>
      ) : (
        <>
          <MetricsBar metrics={metrics} />
          <section className="panel">
            <h2 className="panel-title">{t('Clicks and impressions from Bing search')}</h2>
            {chart && <SearchChart days={chart.days} clicks={chart.clicks} impressions={chart.impressions} />}
          </section>
          <BingTables data={data} />
        </>
      )}
    </div>
  );
}
