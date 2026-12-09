import { useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../api';
import { EventsChart } from '../components/charts';
import { MetricsBar, MetricsTable } from '../components/metrics';
import { Empty, Loading, Tabs } from '../components/ui';
import { Flag, countryName, formatNumber } from '../format';
import { useDashboard } from '../hooks';
import { locale, t } from '../i18n';
import { SessionDialogHost, SessionLink } from './Sessions';

type EventRow = {
  id: string;
  sessionId: string;
  createdAt: string;
  urlPath: string;
  eventType: number;
  eventName: string | null;
  country: string | null;
  city: string | null;
  hasData: boolean;
};

function ActivityLog({ websiteId }: { websiteId: string }) {
  const { query } = useDashboard(websiteId);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const { data, loading } = useApi<{ data: EventRow[]; count: number; pageSize: number }>(`/websites/${websiteId}/events`, {
    ...query,
    page,
    pageSize: 30,
    search,
  });
  const pages = data ? Math.max(1, Math.ceil(data.count / data.pageSize)) : 1;
  return (
    <>
      <div className="panel-head">
        <span />
        <input
          className="search-input"
          placeholder={t('Search events or pages')}
          value={search}
          onChange={e => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
      </div>
      {!data && loading && <Loading />}
      {data && data.data.length === 0 && <Empty />}
      {data && data.data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('Time')}</th>
                <th>{t('Activity')}</th>
                <th>{t('Location')}</th>
                <th>{t('Session')}</th>
              </tr>
            </thead>
            <tbody>
              {data.data.map(e => (
                <tr key={e.id}>
                  <td className="nowrap muted">{new Date(e.createdAt).toLocaleString(locale())}</td>
                  <td>
                    {e.eventType === 2 ? (
                      <>
                        <span className="badge event">{t('Event')}</span> <b>{e.eventName}</b>{' '}
                        <span className="muted small">{t('on {path}', { path: e.urlPath })}</span>
                      </>
                    ) : (
                      <>
                        <span className="badge">{t('View')}</span> {e.urlPath}
                      </>
                    )}
                  </td>
                  <td>
                    <span className="metric-label">
                      <Flag code={e.country} />
                      {e.city || countryName(e.country)}
                    </span>
                  </td>
                  <td>
                    <SessionLink websiteId={websiteId} sessionId={e.sessionId}>
                      <span className="mono small">{e.sessionId.slice(0, 8)}</span>
                    </SessionLink>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="pager">
          <button className="button small" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>
            ‹ {t('Prev')}
          </button>
          <span className="muted small">{t('Page {page} of {pages}', { page, pages })}</span>
          <button className="button small" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>
            {t('Next')} ›
          </button>
        </div>
      )}
    </>
  );
}

function PropertiesView({ websiteId }: { websiteId: string }) {
  const { query } = useDashboard(websiteId);
  const { data } = useApi<{ eventName: string; propertyName: string; total: number }[]>(
    `/websites/${websiteId}/event-data/properties`,
    query,
  );
  const [selected, setSelected] = useState<{ event: string; prop: string } | null>(null);
  const { data: values } = useApi<{ value: string; total: number }[]>(
    selected ? `/websites/${websiteId}/event-data/values` : null,
    selected ? { ...query, event: selected.event, propertyName: selected.prop } : undefined,
  );
  if (!data) return <Loading />;
  if (!data.length) return <Empty>{t('No event properties. Send data with {code}.', { code: "umami.track('name', { key: 'value' })" })}</Empty>;
  const total = (values ?? []).reduce((s, v) => s + v.total, 0);
  return (
    <div className="grid two">
      <div className="metric-rows">
        <div className="metric-row header">
          <span>{t('Event / property')}</span>
          <span className="metric-row-value">{t('Count')}</span>
          <span />
        </div>
        {data.map(p => (
          <div
            key={`${p.eventName}.${p.propertyName}`}
            className={`metric-row clickable${selected?.event === p.eventName && selected?.prop === p.propertyName ? ' selected' : ''}`}
            onClick={() => setSelected({ event: p.eventName, prop: p.propertyName })}
          >
            <span className="metric-row-label">
              <b>{p.eventName}</b>&nbsp;<span className="muted">·</span>&nbsp;{p.propertyName}
            </span>
            <span className="metric-row-value">{formatNumber(p.total)}</span>
            <span />
          </div>
        ))}
      </div>
      <div>
        {!selected && <Empty>{t('Select a property to see its values.')}</Empty>}
        {selected && !values && <Loading />}
        {selected && values && (
          <div className="metric-rows">
            <div className="metric-row header">
              <span>{selected.prop}</span>
              <span className="metric-row-value">{t('Count')}</span>
              <span />
            </div>
            {values.map(v => {
              const pct = total ? (v.total / total) * 100 : 0;
              return (
                <div key={v.value} className="metric-row">
                  <span className="metric-row-label">{v.value || t('(empty)')}</span>
                  <span className="metric-row-value">{formatNumber(v.total)}</span>
                  <span className="metric-row-pct">
                    <span className="bar" style={{ width: `${pct}%` }} />
                    <span className="pct-text">{Math.round(pct)}%</span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function Events() {
  const { websiteId = '' } = useParams();
  const { range, query } = useDashboard(websiteId);
  const { data: stats } = useApi(`/websites/${websiteId}/events/stats`, query);
  const { data: series } = useApi(`/websites/${websiteId}/events/series`, query);
  const [tab, setTab] = useState<'activity' | 'properties'>('activity');

  const metrics = useMemo(
    () =>
      stats?.data
        ? [
            { label: t('Events'), value: stats.data.events },
            { label: t('Unique events'), value: stats.data.uniqueEvents },
            { label: t('Visitors'), value: stats.data.visitors },
            { label: t('Visits'), value: stats.data.visits },
          ]
        : null,
    [stats],
  );

  return (
    <div className="page">
      <SessionDialogHost />
      <MetricsBar metrics={metrics} />
      <div className="grid two-one">
        <section className="panel">
          <EventsChart data={series} startAt={range.startAt} endAt={range.endAt} unit={range.unit} />
        </section>
        <section className="panel">
          <h2 className="panel-title">{t('Events')}</h2>
          <MetricsTable websiteId={websiteId} type="event" title={t('Events')} metricLabel={t('Count')} />
        </section>
      </div>
      <section className="panel">
        <Tabs
          tabs={[
            { id: 'activity', label: t('Activity') },
            { id: 'properties', label: t('Properties') },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === 'activity' ? <ActivityLog websiteId={websiteId} /> : <PropertiesView websiteId={websiteId} />}
      </section>
    </div>
  );
}
