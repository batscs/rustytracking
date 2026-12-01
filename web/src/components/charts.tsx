import { useEffect, useMemo, useRef } from 'react';
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  ChartConfiguration,
  Legend,
  LinearScale,
  Tooltip,
} from 'chart.js';
import { Unit, buckets, formatBucket } from '../dates';
import { formatLongNumber } from '../format';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip, Legend);

export type Point = { x: string; y: number };

function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export const EVENT_COLORS = [
  '#2680eb', '#9256d9', '#44b556', '#e68619', '#e34850', '#1b959a', '#d83790', '#85d044',
  '#e5b40d', '#7d8b99', '#5b5fc7', '#c9622d',
];

function useChart(config: () => ChartConfiguration, deps: unknown[]) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const chart = useRef<Chart | null>(null);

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
      const cfg = config();
      chart.current.options = cfg.options ?? {};
      chart.current.update();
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
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 300 },
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: true, position: 'bottom', labels: { color: text, boxWidth: 12, boxHeight: 12, usePointStyle: true } },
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
        border: { display: false },
        ticks: { color: text, precision: 0, callback: v => formatLongNumber(Number(v)) },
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
      const primary = cssVar('--primary') || '#2680eb';
      const secondary = cssVar('--primary-soft') || 'rgba(38,128,235,0.35)';
      return {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: 'Visitors',
              data: fill(sessions, labels),
              backgroundColor: primary,
              borderRadius: 3,
              order: 1,
              barPercentage: 0.9,
              categoryPercentage: 0.9,
            },
            {
              label: 'Views',
              data: fill(pageviews, labels),
              backgroundColor: secondary,
              borderRadius: 3,
              order: 2,
              barPercentage: 0.9,
              categoryPercentage: 0.9,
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
        borderRadius: 2,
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
