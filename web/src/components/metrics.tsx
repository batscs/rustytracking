import { ReactNode, useMemo, useState } from 'react';
import { useApi } from '../api';
import { MetricLabel, formatLongNumber, formatNumber, formatShortTime, useSubdivisions } from '../format';
import { useDashboard } from '../hooks';
import { t } from '../i18n';
import { Empty, ErrorMessage, Loading, Modal } from './ui';

export type Metric = {
  label: string;
  value: number;
  prev?: number;
  format?: (n: number) => string;
  reverseColors?: boolean;
};

export function MetricsBar({ metrics, loading }: { metrics: Metric[] | null; loading?: boolean }) {
  return (
    <div className="metrics-bar">
      {(metrics ?? [null, null, null, null, null]).map((m, i) => (
        <div className="metric-card" key={m?.label ?? i}>
          <div className="metric-card-label">{m ? t(m.label) : ' '}</div>
          <div className="metric-card-value">
            {m ? (m.format ?? formatLongNumber)(m.value) : loading ? '…' : '0'}
            {m && m.prev !== undefined && <Change m={m} />}
          </div>
        </div>
      ))}
    </div>
  );
}

function Change({ m }: { m: Metric }) {
  const prev = m.prev ?? 0;
  if (!Number.isFinite(prev) || !Number.isFinite(m.value)) return null;
  const diff = m.value - prev;
  const pct = prev === 0 ? (m.value === 0 ? 0 : 100) : (diff / prev) * 100;
  const positive = diff > 0;
  const good = m.reverseColors ? !positive : positive;
  if (Math.round(pct) === 0) return <span className="metric-change neutral">0%</span>;
  return (
    <span className={`metric-change ${good ? 'up' : 'down'}`}>
      {positive ? '+' : '−'}
      {Math.abs(Math.round(pct))}%
    </span>
  );
}

export function statsToMetrics(data: any): Metric[] | null {
  if (!data) return null;
  const { pageviews, visitors, visits, bounces, totaltime, comparison: c } = data;
  const rate = (b: number, v: number) => (v ? (Math.min(v, b) / v) * 100 : 0);
  const dur = (t: number, v: number) => (v ? t / v : 0);
  return [
    { label: t('Visitors'), value: visitors, prev: c?.visitors },
    { label: t('Visits'), value: visits, prev: c?.visits },
    { label: t('Views'), value: pageviews, prev: c?.pageviews },
    {
      label: t('Bounce rate'),
      value: rate(bounces, visits),
      prev: c ? rate(c.bounces, c.visits) : undefined,
      format: n => `${Math.round(n)}%`,
      reverseColors: true,
    },
    {
      label: t('Visit duration'),
      value: dur(totaltime, visits),
      prev: c ? dur(c.totaltime, c.visits) : undefined,
      format: formatShortTime,
    },
  ];
}

export type Row = { x: string | null; y: number; country?: string | null };

export function rowsWithPercent(rows: Row[] | undefined) {
  const total = (rows ?? []).reduce((s, r) => s + Number(r.y), 0);
  const max = Math.max(1, ...(rows ?? []).map(r => Number(r.y)));
  return {
    total,
    rows: (rows ?? []).map(r => ({ ...r, pct: total ? (Number(r.y) / total) * 100 : 0, fill: (Number(r.y) / max) * 100 })),
  };
}

const FILTERABLE = new Set([
  'path', 'entry', 'exit', 'title', 'query', 'referrer', 'hostname', 'browser', 'os', 'device', 'country', 'region',
  'city', 'language', 'event', 'tag',
]);
const FILTER_NAME: Record<string, string> = { entry: 'path', exit: 'path' };

export function MetricRows({
  type,
  rows,
  metricLabel,
  onSelect,
  header = true,
}: {
  type: string;
  rows: (Row & { pct: number; fill: number })[];
  metricLabel: string;
  onSelect?: (row: Row) => void;
  header?: boolean;
}) {
  return (
    <div className="metric-rows">
      {header && (
        <div className="fill-row header">
          <span />
          <span className="metric-row-value">{t(metricLabel)}</span>
        </div>
      )}
      {rows.map((r, i) => (
        <div
          key={`${r.x}-${i}`}
          className={`fill-row${onSelect ? ' clickable' : ''}`}
          onClick={onSelect ? () => onSelect(r) : undefined}
          title={`${r.x ?? ''} · ${Math.round(r.pct)}%`}
        >
          <span className="fill" style={{ width: `${r.fill}%` }} />
          <span className="metric-row-label">
            <MetricLabel type={type} value={r.x} country={r.country} />
          </span>
          <span className="metric-row-value">{formatLongNumber(Number(r.y))}</span>
        </div>
      ))}
    </div>
  );
}

/** Ranked table for one dimension, with "More" opening an expanded, searchable view. */
export function MetricsTable({
  websiteId,
  type,
  title,
  limit = 10,
  metricLabel,
  header = true,
}: {
  websiteId: string;
  type: string;
  title: string;
  limit?: number;
  metricLabel?: string;
  header?: boolean;
}) {
  const { query, setFilter } = useDashboard(websiteId);
  metricLabel = metricLabel ? t(metricLabel) : t('Visitors');
  useSubdivisions();
  const { data, loading, error } = useApi<Row[]>(`/websites/${websiteId}/metrics`, { ...query, type, limit: 500 });
  const [expanded, setExpanded] = useState(false);
  const { rows } = useMemo(() => rowsWithPercent(data), [data]);
  const onSelect = FILTERABLE.has(type)
    ? (r: Row) => r.x && setFilter(FILTER_NAME[type] ?? type, 'eq', r.x)
    : undefined;

  return (
    <div className="metrics-table">
      {error ? (
        <ErrorMessage error={error} />
      ) : !data && loading ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty />
      ) : (
        <>
          <MetricRows type={type} rows={rows.slice(0, limit)} metricLabel={metricLabel} onSelect={onSelect} header={header} />
          {rows.length > limit && (
            <div className="metrics-more">
              <button className="button small" onClick={() => setExpanded(true)}>
                {t('More')} ›
              </button>
            </div>
          )}
        </>
      )}
      {expanded && (
        <Modal onClose={() => setExpanded(false)} wide>
          <ExpandedMetrics title={title} type={type} rows={rows} metricLabel={metricLabel} onSelect={onSelect && (r => { onSelect(r); setExpanded(false); })} />
        </Modal>
      )}
    </div>
  );
}

function ExpandedMetrics({
  title,
  type,
  rows,
  metricLabel,
  onSelect,
}: {
  title: string;
  type: string;
  rows: (Row & { pct: number; fill: number })[];
  metricLabel: string;
  onSelect?: (r: Row) => void;
}) {
  const [search, setSearch] = useState('');
  const filtered = search ? rows.filter(r => (r.x ?? '').toLowerCase().includes(search.toLowerCase())) : rows;
  return (
    <div className="expanded-metrics">
      <h2>{t(title)}</h2>
      <input className="search-input" placeholder={t('Search')} value={search} onChange={e => setSearch(e.target.value)} autoFocus />
      <div className="expanded-scroll">
        {filtered.length ? <MetricRows type={type} rows={filtered} metricLabel={metricLabel} onSelect={onSelect} /> : <Empty />}
      </div>
      <div className="muted small">
        {filtered.length === 1 ? t('1 row') : t('{n} rows', { n: formatNumber(filtered.length) })}
      </div>
    </div>
  );
}

/** Panel with a heading and tabs that each show a MetricsTable. */
export function TabbedMetrics({
  websiteId,
  heading,
  tabs,
  extra,
}: {
  websiteId: string;
  heading: string;
  tabs: { id: string; label: string; metricLabel?: string }[];
  extra?: ReactNode;
}) {
  const [tab, setTab] = useState(tabs[0].id);
  const current = tabs.find(x => x.id === tab) ?? tabs[0];
  return (
    <section className="panel metrics-panel">
      <div className="section-tabs" role="tablist">
        <h2 className="panel-title">{t(heading)}</h2>
        {tabs.length > 1 &&
          tabs.map(x => (
            <button key={x.id} role="tab" aria-selected={x.id === tab} className={`stab${x.id === tab ? ' active' : ''}`} onClick={() => setTab(x.id)}>
              {t(x.label)}
            </button>
          ))}
        <span className="section-metric">{current.metricLabel ? t(current.metricLabel) : t('Visitors')}</span>
      </div>
      <MetricsTable key={current.id} websiteId={websiteId} type={current.id} title={current.label} metricLabel={current.metricLabel} header={false} />
      {extra}
    </section>
  );
}
