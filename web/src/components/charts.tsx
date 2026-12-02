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
import { t } from '../i18n';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip, Legend);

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
