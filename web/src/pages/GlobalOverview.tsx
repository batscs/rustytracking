import { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useApi } from '../api';
import { EventsChart, PageviewsChart } from '../components/charts';
import { BotFilterButton, DateRangePicker, FilterButton, FilterChips } from '../components/controls';
import { MetricRows, MetricsBar, Row, rowsWithPercent, statsToMetrics } from '../components/metrics';
import { Empty, ErrorMessage, Loading, Tabs } from '../components/ui';
import { WorldMap } from '../components/WorldMap';
import { timeAgo } from '../dates';
import { formatLongNumber } from '../format';
import { ALL_WEBSITES, useDashboard } from '../hooks';
import { t } from '../i18n';
import { fmtDuration } from './Monitoring';

type OverviewData = {
  defaultBotFilter?: 'strict' | 'balanced' | 'off';
  websites: { id: string; name: string; domain: string | null; visitors: number; visits: number; pageviews: number; prevVisitors: number }[];
  totals: Record<string, number> & { comparison: Record<string, number> };
  series: { pageviews: { x: string; y: number }[]; sessions: { x: string; y: number }[] };
  bySite: { x: string; t: string; y: number }[];
  referrers: Row[];
  countries: Row[];
  uptime: { monitored: number; down: { id: string; name: string; since: string }[]; incidents: number; downtimeMs: number };
};

type ChartMode = 'total' | 'site';

export function GlobalOverview() {
  // Filters (e.g. referrer = google.com) apply to every website and carry over when one is opened.
  const { range, query, setFilter } = useDashboard(ALL_WEBSITES);
  const { data, loading, error } = useApi<OverviewData>('/overview', query);
  const [mode, setMode] = useState<ChartMode>('total');
  const { search } = useLocation();
  const navigate = useNavigate();

  const sites = useMemo(() => {
    const rows = (data?.websites ?? []).map(w => ({ x: w.name, y: w.visitors, id: w.id }));
    rows.sort((a, b) => b.y - a.y || a.x.localeCompare(b.x));
    return rowsWithPercent(rows).rows as (Row & { id: string; pct: number; fill: number })[];
  }, [data]);
  const referrers = useMemo(() => rowsWithPercent(data?.referrers).rows.slice(0, 12), [data]);
  // A date range from the URL (?date=...) carries over to a website's own dashboard.
  const keep = search;

  return (
    <div className="page global-overview">
      <div className="page-header">
        <h1>{t('Overview')}</h1>
        <span className="muted">
          {data
            ? data.websites.length === 1
              ? t('1 website combined')
              : t('{n} websites combined', { n: data.websites.length })
            : ''}
        </span>
        <div className="header-controls">
          <FilterButton websiteId={ALL_WEBSITES} />
          <BotFilterButton websiteId={ALL_WEBSITES} defaultMode={data?.defaultBotFilter ?? 'strict'} />
          <DateRangePicker websiteId={ALL_WEBSITES} />
        </div>
      </div>

      <FilterChips websiteId={ALL_WEBSITES} />
      <ErrorMessage error={error} />
      <MetricsBar metrics={statsToMetrics(data?.totals)} loading={loading} />

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">{t('Traffic over time')}</h2>
          <Tabs<ChartMode>
            value={mode}
            onChange={setMode}
            tabs={[
              { id: 'total', label: t('Total') },
              { id: 'site', label: t('By website') },
            ]}
          />
        </div>
        {mode === 'total' ? (
          <PageviewsChart
            pageviews={data?.series.pageviews}
            sessions={data?.series.sessions}
            startAt={range.startAt}
            endAt={range.endAt}
            unit={range.unit}
            height={340}
          />
        ) : (
          <EventsChart data={data?.bySite} startAt={range.startAt} endAt={range.endAt} unit={range.unit} height={340} />
        )}
      </section>

      <div className="grid two">
        <section className="panel">
          <h2 className="panel-title">{t('Visitors per website')}</h2>
          {!data && loading ? (
            <Loading />
          ) : sites.length === 0 ? (
            <Empty />
          ) : (
            <MetricRows
              type="website"
              rows={sites}
              metricLabel="Visitors"
              onSelect={r => navigate(`/websites/${(r as unknown as { id: string }).id}${keep}`)}
            />
          )}
        </section>
        <section className="panel">
          <h2 className="panel-title">{t('Where visitors come from')}</h2>
          {!data && loading ? <Loading /> : referrers.length === 0 ? <Empty /> : (
            <MetricRows type="referrer" rows={referrers} metricLabel="Visitors" onSelect={r => r.x && setFilter('referrer', 'eq', r.x)} />
          )}
        </section>
      </div>

      <div className="grid two-one">
        <section className="panel map-panel">
          <WorldMap data={data?.countries} />
        </section>
        <section className="panel uptime-glance">
          <h2 className="panel-title">{t('Uptime')}</h2>
          {!data ? (
            <Loading />
          ) : data.uptime.monitored === 0 ? (
            <Empty>{t('No website is monitored yet.')}</Empty>
          ) : (
            <>
              <div className="glance-status">
                {data.uptime.down.length === 0 ? (
                  <span className="glance-ok">
                    <i /> {t('All {n} monitored websites are up', { n: data.uptime.monitored })}
                  </span>
                ) : (
                  data.uptime.down.map(d => (
                    <Link key={d.id} className="glance-down" to={`/websites/${d.id}/uptime`}>
                      <i /> {t('{name} is down', { name: d.name })} <span className="muted">· {timeAgo(d.since)}</span>
                    </Link>
                  ))
                )}
              </div>
              <div className="glance-numbers">
                <div>
                  <div className="metric-card-label">{t('Unplanned incidents')}</div>
                  <div className="metric-card-value">{formatLongNumber(data.uptime.incidents)}</div>
                </div>
                <div>
                  <div className="metric-card-label">{t('Unplanned downtime')}</div>
                  <div className="metric-card-value">{data.uptime.downtimeMs > 0 ? fmtDuration(data.uptime.downtimeMs) : '–'}</div>
                </div>
              </div>
              <Link className="button small" to={`/incidents${keep}`}>
                {t('Go to incidents')} ›
              </Link>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
