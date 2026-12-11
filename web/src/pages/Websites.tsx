import { SortHeader, compareBy, useSort } from '../components/Sort';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { canEdit, get, useApi } from '../api';
import { Empty, ErrorMessage, Favicon, Loading } from '../components/ui';
import { formatLongNumber, formatNumber } from '../format';
import { TIMEZONE, buckets, parseRange } from '../dates';
import { t } from '../i18n';

export type Website = {
  id: string;
  name: string;
  domain: string | null;
  allowedDomains: string[];
  shareId: string | null;
  createdAt: string;
  uptimeOn?: boolean;
  speedOn?: boolean;
  searchOn?: boolean;
  bingOn?: boolean;
  shareViewedAt?: string | null;
  shareViews?: number;
  sharePages?: string[] | null;
  shareSessionPrivacy?: boolean;
  shareTheme?: string | null;
  shareLang?: string | null;
  botFilter?: 'strict' | 'balanced' | 'off';
  customBotFilter?: boolean;
  defaultBotFilter?: 'strict' | 'balanced' | 'off';
};

type Point = { x: string; y: number };
type Stats = { visitors: number; pageviews: number; comparison?: { visitors: number; pageviews: number } };
type SiteData = { stats?: Stats; online?: number };

/** Small 7-day area line of visitors (3-hour blocks). */
function Sparkline({ websiteId, startAt, endAt }: { websiteId: string; startAt: number; endAt: number }) {
  const { data } = useApi<{ sessions: Point[] }>(`/websites/${websiteId}/pageviews`, {
    startAt,
    endAt,
    unit: 'hour',
    timezone: TIMEZONE,
  });
  const labels = useMemo(() => buckets(startAt, endAt, 'hour'), [startAt, endAt]);
  const values = useMemo(() => {
    const m = new Map((data?.sessions ?? []).map(p => [p.x, Number(p.y)]));
    const hourly = labels.map(l => m.get(l) ?? 0);
    // Seven days of hours are too jagged for a small line; sum them into 3-hour blocks.
    const out: number[] = [];
    for (let i = 0; i < hourly.length; i += 3) out.push(hourly.slice(i, i + 3).reduce((a, b) => a + b, 0));
    return out;
  }, [data, labels]);
  const w = 190;
  const h = 26;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => `${((i / Math.max(1, values.length - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 6)).toFixed(1)}`);
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      {data && (
        <>
          <path d={`M0,${h} L${pts.join(' L')} L${w},${h} Z`} fill="var(--bar)" />
          <polyline points={pts.join(' ')} fill="none" stroke="var(--data)" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </>
      )}
    </svg>
  );
}

function change(now?: number, prev?: number) {
  if (now === undefined || prev === undefined) return null;
  if (!prev) return now ? 100 : 0;
  return Math.round(((now - prev) / prev) * 100);
}

function Change({ pct }: { pct: number | null }) {
  if (pct === null) return <span className="chg flat" />;
  if (pct === 0) return <span className="chg flat">0%</span>;
  return (
    <span className={`chg${pct < 0 ? ' down' : ''}`}>
      {pct > 0 ? '+' : '−'}
      {Math.abs(pct)}%
    </span>
  );
}

const SITE_SORT_KEYS = ['name', 'trend', 'visitors', 'views', 'change', 'online'] as const;
type SiteSortKey = (typeof SITE_SORT_KEYS)[number];

export function Websites() {
  const { data, loading, error } = useApi<{ data: Website[] }>('/websites', { pageSize: 500 });
  const range = useMemo(() => parseRange('7day'), []);
  const [search, setSearch] = useState('');
  const [sites, setSites] = useState<Record<string, SiteData>>({});
  const { sort, toggle } = useSort<SiteSortKey>('rt.sort.websites', { key: 'name', dir: 'asc' }, SITE_SORT_KEYS);

  // Stats and online counts for all websites (also used for sorting and the summary).
  useEffect(() => {
    if (!data) return;
    let cancelled = false;
    const load = () =>
      data.data.forEach(w => {
        get<Stats>(`/websites/${w.id}/stats`, { startAt: range.startAt, endAt: range.endAt, timezone: TIMEZONE })
          .then(stats => !cancelled && setSites(s => ({ ...s, [w.id]: { ...s[w.id], stats } })))
          .catch(() => {});
        get<{ visitors: number }>(`/websites/${w.id}/active`)
          .then(a => !cancelled && setSites(s => ({ ...s, [w.id]: { ...s[w.id], online: a.visitors } })))
          .catch(() => {});
      });
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [data, range]);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.data ?? [])
      .filter(w => !q || w.name.toLowerCase().includes(q) || (w.domain ?? '').toLowerCase().includes(q))
      .sort((a, b) => {
        const value = (w: Website): string | number | undefined => {
          const st = sites[w.id]?.stats;
          switch (sort.key) {
            case 'name':
              return w.name;
            // The sparkline shows the last 7 days of visitors.
            case 'trend':
            case 'visitors':
              return st?.visitors;
            case 'views':
              return st?.pageviews;
            case 'change':
              return change(st?.visitors, st?.comparison?.visitors) ?? undefined;
            case 'online':
              return sites[w.id]?.online;
          }
        };
        return compareBy(value(a), value(b), sort.dir) || a.name.localeCompare(b.name);
      });
  }, [data, search, sites, sort]);

  const totals = useMemo(() => {
    const all = Object.values(sites);
    const sum = (f: (s: SiteData) => number | undefined) => all.reduce((n, s) => n + (f(s) ?? 0), 0);
    return {
      visitors: sum(s => s.stats?.visitors),
      views: sum(s => s.stats?.pageviews),
      prevVisitors: sum(s => s.stats?.comparison?.visitors),
      prevViews: sum(s => s.stats?.comparison?.pageviews),
      online: sum(s => s.online),
    };
  }, [sites]);

  const count = data?.data.length ?? 0;

  return (
    <div className="page">
      <div className="sites-top">
        <h1>{t('Websites')}</h1>
        <span className="muted">
          {count === 1 ? t('1 website · last 7 days') : t('{n} websites · last 7 days', { n: count })}
        </span>
        <input className="search-input" placeholder={t('Search')} value={search} onChange={e => setSearch(e.target.value)} />
        {canEdit() && (
          <Link className="button primary" to="/settings/websites?add=1">
            {t('Add website')}
          </Link>
        )}
      </div>

      {count > 0 && (
        <div className="sites-summary">
          <div className="metric-card">
            <div className="metric-card-label">{t('Visitors')}</div>
            <div className="metric-card-value">
              {formatLongNumber(totals.visitors)}
              <SummaryChange now={totals.visitors} prev={totals.prevVisitors} />
            </div>
          </div>
          <div className="metric-card">
            <div className="metric-card-label">{t('Views')}</div>
            <div className="metric-card-value">
              {formatLongNumber(totals.views)}
              <SummaryChange now={totals.views} prev={totals.prevViews} />
            </div>
          </div>
          <div className="metric-card">
            <div className="metric-card-label">{t('Online now')}</div>
            <div className="metric-card-value">{formatNumber(totals.online)}</div>
          </div>
        </div>
      )}

      <ErrorMessage error={error} />
      {!data && loading && <Loading />}
      {data && count === 0 && (
        <Empty>
          {canEdit() ? (
            <>
              {t('No websites yet.')} <Link to="/settings/websites?add=1">{t('Add your first website')}</Link>.
            </>
          ) : (
            t('No websites have been shared with you yet.')
          )}
        </Empty>
      )}
      {list.length > 0 && (
        <div className="sites-table">
          <div className="sites-head">
            <span />
            <SortHeader label={t('Website')} k="name" sort={sort} onSort={toggle} />
            <SortHeader label={t('Last 7 days')} k="trend" sort={sort} onSort={toggle} numeric />
            <SortHeader label={t('Visitors')} k="visitors" sort={sort} onSort={toggle} numeric />
            <SortHeader label={t('Views')} k="views" sort={sort} onSort={toggle} numeric />
            <SortHeader label={t('Change')} k="change" sort={sort} onSort={toggle} numeric />
            <SortHeader label={t('Online')} k="online" sort={sort} onSort={toggle} numeric />
          </div>
          {list.map(w => {
            const d = sites[w.id];
            const online = d?.online ?? 0;
            return (
              <Link key={w.id} to={`/websites/${w.id}`} className="sites-row">
                <Favicon websiteId={w.id} name={w.name} />
                <div style={{ minWidth: 0 }}>
                  <div className="site-name">{w.name}</div>
                  <div className="site-domain">{w.domain || '—'}</div>
                </div>
                <div className="spark-cell">
                  <Sparkline websiteId={w.id} startAt={range.startAt} endAt={range.endAt} />
                </div>
                <span className="num">{d?.stats ? formatLongNumber(d.stats.visitors) : '…'}</span>
                <span className="num">{d?.stats ? formatLongNumber(d.stats.pageviews) : '…'}</span>
                <Change pct={change(d?.stats?.visitors, d?.stats?.comparison?.visitors)} />
                <span className={`onl${online ? '' : ' idle'}`}>
                  {online ? (
                    <>
                      <i />
                      {formatNumber(online)}
                    </>
                  ) : (
                    '—'
                  )}
                </span>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SummaryChange({ now, prev }: { now: number; prev: number }) {
  const pct = change(now, prev);
  if (pct === null || pct === 0) return null;
  return (
    <span className={`metric-change ${pct > 0 ? 'up' : 'down'}`}>
      {pct > 0 ? '+' : '−'}
      {Math.abs(pct)}%
    </span>
  );
}
