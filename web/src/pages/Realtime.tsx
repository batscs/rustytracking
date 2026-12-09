import { useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../api';
import { PageviewsChart } from '../components/charts';
import { MetricsBar } from '../components/metrics';
import { WorldMap } from '../components/WorldMap';
import { Empty, Loading, Tabs } from '../components/ui';
import { Flag, MetricLabel, browserLabel, countryName, deviceLabel, formatLongNumber, osLabel } from '../format';
import { TIMEZONE } from '../dates';
import { useDashboard } from '../hooks';
import { getLang, locale, t } from '../i18n';
import { SessionDialogHost, SessionLink } from './Sessions';

type RealtimeEvent = {
  __type: 'session' | 'pageview' | 'event';
  sessionId: string;
  eventName: string | null;
  createdAt: string;
  browser: string | null;
  os: string | null;
  device: string | null;
  country: string | null;
  urlPath: string;
  referrerDomain: string | null;
};

function Ranked({ data, type, label }: { data?: Record<string, number>; type: string; label: string }) {
  const rows = Object.entries(data ?? {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15);
  const total = rows.reduce((s, r) => s + r[1], 0);
  if (!rows.length) return <Empty />;
  return (
    <div className="metric-rows">
      <div className="metric-row header">
        <span>{label}</span>
        <span className="metric-row-value">{t('Count')}</span>
        <span />
      </div>
      {rows.map(([k, v]) => {
        const pct = total ? (v / total) * 100 : 0;
        return (
          <div className="metric-row" key={k}>
            <span className="metric-row-label">
              <MetricLabel type={type} value={k} />
            </span>
            <span className="metric-row-value">{formatLongNumber(v)}</span>
            <span className="metric-row-pct">
              <span className="bar" style={{ width: `${pct}%` }} />
              <span className="pct-text">{Math.round(pct)}%</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function Realtime() {
  const { websiteId = '' } = useParams();
  const { filters, botsParam } = useDashboard(websiteId);
  const filterQuery = useMemo(() => {
    const q: Record<string, string> = { timezone: TIMEZONE };
    for (const f of filters) q[f.name] = f.operator === 'eq' ? f.value : `${f.operator}.${f.value}`;
    if (botsParam) q.bots = botsParam;
    return q;
  }, [filters, botsParam]);
  const { data, loading } = useApi(`/realtime/${websiteId}`, filterQuery, 5000);
  const [tab, setTab] = useState<'all' | 'pageview' | 'event' | 'session'>('all');
  const [sourceTab, setSourceTab] = useState<'urls' | 'referrers'>('urls');

  const now = Date.now();
  const start = Math.floor(now / 60000) * 60000 - 30 * 60000;
  const metrics = data
    ? [
        { label: t('Views'), value: data.totals.views },
        { label: t('Visitors'), value: data.totals.visitors },
        { label: t('Events'), value: data.totals.events },
        { label: t('Countries'), value: data.totals.countries },
      ]
    : null;
  const events: RealtimeEvent[] = (data?.events ?? []).filter((e: RealtimeEvent) => tab === 'all' || e.__type === tab);

  return (
    <div className="page">
      <SessionDialogHost />
      <div className="realtime-note muted small">
        <span className="pulse" /> {t('Live · last 30 minutes · refreshes every 5 seconds')}
      </div>
      <MetricsBar metrics={metrics} loading={loading} />
      <section className="panel">
        <PageviewsChart pageviews={data?.series.views} sessions={data?.series.visitors} startAt={start} endAt={now} unit="minute" height={260} />
      </section>
      <div className="grid two">
        <section className="panel">
          <h2 className="panel-title">{t('Activity')}</h2>
          <Tabs
            tabs={[
              { id: 'all', label: t('All') },
              { id: 'pageview', label: t('Views') },
              { id: 'session', label: t('Visitors') },
              { id: 'event', label: t('Events') },
            ]}
            value={tab}
            onChange={setTab}
          />
          {!data && <Loading />}
          {data && events.length === 0 && <Empty>{t('No activity in the last 30 minutes.')}</Empty>}
          <div className="realtime-log">
            {events.map((e, i) => (
              <div className="realtime-row" key={`${e.sessionId}-${e.createdAt}-${e.__type}-${i}`}>
                <span className={`activity-dot ${e.__type}`} />
                <span className="muted nowrap small">{new Date(e.createdAt).toLocaleTimeString(locale())}</span>
                <span className="realtime-text">
                  {e.__type === 'session' ? (
                    <>
                      <SessionLink websiteId={websiteId} sessionId={e.sessionId}>
                        {t('Visitor')}
                      </SessionLink>{' '}
                      {t('from')} <Flag code={e.country} />{' '}
                      {t('{country} using {browser} on {os} {device}', {
                        country: countryName(e.country),
                        browser: browserLabel(e.browser),
                        os: osLabel(e.os),
                        // German nouns keep their capital letter.
                        device: getLang() === 'de' ? deviceLabel(e.device) : deviceLabel(e.device).toLowerCase(),
                      })}
                    </>
                  ) : e.__type === 'event' ? (
                    <>
                      {t('Triggered event')} <b>{e.eventName}</b> {t('on {path}', { path: e.urlPath })}
                    </>
                  ) : (
                    <>
                      {t('Viewed page')} <b>{e.urlPath}</b>
                      {e.referrerDomain && <span className="muted"> {t('from {referrer}', { referrer: e.referrerDomain })}</span>}
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>
        </section>
        <section className="panel">
          <Tabs
            tabs={[
              { id: 'urls', label: t('Pages') },
              { id: 'referrers', label: t('Referrers') },
            ]}
            value={sourceTab}
            onChange={setSourceTab}
          />
          {sourceTab === 'urls' ? (
            <Ranked data={data?.urls} type="path" label={t('Page')} />
          ) : (
            <Ranked data={data?.referrers} type="referrer" label={t('Referrer')} />
          )}
        </section>
      </div>
      <div className="grid two-one">
        <section className="panel map-panel">
          <WorldMap data={data?.countries} />
        </section>
        <section className="panel">
          <h2 className="panel-title">{t('Countries')}</h2>
          <Ranked data={data?.countries} type="country" label={t('Country')} />
        </section>
      </div>
    </div>
  );
}
