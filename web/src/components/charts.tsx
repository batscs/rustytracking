import { useEffect, useMemo, useRef } from 'react';
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  ChartConfiguration,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
} from 'chart.js';
import { Unit, buckets, formatBucket, labelToDate } from '../dates';
import { formatLongNumber } from '../format';
import { locale, t } from '../i18n';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip, Legend, LineController, LineElement, PointElement);

export type Point = { x: string; y: number };

function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export const EVENT_COLORS = [
  '#d07a4a', '#6aa89a', '#c9a85c', '#8199b3', '#b5655a', '#9aa36a', '#a98a74', '#8d8883',
  '#a07c99', '#d3b08e', '#5f8795', '#e0a07a',
];

function useChart(config: () => ChartConfiguration, deps: unknown[]) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const chart = useRef<Chart | null>(null);
  const configRef = useRef(config);
  configRef.current = config;

  useEffect(() => {
    if (!canvas.current) return;
    const cfg = config();
    if (chart.current) {
      chart.current.data = cfg.data;
      chart.current.options = cfg.options ?? {};
      chart.current.update();
    } else {
      chart.current = new Chart(canvas.current, cfg);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onTheme = () => {
      if (!chart.current) return;
      // Colors live in both data and options; rebuild both from the latest config.
      const cfg = configRef.current();
      chart.current.data = cfg.data;
      chart.current.options = cfg.options ?? {};
      chart.current.update('none');
    };
    mq.addEventListener('change', onTheme);
    window.addEventListener('rt-theme', onTheme);
    return () => {
      mq.removeEventListener('change', onTheme);
      window.removeEventListener('rt-theme', onTheme);
      chart.current?.destroy();
      chart.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return canvas;
}

function fill(points: Point[] | undefined, labels: string[]) {
  const map = new Map((points ?? []).map(p => [p.x, Number(p.y)]));
  return labels.map(l => map.get(l) ?? 0);
}

function baseOptions(unit: Unit, labels: string[], stacked: boolean): ChartConfiguration['options'] {
  const grid = cssVar('--chart-grid') || 'rgba(128,128,128,0.15)';
  const text = cssVar('--text-muted') || '#888';
  const font = getComputedStyle(document.body).fontFamily || 'system-ui';
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 300 },
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: true, position: 'top', align: 'end', labels: { color: text, boxWidth: 8, boxHeight: 8, padding: 14, font: { family: font, size: 11.5 } } },
      tooltip: {
        callbacks: {
          title: items => (items[0] ? formatBucket(labels[items[0].dataIndex], unit, true) : ''),
        },
      },
    },
    scales: {
      x: {
        stacked: true,
        grid: { display: false },
        border: { display: false },
        ticks: {
          color: text,
          font: { family: font, size: 11 },
          maxRotation: 0,
          autoSkip: true,
          maxTicksLimit: 12,
          callback: (_v, i) => formatBucket(labels[i], unit),
        },
      },
      y: {
        stacked,
        beginAtZero: true,
        grid: { color: grid },
        border: { display: false, dash: [3, 3] },
        ticks: { color: text, font: { family: font, size: 11 }, precision: 0, callback: v => formatLongNumber(Number(v)) },
      },
    },
  };
}

/** Umami-style overlapping bars: visitors in front of views. */
export function PageviewsChart({
  pageviews,
  sessions,
  startAt,
  endAt,
  unit,
  height = 380,
}: {
  pageviews?: Point[];
  sessions?: Point[];
  startAt: number;
  endAt: number;
  unit: Unit;
  height?: number;
}) {
  const labels = useMemo(() => buckets(startAt, endAt, unit), [startAt, endAt, unit]);
  const canvas = useChart(
    () => {
      const primary = cssVar('--primary') || '#b56a4b';
      const secondary = cssVar('--views') || 'rgba(255,255,255,0.08)';
      return {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: t('Visitors'),
              data: fill(sessions, labels),
              backgroundColor: cssVar('--data') || primary,
              borderRadius: { topLeft: 2, topRight: 2 },
              borderSkipped: false,
              order: 1,
              barPercentage: 0.82,
              categoryPercentage: 0.88,
            },
            {
              label: t('Views'),
              data: fill(pageviews, labels),
              backgroundColor: secondary,
              borderRadius: { topLeft: 2, topRight: 2 },
              borderSkipped: false,
              order: 2,
              barPercentage: 0.82,
              categoryPercentage: 0.88,
            },
          ],
        },
        options: baseOptions(unit, labels, false),
      };
    },
    [labels, pageviews, sessions, unit],
  );
  return (
    <div className="chart" style={{ height }}>
      <canvas ref={canvas} />
    </div>
  );
}

/** Stacked bars per event name. */
export function EventsChart({
  data,
  startAt,
  endAt,
  unit,
  height = 300,
}: {
  data?: { x: string; t: string; y: number }[];
  startAt: number;
  endAt: number;
  unit: Unit;
  height?: number;
}) {
  const labels = useMemo(() => buckets(startAt, endAt, unit), [startAt, endAt, unit]);
  const canvas = useChart(
    () => {
      const names = Array.from(new Set((data ?? []).map(d => d.x)));
      const datasets = names.map((name, i) => ({
        label: name,
        data: fill(
          (data ?? []).filter(d => d.x === name).map(d => ({ x: d.t, y: d.y })),
          labels,
        ),
        backgroundColor: EVENT_COLORS[i % EVENT_COLORS.length],
        borderRadius: 4,
        barPercentage: 0.72,
        categoryPercentage: 0.85,
      }));
      return { type: 'bar', data: { labels, datasets }, options: baseOptions(unit, labels, true) };
    },
    [labels, data, unit],
  );
  return (
    <div className="chart" style={{ height }}>
      <canvas ref={canvas} />
    </div>
  );
}

export type DowntimeSpan = { group: string; start: number; end: number };
export type DowntimeGroup = { key: string; label: string; color: string };

/** Stacked bars of downtime (minutes) per time bucket, one color per group (category). */
export function DowntimeChart({
  spans,
  groups,
  startAt,
  endAt,
  unit,
  height = 300,
}: {
  spans: DowntimeSpan[];
  groups: DowntimeGroup[];
  startAt: number;
  endAt: number;
  unit: Unit;
  height?: number;
}) {
  const labels = useMemo(() => buckets(startAt, endAt, unit), [startAt, endAt, unit]);
  const canvas = useChart(
    () => {
      const edges = labels.map(l => labelToDate(l).getTime());
      edges.push(Math.max(endAt, edges[edges.length - 1] ?? endAt) + 1);
      const sums = new Map(groups.map(g => [g.key, labels.map(() => 0)]));
      for (const s of spans) {
        const row = sums.get(s.group);
        if (!row) continue;
        for (let i = 0; i < labels.length; i++) {
          const overlap = Math.min(s.end, edges[i + 1]) - Math.max(s.start, edges[i]);
          if (overlap > 0) row[i] += overlap / 60_000;
        }
      }
      const options = baseOptions(unit, labels, true);
      const y = options!.scales!.y as { ticks: { callback: (v: unknown) => string } };
      y.ticks.callback = v => `${formatLongNumber(Number(v))} min`;
      options!.plugins!.tooltip!.callbacks = {
        ...options!.plugins!.tooltip!.callbacks,
        label: item => `${item.dataset.label}: ${Math.round(Number(item.raw)).toLocaleString(locale())} min`,
      };
      return {
        type: 'bar',
        data: {
          labels,
          datasets: groups
            .filter(g => sums.get(g.key)!.some(v => v > 0))
            .map(g => ({
              label: g.label,
              data: sums.get(g.key)!.map(v => Math.round(v * 10) / 10),
              backgroundColor: g.color,
              borderRadius: 3,
              barPercentage: 0.72,
              categoryPercentage: 0.85,
            })),
        },
        options,
      };
    },
    [labels, spans, groups, unit, endAt],
  );
  return (
    <div className="chart" style={{ height }}>
      <canvas ref={canvas} />
    </div>
  );
}

export type SearchChartAction = {
  id: number;
  date: string;
  kind: string;
  query?: string | null;
  page?: string | null;
  note?: string | null;
};

/** Google clicks (bars) and impressions (line, right axis) per day. `days` are YYYY-MM-DD. */
export function SearchChart({
  days,
  clicks,
  impressions,
  actions,
  height = 300,
}: {
  days: string[];
  clicks: number[];
  impressions: number[];
  actions?: SearchChartAction[];
  height?: number;
}) {
  const labels = useMemo(() => days.map(d => `${d}T00:00:00Z`), [days]);
  const byDay = useMemo(() => {
    const map = new Map<number, SearchChartAction[]>();
    if (!actions?.length) return map;
    const idx = new Map(days.map((d, i) => [d, i]));
    for (const a of actions) {
      const i = idx.get(a.date);
      if (i !== undefined) {
        const list = map.get(i) ?? [];
        list.push(a);
        map.set(i, list);
      }
    }
    return map;
  }, [days, actions]);
  const byDayRef = useRef(byDay);
  byDayRef.current = byDay;
  const canvas = useChart(
    () => {
      const base = baseOptions('day', labels, false)!;
      const text = cssVar('--text-muted') || '#888';
      const patina = cssVar('--patina') || '#64ac9c';
      const font = getComputedStyle(document.body).fontFamily || 'system-ui';
      return {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              type: 'bar',
              label: t('Clicks'),
              data: clicks,
              backgroundColor: cssVar('--data') || cssVar('--primary') || '#b56a4b',
              borderRadius: { topLeft: 2, topRight: 2 },
              borderSkipped: false,
              barPercentage: 0.82,
              categoryPercentage: 0.88,
              order: 2,
              yAxisID: 'y',
            },
            {
              type: 'line',
              label: t('Impressions'),
              data: impressions,
              borderColor: patina,
              backgroundColor: patina,
              borderWidth: 2,
              pointRadius: 0,
              pointHoverRadius: 3,
              tension: 0.25,
              order: 1,
              yAxisID: 'y2',
            },
          ],
        },
        plugins: [
          {
            id: 'seoActions',
            afterDatasetsDraw(c) {
              const map = byDayRef.current;
              if (!map.size) return;
              const xScale = c.scales.x;
              const area = c.chartArea;
              if (!xScale || !area) return;
              const markerColor = cssVar('--brass') || '#c9a85c';
              const ctx = c.ctx;
              ctx.save();
              ctx.strokeStyle = markerColor;
              ctx.fillStyle = markerColor;
              ctx.lineWidth = 1;
              ctx.setLineDash([3, 3]);
              for (const i of map.keys()) {
                const x = xScale.getPixelForValue(i);
                if (x < area.left || x > area.right) continue;
                ctx.beginPath();
                ctx.moveTo(x, area.top + 5);
                ctx.lineTo(x, area.bottom);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.beginPath();
                ctx.moveTo(x, area.top + 1);
                ctx.lineTo(x + 4, area.top + 5);
                ctx.lineTo(x, area.top + 9);
                ctx.lineTo(x - 4, area.top + 5);
                ctx.closePath();
                ctx.fill();
                ctx.setLineDash([3, 3]);
              }
              ctx.restore();
            },
          },
        ],
        options: {
          ...base,
          plugins: {
            ...base.plugins,
            tooltip: {
              ...base.plugins?.tooltip,
              callbacks: {
                ...base.plugins?.tooltip?.callbacks,
                afterBody: items => {
                  const i = items[0]?.dataIndex;
                  const list = i !== undefined ? byDayRef.current.get(i) : undefined;
                  if (!list?.length) return [];
                  return list.map(a => {
                    const target = a.query ?? a.page ?? '';
                    return `SEO: ${target}${a.note ? ` — ${a.note}` : ''}`;
                  });
                },
              },
            },
          },
          scales: {
            ...base.scales,
            y2: {
              position: 'right',
              beginAtZero: true,
              grid: { display: false },
              border: { display: false },
              ticks: { color: patina || text, font: { family: font, size: 11 }, precision: 0, callback: v => formatLongNumber(Number(v)) },
            },
          },
        },
      } as ChartConfiguration;
    },
    [labels, clicks, impressions, byDay],
  );
  return (
    <div className="chart" style={{ height }}>
      <canvas ref={canvas} />
    </div>
  );
}

/** Daily visitors of a report period, with the comparison period drawn behind it day by day. */
export function ComparisonChart({
  current,
  previous,
  currentLabel,
  previousLabel,
  height = 280,
}: {
  current: { date: string; visitors: number }[];
  previous: { date: string; visitors: number }[];
  currentLabel: string;
  previousLabel: string;
  height?: number;
}) {
  const canvas = useChart(
    () => {
      const primary = cssVar('--primary') || '#b56a4b';
      const muted = cssVar('--text-muted') || '#888';
      const grid = cssVar('--chart-grid') || 'rgba(128,128,128,0.15)';
      const font = getComputedStyle(document.body).fontFamily || 'system-ui';
      const n = Math.max(current.length, previous.length);
      const day = (d?: string) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) : '');
      return {
        type: 'line',
        data: {
          labels: Array.from({ length: n }, (_, i) => day(current[i]?.date) || day(previous[i]?.date)),
          datasets: [
            {
              label: currentLabel,
              data: current.map(p => p.visitors),
              borderColor: primary,
              backgroundColor: primary,
              borderWidth: 2,
              pointRadius: 0,
              tension: 0.25,
            },
            {
              label: previousLabel,
              data: previous.map(p => p.visitors),
              borderColor: muted,
              backgroundColor: muted,
              borderWidth: 1.5,
              borderDash: [4, 4],
              pointRadius: 0,
              tension: 0.25,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { display: true, position: 'top', align: 'end', labels: { color: muted, boxWidth: 10, boxHeight: 2, font: { family: font, size: 11.5 } } },
            tooltip: {
              callbacks: {
                title: () => '',
                label: item => {
                  if (item.raw == null) return '';
                  const p = (item.datasetIndex === 0 ? current : previous)[item.dataIndex];
                  return `${day(p?.date)}: ${formatLongNumber(Number(item.raw))}`;
                },
              },
            },
          },
          scales: {
            x: { grid: { display: false }, border: { display: false }, ticks: { color: muted, font: { family: font, size: 11 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 10 } },
            y: {
              beginAtZero: true,
              grid: { color: grid },
              border: { display: false },
              ticks: { color: muted, font: { family: font, size: 11 }, precision: 0, callback: v => formatLongNumber(Number(v)) },
            },
          },
        },
      };
    },
    [current, previous, currentLabel, previousLabel],
  );
  return (
    <div className="chart report-chart" style={{ height }}>
      <canvas ref={canvas} />
    </div>
  );
}
