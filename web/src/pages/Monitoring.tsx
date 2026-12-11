import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { canEdit, post, useApi } from '../api';
import { IconLock } from '../components/Icons';
import { MetricsBar } from '../components/metrics';
import { Empty, Loading, Tabs } from '../components/ui';
import { useDashboard } from '../hooks';
import { locale, t } from '../i18n';

/** A number with a fixed count of decimals, in the reader's notation (1.5 / 1,5). */
const dec = (n: number, digits: number) => n.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });

const fmtMs = (ms: number | null | undefined) =>
  ms == null ? '–' : ms >= 1000 ? `${dec(ms / 1000, ms >= 10_000 ? 0 : 1)} s` : `${dec(ms, 0)} ms`;

/** Colored label of an incident category (default names are translated). */
export function CategoryBadge({ name, color, planned }: { name: string; color: string; planned?: boolean }) {
  return (
    <span className="category-badge" style={{ ['--cat' as string]: color }} title={planned ? t('Expected: not counted as unplanned downtime') : undefined}>
      <i />
      {t(name)}
    </span>
  );
}

export function fmtDuration(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 172_800) return `${dec(s / 3600, 1)} h`;
  return t('{n} days', { n: dec(s / 86_400, 1) });
}

function SetupHint({ websiteId, message }: { websiteId: string; message: string }) {
  return (
    <Empty>
      <p>{message}</p>
      {canEdit() && (
        <Link className="button" to={`/websites/${websiteId}/settings?tab=monitoring`}>
          {t('Set up monitoring')}
        </Link>
      )}
    </Empty>
  );
}

// ---------------------------------------------------------------------------
// Uptime
// ---------------------------------------------------------------------------

type UptimeData = {
  enabled: boolean;
  url: string | null;
  interval: number | null;
  ssl?: { valid: boolean; checkedAt: string | null } | null;
  down: boolean;
  checks: number;
  failures: number;
  availability: number | null;
  avgMs: number | null;
  last: { t: string; status: number; ms: number } | null;
  series: { t: string; checks: number; failures: number; avg: number | null; max: number | null }[];
  incidents: {
    start: string;
    end: string | null;
    durationMs: number;
    reason: string | null;
    note: string | null;
    manual: boolean;
    category: { name: string; color: string; planned: boolean } | null;
  }[];
};

function StatusBar({ series }: { series: UptimeData['series'] }) {
  return (
    <div className="status-bar">
      {series.map(b => {
        const state = b.checks === 0 ? 'none' : b.failures === 0 ? 'up' : b.failures >= b.checks ? 'down' : 'partial';
        const label =
          b.checks === 0
            ? t('No checks')
            : [
                t('{pct} % up', { pct: dec(((b.checks - b.failures) / b.checks) * 100, b.failures ? 1 : 0) }),
                t(b.checks === 1 ? '{n} check' : '{n} checks', { n: b.checks }),
                ...(b.failures ? [t('{n} failed', { n: b.failures })] : []),
              ].join(' · ');
        return <span key={b.t} className={`status-seg ${state}`} title={`${new Date(b.t).toLocaleString(locale())}\n${label}`} />;
      })}
    </div>
  );
}

function ResponseChart({ series }: { series: UptimeData['series'] }) {
  const max = Math.max(1, ...series.map(b => b.avg ?? 0));
  const nice = useMemo(() => {
    const steps = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 30000];
    return steps.find(s => s * 4 >= max) ?? Math.ceil(max / 4);
  }, [max]);
  const top = nice * 4;
  return (
    <div className="resp-chart">
      <div className="resp-axis">
        {[4, 3, 2, 1, 0].map(i => (
          <span key={i}>{fmtMs(nice * i)}</span>
        ))}
      </div>
      <div className="resp-plot">
        {[0, 1, 2, 3, 4].map(i => (
          <span key={i} className="resp-grid" style={{ bottom: `${i * 25}%` }} />
        ))}
        <div className="resp-bars">
          {series.map(b => (
            <span
              key={b.t}
              className={`resp-bar${b.failures ? ' failed' : ''}`}
              style={{ height: b.avg == null ? 0 : `${Math.max(1.5, (b.avg / top) * 100)}%` }}
              title={`${new Date(b.t).toLocaleString(locale())}\n${t('Ø {avg} · max {max}', { avg: fmtMs(b.avg), max: fmtMs(b.max) })}`}
            />
          ))}
        </div>
      </div>
      <div className="resp-labels">
        <span>{series[0] && new Date(series[0].t).toLocaleDateString(locale())}</span>
        <span>{series.length > 0 && new Date(series[series.length - 1].t).toLocaleString(locale())}</span>
      </div>
    </div>
  );
}

export function Uptime() {
  const { websiteId = '' } = useParams();
  const { query } = useDashboard(websiteId);
  const { data } = useApi<UptimeData>(`/websites/${websiteId}/uptime`, { startAt: query.startAt, endAt: query.endAt }, 60_000);

  const metrics = useMemo(
    () =>
      data
        ? [
            { label: t('Availability'), value: data.availability ?? 0, format: (n: number) => (data.availability == null ? '–' : `${dec(n, n >= 99.995 ? 0 : 2)} %`) },
            { label: t('Ø response time'), value: data.avgMs ?? 0, format: () => fmtMs(data.avgMs) },
            { label: t('Last response'), value: data.last?.ms ?? 0, format: () => fmtMs(data.last?.ms) },
            { label: t('Checks'), value: data.checks },
            { label: t('Incidents'), value: data.incidents.length },
          ]
        : null,
    [data],
  );

  if (!data) return <Loading />;
  if (!data.enabled && data.checks === 0) return <div className="page"><section className="panel"><SetupHint websiteId={websiteId} message={t('Uptime monitoring is not set up for this website.')} /></section></div>;

  return (
    <div className="page">
      <div className="monitor-status">
        <span className={`status-pill ${!data.enabled ? 'paused' : data.down ? 'down' : 'up'}`}>
          <span className="dot" /> {!data.enabled ? t('Paused') : data.down ? t('Down') : t('Up')}
        </span>
        {data.ssl && (
          <span
            className={`ssl-badge ${data.ssl.valid ? 'valid' : 'invalid'}`}
            title={
              data.ssl.checkedAt
                ? t('Checked {time}', { time: new Date(data.ssl.checkedAt).toLocaleString(locale()) })
                : undefined
            }
          >
            <IconLock />
            {data.ssl.valid ? t('SSL valid') : t('SSL invalid')}
          </span>
        )}
        {data.url && (
          <span className="muted">
            {data.url} · {t('checked every {interval}', { interval: fmtDuration((data.interval ?? 60) * 1000) })}
            {data.last && <> · {t('last check {time}', { time: new Date(data.last.t).toLocaleString(locale()) })}</>}
          </span>
        )}
      </div>
      <MetricsBar metrics={metrics} />
      <section className="panel">
        <h2 className="panel-title">{t('Availability over time')}</h2>
        <StatusBar series={data.series} />
        <div className="status-legend muted small">
          <span>
            <i className="status-seg up" /> {t('up')}
          </span>
          <span>
            <i className="status-seg partial" /> {t('partly down')}
          </span>
          <span>
            <i className="status-seg down" /> {t('down')}
          </span>
          <span>
            <i className="status-seg none" /> {t('no data')}
          </span>
        </div>
      </section>
      <section className="panel">
        <h2 className="panel-title">{t('Response time')}</h2>
        <ResponseChart series={data.series} />
      </section>
      <section className="panel">
        <h2 className="panel-title">{t('Incidents')}</h2>
        {data.incidents.length === 0 ? (
          <Empty>{t('No downtime in this period.')}</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('Started')}</th>
                  <th>{t('Duration')}</th>
                  <th>{t('Reason')}</th>
                  <th>{t('Category')}</th>
                </tr>
              </thead>
              <tbody>
                {data.incidents.map(i => (
                  <tr key={i.start}>
                    <td className="nowrap">{new Date(i.start).toLocaleString(locale())}</td>
                    <td className="nowrap">{i.end ? fmtDuration(i.durationMs) : <span className="status-pill down small"><span className="dot" /> {t('ongoing')}</span>}</td>
                    <td className="muted">
                      {i.manual ? t('Entered by hand') : i.reason && t(i.reason)}
                      {i.note && <div className="incident-note">{i.note}</div>}
                    </td>
                    <td>{i.category ? <CategoryBadge {...i.category} /> : <span className="muted">–</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Performance (PageSpeed Insights)
// ---------------------------------------------------------------------------

type SpeedRow = {
  t: string;
  performance: number | null;
  accessibility: number | null;
  bestPractices: number | null;
  seo: number | null;
  fcp: number | null;
  si: number | null;
  lcp: number | null;
  tbt: number | null;
  cls: number | null;
};
type SpeedData = { enabled: boolean; error: string | null; strategy: string; strategies: string[]; latest: SpeedRow | null; history: SpeedRow[] };

const CATEGORIES: { key: keyof SpeedRow; label: string; hint: string }[] = [
  { key: 'performance', label: 'Performance', hint: 'How fast the page becomes usable' },
  { key: 'accessibility', label: 'Accessibility', hint: 'Usable with assistive technology' },
  { key: 'bestPractices', label: 'Best practices', hint: 'Modern, secure implementation' },
  { key: 'seo', label: 'SEO', hint: 'Findable by search engines' },
];

// Lighthouse 10+ scoring curves (p10 / median) and weights.
const METRICS: { key: keyof SpeedRow; label: string; name: string; weight: number; mobile: [number, number]; desktop: [number, number]; cls?: boolean }[] = [
  { key: 'fcp', label: 'First Contentful Paint', name: 'First content visible', weight: 10, mobile: [1800, 3000], desktop: [934, 1600] },
  { key: 'si', label: 'Speed Index', name: 'Visual load', weight: 10, mobile: [3387, 5800], desktop: [1311, 2300] },
  { key: 'lcp', label: 'Largest Contentful Paint', name: 'Main content visible', weight: 25, mobile: [2500, 4000], desktop: [1200, 2400] },
  { key: 'tbt', label: 'Total Blocking Time', name: 'Blocking time', weight: 30, mobile: [200, 600], desktop: [150, 350] },
  { key: 'cls', label: 'Cumulative Layout Shift', name: 'Layout stability', weight: 25, mobile: [0.1, 0.25], desktop: [0.1, 0.25], cls: true },
];

function erf(x: number) {
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

function metricScore(value: number, [p10, median]: [number, number]) {
  if (value <= 0) return 1;
  const standardized = (Math.log(value / median) * 0.9062160514) / -Math.log(p10 / median);
  return Math.max(0, Math.min(1, (1 - erf(standardized)) / 2));
}

const tone = (score: number | null) => (score == null ? 'none' : score >= 90 ? 'good' : score >= 50 ? 'ok' : 'poor');

function ScoreRing({ score }: { score: number | null }) {
  const r = 30;
  const c = 2 * Math.PI * r;
  return (
    <svg className={`score-ring ${tone(score)}`} viewBox="0 0 72 72" width="88" height="88" aria-hidden>
      <circle cx="36" cy="36" r={r} className="track" />
      <circle cx="36" cy="36" r={r} className="value" strokeDasharray={`${((score ?? 0) / 100) * c} ${c}`} transform="rotate(-90 36 36)" />
      <text x="36" y="37" textAnchor="middle" dominantBaseline="middle">
        {score == null ? '–' : Math.round(score)}
      </text>
    </svg>
  );
}

function Sparkline({ values }: { values: (number | null)[] }) {
  const pts = values.map((v, i) => [i, v] as const).filter((p): p is readonly [number, number] => p[1] != null);
  if (pts.length < 2) return <div className="spark empty" />;
  const n = values.length - 1 || 1;
  const d = pts.map(([i, v], k) => `${k ? 'L' : 'M'}${((i / n) * 100).toFixed(2)},${(100 - v).toFixed(2)}`).join(' ');
  return (
    <svg className="spark" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
      <path d="M0,50 H100" className="mid" />
      <path d={d} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function Performance() {
  const { websiteId = '' } = useParams();
  const { query } = useDashboard(websiteId);
  const [strategy, setStrategy] = useState<'mobile' | 'desktop' | undefined>(undefined);
  useEffect(() => {
    setStrategy(undefined);
  }, [websiteId]);
  const { data, reload } = useApi<SpeedData>(`/websites/${websiteId}/pagespeed`, { startAt: query.startAt, endAt: query.endAt, strategy });
  const [queued, setQueued] = useState(false);

  if (!data) return <Loading />;
  if (!data.enabled && !data.latest && !data.error) return <div className="page"><section className="panel"><SetupHint websiteId={websiteId} message={t('PageSpeed tracking is not set up for this website.')} /></section></div>;

  const runNow = async () => {
    await post(`/websites/${websiteId}/pagespeed/run`);
    setQueued(true);
    setTimeout(() => {
      reload();
      setQueued(false);
    }, 45_000);
  };
  const latest = data.latest;
  const activeStrategy: 'mobile' | 'desktop' = data.strategy === 'desktop' ? 'desktop' : 'mobile';
  const curves = activeStrategy;

  return (
    <div className="page">
      <div className="monitor-status">
        {data.strategies.length > 1 ? (
          <Tabs
            tabs={[
              { id: 'mobile', label: t('Mobile') },
              { id: 'desktop', label: t('Desktop') },
            ]}
            value={activeStrategy}
            onChange={setStrategy}
          />
        ) : (
          <span className="muted">{activeStrategy === 'desktop' ? t('Desktop') : t('Mobile')}</span>
        )}
        <span className="muted small">{latest ? t('Last measured {time}', { time: new Date(latest.t).toLocaleString(locale()) }) : t('No measurement in this period yet')}</span>
        {canEdit() && (
          <button className="button small" onClick={runNow} disabled={queued}>
            {queued ? t('Measuring…') : t('Measure now')}
          </button>
        )}
      </div>
      {data.error && canEdit() && <div className="error-message">{t('Last PageSpeed run failed: {error}', { error: t(data.error) })}</div>}

      <div className="score-grid">
        {CATEGORIES.map(c => (
          <div key={c.key} className="score-card">
            <ScoreRing score={(latest?.[c.key] as number | null) ?? null} />
            <b>{t(c.label)}</b>
            <span className="muted small">{t(c.hint)}</span>
            <Sparkline values={data.history.map(h => h[c.key] as number | null)} />
          </div>
        ))}
      </div>

      <section className="panel">
        <h2 className="panel-title">{t('Load time in detail')}</h2>
        {!latest ? (
          <Empty />
        ) : (
          <div className="speed-metrics">
            {METRICS.map(m => {
              const v = latest[m.key] as number | null;
              const score = v == null ? null : Math.round(metricScore(v, m[curves]) * 100);
              return (
                <div key={m.key} className="speed-metric">
                  <div className="speed-metric-head">
                    <span>
                      <b>{t(m.name)}</b> <span className="muted small">{m.label}</span>
                    </span>
                    <b>{v == null ? '–' : m.cls ? dec(v, 2) : fmtMs(v)}</b>
                  </div>
                  <div className="speed-bar">
                    <span className={tone(score)} style={{ width: `${score ?? 0}%` }} />
                  </div>
                  <div className="speed-metric-foot muted small">
                    <span>{score == null ? '–' : t('{score} of 100 points', { score })}</span>
                    <span>{t('Weight {n} %', { n: m.weight })}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
