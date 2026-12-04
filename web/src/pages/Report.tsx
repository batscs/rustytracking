import { ReactNode, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi, useBranding } from '../api';
import { Brand } from '../components/Brand';
import { ComparisonChart } from '../components/charts';
import { Empty, ErrorMessage, Loading } from '../components/ui';
import { TIMEZONE } from '../dates';
import { MetricLabel, channelLabel, formatNumber, formatShortTime } from '../format';
import { locale, t } from '../i18n';
import { fmtDuration } from './Monitoring';
import type { Website } from './Websites';

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

/** A day as YYYY-MM-DD in the browser's timezone. */
type Day = string;
type Periods = { from: Day; to: Day; cfrom: Day; cto: Day };

const PRESETS: { value: string; label: string }[] = [
  { value: 'lastMonth', label: 'Last month vs. the month before' },
  { value: 'lastMonthYoy', label: 'Last month vs. the same month last year' },
  { value: 'monthToDate', label: 'This month so far vs. the same days last month' },
  { value: 'last30', label: 'Last 30 days vs. the 30 days before' },
  { value: 'lastQuarter', label: 'Last quarter vs. the quarter before' },
  { value: 'lastYear', label: 'Last year vs. the year before' },
  { value: 'custom', label: 'Custom' },
];

const pad = (n: number) => String(n).padStart(2, '0');
const day = (d: Date): Day => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const date = (y: number, m: number, d: number) => new Date(y, m, d);
/** Last day of month `m` (0-based; may be out of range, Date normalizes it). */
const monthEnd = (y: number, m: number) => new Date(y, m + 1, 0);

function presetPeriods(preset: string, now = new Date()): Periods | null {
  const y = now.getFullYear();
  const m = now.getMonth();
  const span = (a: Date, b: Date, c: Date, d: Date): Periods => ({ from: day(a), to: day(b), cfrom: day(c), cto: day(d) });
  switch (preset) {
    case 'lastMonth':
      return span(date(y, m - 1, 1), monthEnd(y, m - 1), date(y, m - 2, 1), monthEnd(y, m - 2));
    case 'lastMonthYoy':
      return span(date(y, m - 1, 1), monthEnd(y, m - 1), date(y - 1, m - 1, 1), monthEnd(y - 1, m - 1));
    case 'monthToDate': {
      const prevEnd = Math.min(now.getDate(), monthEnd(y, m - 1).getDate());
      return span(date(y, m, 1), now, date(y, m - 1, 1), date(y, m - 1, prevEnd));
    }
    case 'last30':
      return span(date(y, m, now.getDate() - 29), now, date(y, m, now.getDate() - 59), date(y, m, now.getDate() - 30));
    case 'lastQuarter': {
      const q = Math.floor(m / 3) * 3;
      return span(date(y, q - 3, 1), monthEnd(y, q - 1), date(y, q - 6, 1), monthEnd(y, q - 4));
    }
    case 'lastYear':
      return span(date(y - 1, 0, 1), date(y - 1, 11, 31), date(y - 2, 0, 1), date(y - 2, 11, 31));
    default:
      return null;
  }
}

const startMs = (d: Day) => {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(y, m - 1, dd).getTime();
};
const endMs = (d: Day) => {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(y, m - 1, dd, 23, 59, 59, 999).getTime();
};
const validDay = (d: string | null): d is Day => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);

function fmtDay(d: Day) {
  return new Date(`${d}T12:00:00`).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
}
function fmtPeriod(a: Day, b: Day) {
  return `${fmtDay(a)} – ${fmtDay(b)}`;
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

type Stats = { pageviews: number; visitors: number; visits: number; bounces: number; totaltime: number };
type ListRow = { x: string; y: number; prev: number };
type SearchAgg = { clicks: number; impressions: number; ctr: number; position: number };
type UptimeAgg = { monitored: boolean; availability: number | null; incidents: number; downtimeMs: number; maintenance: number };

type ReportData = {
  website: { id: string; name: string; domain: string | null };
  stats: Stats;
  compareStats: Stats;
  daily: { date: string; visitors: number; views: number }[];
  compareDaily: { date: string; visitors: number; views: number }[];
  lists: Record<'path' | 'entry' | 'channel' | 'referrer' | 'country' | 'device' | 'event', ListRow[]>;
  conversions: {
    visitors: number;
    converted: number;
    prevVisitors: number;
    prevConverted: number;
    goals: { name: string; type: string; value: string; converted: number; prev: number }[];
    channels: { x: string | null; visitors: number; converted: number }[];
  } | null;
  search: {
    hasData: boolean;
    current: SearchAgg;
    previous: SearchAgg;
    queries: { query: string; clicks: number; impressions: number; position: number; prevClicks: number | null; prevPosition: number | null }[];
    completedActions: number;
    dataUntil: string | null;
    effectiveEnd: string | null;
    compareEffectiveEnd: string | null;
  } | null;
  uptime: { current: UptimeAgg; previous: UptimeAgg } | null;
};

const bounceRate = (s: Stats) => (s.visits ? (Math.min(s.visits, s.bounces) / s.visits) * 100 : null);
const visitTime = (s: Stats) => (s.visits ? s.totaltime / s.visits : null);
const pct = (n: number) => `${n.toLocaleString(locale(), { maximumFractionDigits: 1 })}%`;

/** Relative change in percent, or null when there is nothing to compare with. */
function change(cur: number, prev: number): number | null {
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return null;
  return ((cur - prev) / prev) * 100;
}

type DiffMode = 'percent' | 'points' | 'plain';

function Delta({
  cur,
  prev,
  reverse,
  mode = 'percent',
}: {
  cur: number | null;
  prev: number | null;
  reverse?: boolean;
  mode?: DiffMode;
}) {
  if (cur === null || prev === null) return <span className="metric-change neutral">–</span>;
  const diff = cur - prev;
  if (mode === 'percent' && prev === 0) {
    return cur > 0 ? <span className="metric-change up">{t('new')}</span> : <span className="metric-change neutral">–</span>;
  }
  const value = mode === 'percent' ? (change(cur, prev) ?? 0) : diff;
  const decimals = mode === 'percent' ? 1 : 10;
  const rounded = Math.round(value * decimals) / decimals;
  const unit = mode === 'points' ? ` ${t('pp')}` : mode === 'percent' ? '%' : '';
  if (rounded === 0) return <span className="metric-change neutral">±0{unit}</span>;
  const good = reverse ? diff < 0 : diff > 0;
  const text = `${diff > 0 ? '+' : '−'}${Math.abs(rounded).toLocaleString(locale())}${unit}`;
  return <span className={`metric-change ${good ? 'up' : 'down'}`}>{text}</span>;
}

// ---------------------------------------------------------------------------
// Highlights: a few plain sentences a client can read without the tables
// ---------------------------------------------------------------------------

function highlights(d: ReportData): string[] {
  const out: string[] = [];
  const v = d.stats.visitors;
  const pv = d.compareStats.visitors;
  const c = change(v, pv);
  if (c === null) out.push(t('{n} visitors.', { n: formatNumber(v) }));
  else if (Math.round(c) === 0) out.push(t('{n} visitors, about as many as in the comparison period.', { n: formatNumber(v) }));
  else
    out.push(
      t(c > 0 ? '{n} visitors, {p} more than in the comparison period ({prev}).' : '{n} visitors, {p} fewer than in the comparison period ({prev}).', {
        n: formatNumber(v),
        p: pct(Math.abs(Math.round(c))),
        prev: formatNumber(pv),
      }),
    );

  const channels = d.lists.channel;
  const total = channels.reduce((s, r) => s + r.y, 0);
  if (channels[0] && total > 0) {
    out.push(t('Most visitors came via {channel} ({p}).', { channel: channelLabel(channels[0].x), p: pct(Math.round((channels[0].y / total) * 100)) }));
  }
  const grower = [...channels].filter(r => r.y - r.prev > 0).sort((a, b) => b.y - b.prev - (a.y - a.prev))[0];
  if (grower && grower.prev > 0 && grower.x !== channels[0]?.x) {
    out.push(t('{channel} grew the most: {n} visitors instead of {prev}.', { channel: channelLabel(grower.x), n: formatNumber(grower.y), prev: formatNumber(grower.prev) }));
  }

  const page = [...d.lists.path].filter(r => r.y - r.prev > 0).sort((a, b) => b.y - b.prev - (a.y - a.prev))[0];
  if (page && page.y - page.prev >= 5) {
    out.push(t('Page with the biggest gain: {page} (+{n} visitors).', { page: page.x, n: formatNumber(page.y - page.prev) }));
  }

  if (d.conversions && (d.conversions.converted > 0 || d.conversions.prevConverted > 0)) {
    const k = d.conversions;
    const rate = k.visitors ? (k.converted / k.visitors) * 100 : 0;
    out.push(
      t('{n} visitors reached a goal ({rate} of all visitors); in the comparison period it was {prev}.', {
        n: formatNumber(k.converted),
        rate: pct(Math.round(rate * 10) / 10),
        prev: formatNumber(k.prevConverted),
      }),
    );
  }
  if (d.search && d.search.hasData && (d.search.current.impressions > 0 || d.search.previous.impressions > 0)) {
    const s = d.search;
    if (s.current.impressions > 0) {
      out.push(
        t('{n} clicks from Google search (before: {prev}), average position {pos}.', {
          n: formatNumber(s.current.clicks),
          prev: formatNumber(s.previous.clicks),
          pos: s.current.position.toLocaleString(locale(), { maximumFractionDigits: 1 }),
        }),
      );
    }
    if (s.completedActions > 0) {
      out.push(t('{n} SEO improvement(s) implemented in this period.', { n: formatNumber(s.completedActions) }));
    }
  }
  if (d.uptime?.current.availability != null) {
    const u = d.uptime.current;
    out.push(
      u.incidents === 0
        ? t('The website was available {p} of the time, without outages.', { p: pct(Math.floor(u.availability! * 100) / 100) })
        : t('The website was available {p} of the time; {n} outage(s), {d} in total.', {
            p: pct(Math.floor(u.availability! * 100) / 100),
            n: u.incidents,
            d: fmtDuration(u.downtimeMs),
          }),
    );
    if (u.maintenance > 0) {
      out.push(t('{n} planned maintenance / update window(s) completed.', { n: formatNumber(u.maintenance) }));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

function Kpi({
  label,
  cur,
  prev,
  format,
  reverse,
  mode = 'percent',
}: {
  label: string;
  cur: number | null;
  prev: number | null;
  format: (n: number) => string;
  reverse?: boolean;
  mode?: DiffMode;
}) {
  return (
    <div className="report-kpi">
      <div className="report-kpi-label">{label}</div>
      <div className="report-kpi-value">{cur === null ? '–' : format(cur)}</div>
      <div className="report-kpi-prev">
        {cur !== null && prev !== null ? (
          <>
            <Delta cur={cur} prev={prev} reverse={reverse} mode={mode} />{' '}
            <span className="muted">{t('before: {v}', { v: format(prev) })}</span>
          </>
        ) : (
          <span className="muted">–</span>
        )}
      </div>
    </div>
  );
}

function Section({ title, children, note }: { title: string; children: ReactNode; note?: ReactNode }) {
  return (
    <section className="report-section">
      <h2 className="panel-title">{title}</h2>
      {note && <p className="hint report-note">{note}</p>}
      {children}
    </section>
  );
}

function CompareTable({ type, rows, label, metric }: { type: string; rows: ListRow[]; label: string; metric: string }) {
  if (!rows.length) return <Empty>{t('No data')}</Empty>;
  return (
    <table className="table report-table">
      <thead>
        <tr>
          <th>{label}</th>
          <th className="num">{metric}</th>
          <th className="num">{t('Before')}</th>
          <th className="num">{t('Change')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(r => (
          <tr key={r.x}>
            <td className="report-label">
              <MetricLabel type={type} value={r.x} />
            </td>
            <td className="num">{formatNumber(r.y)}</td>
            <td className="num muted">{formatNumber(r.prev)}</td>
            <td className="num">
              <Delta cur={r.y} prev={r.prev} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

/** Admin-only report of one website comparing two periods; printable as PDF. */
export function Report() {
  const [params, setParams] = useSearchParams();
  const { data: sites } = useApi<{ data: Website[] }>('/websites', { pageSize: 500 });
  const websites = useMemo(() => [...(sites?.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [sites]);
  const websiteId = params.get('website') || websites[0]?.id || '';
  const preset = params.get('period') || 'lastMonth';
  const periods: Periods =
    presetPeriods(preset) ??
    (validDay(params.get('from')) && validDay(params.get('to')) && validDay(params.get('cfrom')) && validDay(params.get('cto'))
      ? { from: params.get('from')!, to: params.get('to')!, cfrom: params.get('cfrom')!, cto: params.get('cto')! }
      : presetPeriods('lastMonth')!);
  const valid = periods.from <= periods.to && periods.cfrom <= periods.cto;

  const update = (next: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) p.set(k, v);
    if (p.get('period') !== 'custom') ['from', 'to', 'cfrom', 'cto'].forEach(k => p.delete(k));
    setParams(p, { replace: true });
  };
  const setDay = (key: keyof Periods, value: string) => update({ ...periods, [key]: value, period: 'custom' });

  const { data, loading, error } = useApi<ReportData>(
    websiteId && valid ? `/websites/${websiteId}/report` : null,
    {
      startAt: startMs(periods.from),
      endAt: endMs(periods.to),
      compareStartAt: startMs(periods.cfrom),
      compareEndAt: endMs(periods.cto),
      timezone: TIMEZONE,
    },
  );
  const brand = useBranding();
  const shown = data && data.website.id === websiteId ? data : undefined;

  const fileName = shown ? `${t('Report')} ${shown.website.name} ${periods.from} – ${periods.to}` : t('Report');
  const printState = useRef<{ active: boolean; theme: string | null; title: string }>({
    active: false,
    theme: null,
    title: '',
  });

  useEffect(() => {
    const enterPrint = () => {
      if (printState.current.active) return;
      const root = document.documentElement;
      printState.current = {
        active: true,
        theme: root.getAttribute('data-theme'),
        title: document.title,
      };
      document.title = fileName;
      root.setAttribute('data-theme', 'light');
      window.dispatchEvent(new Event('rt-theme'));
    };
    const exitPrint = () => {
      if (!printState.current.active) return;
      const { theme, title } = printState.current;
      printState.current.active = false;
      document.title = title;
      const root = document.documentElement;
      if (theme === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', theme);
      window.dispatchEvent(new Event('rt-theme'));
    };
    window.addEventListener('beforeprint', enterPrint);
    window.addEventListener('afterprint', exitPrint);
    return () => {
      window.removeEventListener('beforeprint', enterPrint);
      window.removeEventListener('afterprint', exitPrint);
      exitPrint();
    };
  }, [fileName]);

  const printPdf = () => {
    // Switch to light theme a frame ahead so the Chart.js canvas repaints before snapshot,
    // and keep it until `afterprint` fires when the print preview closes.
    const root = document.documentElement;
    if (!printState.current.active) {
      printState.current = {
        active: true,
        theme: root.getAttribute('data-theme'),
        title: document.title,
      };
      document.title = fileName;
      root.setAttribute('data-theme', 'light');
      window.dispatchEvent(new Event('rt-theme'));
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.print();
      });
    });
  };

  const curDays = shown?.daily.length ?? 0;
  const prevDays = shown?.compareDaily.length ?? 0;

  return (
    <div className="page report-page">
      <div className="page-header no-print">
        <h1>{t('Reports')}</h1>
      </div>

      <div className="report-controls no-print">
        <label>
          {t('Website')}
          <select value={websiteId} onChange={e => update({ website: e.target.value })}>
            {websites.map(w => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Periods')}
          <select value={preset} onChange={e => update({ period: e.target.value, ...(e.target.value === 'custom' ? periods : {}) })}>
            {PRESETS.map(p => (
              <option key={p.value} value={p.value}>
                {t(p.label)}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="report-range">
          <legend>{t('Period')}</legend>
          <input type="date" value={periods.from} onChange={e => setDay('from', e.target.value)} />
          <span>–</span>
          <input type="date" value={periods.to} onChange={e => setDay('to', e.target.value)} />
        </fieldset>
        <fieldset className="report-range">
          <legend>{t('Compared with')}</legend>
          <input type="date" value={periods.cfrom} onChange={e => setDay('cfrom', e.target.value)} />
          <span>–</span>
          <input type="date" value={periods.cto} onChange={e => setDay('cto', e.target.value)} />
        </fieldset>
        <button className="button primary" onClick={printPdf} disabled={!shown}>
          {t('Download PDF')}
        </button>
      </div>
      {!valid && <div className="error-message no-print">{t('A period must not end before it starts.')}</div>}
      <ErrorMessage error={error} />
      {!websites.length && sites && <Empty>{t('No websites yet.')}</Empty>}
      {loading && !shown && <Loading />}

      {shown && (
        <article className={`report-doc${loading ? ' loading' : ''}`}>
          <header className="report-head">
            <div className="report-brand">
              <Brand size={30} />
            </div>
            <div>
              <h1 className="report-title">{t('Report for {name}', { name: shown.website.name })}</h1>
              <div className="report-sub">
                {shown.website.domain && <span>{shown.website.domain} · </span>}
                <b>{fmtPeriod(periods.from, periods.to)}</b> {t('compared with')} {fmtPeriod(periods.cfrom, periods.cto)}
              </div>
              {curDays > 0 && prevDays > 0 && curDays !== prevDays && (
                <div className="report-sub-days muted">
                  {t('{days} days (Ø {avg}/day) vs. {prevDays} days (Ø {prevAvg}/day)', {
                    days: curDays,
                    avg: formatNumber(Math.round(shown.stats.visitors / curDays)),
                    prevDays,
                    prevAvg: formatNumber(Math.round(shown.compareStats.visitors / prevDays)),
                  })}
                </div>
              )}
            </div>
          </header>

          <Section title={t('At a glance')}>
            <ul className="report-highlights">
              {highlights(shown).map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ul>
          </Section>

          <Section title={t('Visitors')}>
            <div className="report-kpis">
              <Kpi label={t('Visitors')} cur={shown.stats.visitors} prev={shown.compareStats.visitors} format={formatNumber} />
              <Kpi label={t('Visits')} cur={shown.stats.visits} prev={shown.compareStats.visits} format={formatNumber} />
              <Kpi label={t('Views')} cur={shown.stats.pageviews} prev={shown.compareStats.pageviews} format={formatNumber} />
              <Kpi
                label={t('Bounce rate')}
                cur={bounceRate(shown.stats)}
                prev={bounceRate(shown.compareStats)}
                format={n => `${Math.round(n)}%`}
                reverse
                mode="points"
              />
              <Kpi label={t('Visit duration')} cur={visitTime(shown.stats)} prev={visitTime(shown.compareStats)} format={formatShortTime} />
            </div>
            <ComparisonChart
              current={shown.daily}
              previous={shown.compareDaily}
              currentLabel={fmtPeriod(periods.from, periods.to)}
              previousLabel={fmtPeriod(periods.cfrom, periods.cto)}
            />
          </Section>

          <div className="report-grid">
            <Section title={t('Sources')}>
              <CompareTable type="channel" rows={shown.lists.channel} label={t('Channel')} metric={t('Visitors')} />
            </Section>
            <Section title={t('Referrers')}>
              <CompareTable type="referrer" rows={shown.lists.referrer} label={t('Website')} metric={t('Visitors')} />
            </Section>
            <Section title={t('Pages')}>
              <CompareTable type="path" rows={shown.lists.path} label={t('Page')} metric={t('Visitors')} />
            </Section>
            <Section title={t('Entry pages')}>
              <CompareTable type="entry" rows={shown.lists.entry} label={t('Page')} metric={t('Visits')} />
            </Section>
            <Section title={t('Countries')}>
              <CompareTable type="country" rows={shown.lists.country} label={t('Country')} metric={t('Visitors')} />
            </Section>
            <Section title={t('Devices')}>
              <CompareTable type="device" rows={shown.lists.device} label={t('Device')} metric={t('Visitors')} />
            </Section>
          </div>

          {shown.conversions && (
            <Section title={t('Conversions')}>
              <div className="report-kpis">
                <Kpi label={t('Converted visitors')} cur={shown.conversions.converted} prev={shown.conversions.prevConverted} format={formatNumber} />
                <Kpi
                  label={t('Conversion rate')}
                  cur={shown.conversions.visitors ? (shown.conversions.converted / shown.conversions.visitors) * 100 : null}
                  prev={shown.conversions.prevVisitors ? (shown.conversions.prevConverted / shown.conversions.prevVisitors) * 100 : null}
                  format={n => pct(Math.round(n * 10) / 10)}
                  mode="points"
                />
              </div>
              <div className="report-grid">
                <CompareTable
                  type="goal"
                  rows={shown.conversions.goals.map(g => ({ x: g.name, y: g.converted, prev: g.prev }))}
                  label={t('Goal')}
                  metric={t('Visitors')}
                />
                {shown.conversions.channels.length > 0 && (
                  <table className="table report-table">
                    <thead>
                      <tr>
                        <th>{t('Channel')}</th>
                        <th className="num">{t('Converted')}</th>
                        <th className="num">{t('Rate')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.conversions.channels.map(c => (
                        <tr key={c.x ?? ''}>
                          <td>{channelLabel(c.x)}</td>
                          <td className="num">{formatNumber(c.converted)}</td>
                          <td className="num">{pct(Math.round((c.converted / Math.max(1, c.visitors)) * 1000) / 10)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </Section>
          )}

          {shown.lists.event.length > 0 && (
            <Section title={t('Events')}>
              <CompareTable type="event" rows={shown.lists.event} label={t('Event')} metric={t('Count')} />
            </Section>
          )}

          {shown.search && (
            <Section
              title={t('Google search')}
              note={
                !shown.search.hasData
                  ? shown.search.dataUntil
                    ? t('Google reports with a delay of 2–3 days; no data for this period yet (available up to {d}).', {
                        d: fmtDay(shown.search.dataUntil),
                      })
                    : t('Google Search Console has not finished its first sync yet.')
                  : shown.search.effectiveEnd && shown.search.compareEffectiveEnd
                    ? t('Google reports with a delay of 2–3 days; both periods are compared up to {d} / {cd} for an equal span.', {
                        d: fmtDay(shown.search.effectiveEnd),
                        cd: fmtDay(shown.search.compareEffectiveEnd),
                      })
                    : undefined
              }
            >
              {shown.search.hasData && (
                <>
                  <div className="report-kpis">
                    <Kpi label={t('Clicks')} cur={shown.search.current.clicks} prev={shown.search.previous.clicks} format={formatNumber} />
                    <Kpi label={t('Impressions')} cur={shown.search.current.impressions} prev={shown.search.previous.impressions} format={formatNumber} />
                    <Kpi
                      label={t('Click rate')}
                      cur={shown.search.current.impressions ? shown.search.current.ctr * 100 : null}
                      prev={shown.search.previous.impressions ? shown.search.previous.ctr * 100 : null}
                      format={n => pct(Math.round(n * 10) / 10)}
                      mode="points"
                    />
                    <Kpi
                      label={t('Average position')}
                      cur={shown.search.current.impressions ? shown.search.current.position : null}
                      prev={shown.search.previous.impressions ? shown.search.previous.position : null}
                      format={n => n.toLocaleString(locale(), { maximumFractionDigits: 1 })}
                      reverse
                      mode="plain"
                    />
                  </div>
                  {shown.search.queries.length > 0 && (
                    <table className="table report-table">
                      <thead>
                        <tr>
                          <th>{t('Search term')}</th>
                          <th className="num">{t('Clicks')}</th>
                          <th className="num">{t('Before')}</th>
                          <th className="num">{t('Position')}</th>
                          <th className="num">{t('Before')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shown.search.queries.map(q => (
                          <tr key={q.query}>
                            <td className="report-label">{q.query}</td>
                            <td className="num">{formatNumber(q.clicks)}</td>
                            <td className="num muted">{q.prevClicks == null ? '–' : formatNumber(q.prevClicks)}</td>
                            <td className="num">{q.position.toLocaleString(locale())}</td>
                            <td className="num muted">{q.prevPosition == null ? '–' : q.prevPosition.toLocaleString(locale())}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </>
              )}
            </Section>
          )}

          {shown.uptime && shown.uptime.current.monitored && (
            <Section title={t('Availability')}>
              <div className="report-kpis">
                <Kpi
                  label={t('Availability')}
                  cur={shown.uptime.current.availability}
                  prev={shown.uptime.previous.monitored ? shown.uptime.previous.availability : null}
                  format={n => pct(Math.floor(n * 100) / 100)}
                  mode="points"
                />
                <Kpi
                  label={t('Outages')}
                  cur={shown.uptime.current.incidents}
                  prev={shown.uptime.previous.monitored ? shown.uptime.previous.incidents : null}
                  format={formatNumber}
                  reverse
                />
                <Kpi
                  label={t('Downtime')}
                  cur={shown.uptime.current.downtimeMs}
                  prev={shown.uptime.previous.monitored ? shown.uptime.previous.downtimeMs : null}
                  format={n => (n > 0 ? fmtDuration(n) : '0')}
                  reverse
                />
                {(shown.uptime.current.maintenance > 0 || shown.uptime.previous.maintenance > 0) && (
                  <Kpi
                    label={t('Planned maintenance')}
                    cur={shown.uptime.current.maintenance}
                    prev={shown.uptime.previous.monitored ? shown.uptime.previous.maintenance : null}
                    format={formatNumber}
                  />
                )}
              </div>
            </Section>
          )}

          <footer className="report-foot muted">
            {t('Created on {date} with {app}.', {
              date: fmtDay(day(new Date())),
              app: brand?.name || 'rustytracking',
            })}
          </footer>
        </article>
      )}
    </div>
  );
}
