import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatLongNumber } from '../format';
import { locale, t } from '../i18n';

export type SankeyNode = {
  id: string;
  key: string;
  col: number;
  type: 'page' | 'event' | 'other' | 'exit' | 'entry';
  value: string;
  count: number;
};
export type SankeyLink = { from: string; to: string; count: number };

const NODE_W = 150;
const MIN_GAP = 56;
const NODE_GAP = 8;
const MIN_NODE_H = 22;
const HEADER_H = 26;
const PLOT_H = 380;
const MIN_LABEL_H = 16;

// The same page keeps its color in every column, so it can be followed across the graph.
const PALETTE = [
  'var(--primary)',
  'var(--patina)',
  'var(--brass)',
  'var(--flow-4)',
  'var(--flow-5)',
  'var(--flow-6)',
  'var(--flow-7)',
  'var(--flow-8)',
];

const synthetic = (n: SankeyNode) => n.type === 'other' || n.type === 'exit' || n.type === 'entry';

/** Display name of a node; the synthetic ones come from the server in English. */
function nodeName(n: SankeyNode) {
  switch (n.type) {
    case 'other':
      return t('Other');
    case 'exit':
      return t('Visit ended');
    case 'entry':
      return t('Visit started');
    default:
      return n.value;
  }
}

const visits = (n: number) => t(n === 1 ? '{n} visit' : '{n} visits', { n: formatLongNumber(n) });

function clip(text: string, max: number) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

const pct = (n: number, of: number) => {
  const p = of > 0 ? (n / of) * 100 : 0;
  return `${(p < 10 && p > 0 ? p : Math.round(p)).toLocaleString(locale(), { maximumFractionDigits: 1 })}%`;
};

type Placed = SankeyNode & { x: number; y: number; h: number; color: string; outAt: number; inAt: number };
type Ribbon = {
  link: SankeyLink;
  d: string;
  color: string;
  thick: number;
  share: number;
  lx: number;
  ly: number;
  title: string;
};

export function Sankey({
  steps,
  nodes,
  links,
  total,
  selected,
  onSelect,
  columnTitle,
}: {
  steps: number;
  nodes: SankeyNode[];
  links: SankeyLink[];
  total: number;
  selected?: string;
  onSelect?: (id: string) => void;
  columnTitle: (col: number) => string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  const [hover, setHover] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const layout = useMemo(() => {
    const gap = Math.max(MIN_GAP, (width - steps * NODE_W) / Math.max(1, steps - 1));
    const w = steps * NODE_W + (steps - 1) * gap;

    // Colors by overall size of a step, so the biggest pages get the strongest colors.
    const sizes = new Map<string, number>();
    for (const n of nodes) if (!synthetic(n)) sizes.set(n.key, (sizes.get(n.key) ?? 0) + n.count);
    const colorOf = new Map([...sizes.entries()].sort((a, b) => b[1] - a[1]).map(([k], i) => [k, PALETTE[i % PALETTE.length]]));

    const cols: SankeyNode[][] = Array.from({ length: steps }, () => []);
    for (const n of nodes) cols[n.col]?.push(n);
    const colTotal = cols.map(c => c.reduce((s, n) => s + n.count, 0));
    const most = Math.max(1, ...colTotal);
    const maxNodes = Math.max(1, ...cols.map(c => c.length));
    const scale = Math.max(0, (PLOT_H - (maxNodes - 1) * NODE_GAP) / most);
    const heights = cols.map(c => c.reduce((s, n, i) => s + Math.max(MIN_NODE_H, n.count * scale) + (i ? NODE_GAP : 0), 0));
    const tallest = Math.max(PLOT_H, ...heights);

    const placed = new Map<string, Placed>();
    cols.forEach((c, i) => {
      let y = HEADER_H + (tallest - heights[i]) / 2;
      for (const n of c) {
        const h = Math.max(MIN_NODE_H, n.count * scale);
        const color = synthetic(n) ? 'var(--flow-muted)' : (colorOf.get(n.key) ?? PALETTE[0]);
        placed.set(n.id, { ...n, x: i * (NODE_W + gap), y, h, color, outAt: 0, inAt: 0 });
        y += h + NODE_GAP;
      }
    });

    // Sorting by the position of both ends keeps ribbons from crossing more than needed.
    const sorted = links
      .filter(l => placed.has(l.from) && placed.has(l.to))
      .sort((a, b) => placed.get(a.from)!.y - placed.get(b.from)!.y || placed.get(a.to)!.y - placed.get(b.to)!.y);
    const ribbons: Ribbon[] = sorted.map(l => {
      const f = placed.get(l.from)!;
      const to = placed.get(l.to)!;
      const tf = (l.count / Math.max(1, f.count)) * f.h;
      const tt = (l.count / Math.max(1, to.count)) * to.h;
      const y1 = f.y + f.outAt;
      const y2 = to.y + to.inAt;
      f.outAt += tf;
      to.inAt += tt;
      const x1 = f.x + NODE_W;
      const x2 = to.x;
      const mid = (x1 + x2) / 2;
      const d = `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2} L${x2},${y2 + tt} C${mid},${y2 + tt} ${mid},${y1 + tf} ${x1},${y1 + tf} Z`;
      const share = l.count / Math.max(1, f.count);
      return {
        link: l,
        d,
        color: f.color,
        thick: Math.min(tf, tt),
        share,
        lx: mid,
        ly: (y1 + tf / 2 + y2 + tt / 2) / 2,
        title: `${nodeName(f)} → ${nodeName(to)}\n${visits(l.count)} · ${t('{pct} of “{name}”', { pct: pct(l.count, f.count), name: nodeName(f) })}`,
      };
    });

    // Percentages inside ribbons that are thick enough and not too close to another label.
    const taken: number[][] = Array.from({ length: steps }, () => []);
    const labelled = new Set<Ribbon>();
    for (const r of [...ribbons].sort((a, b) => b.link.count - a.link.count)) {
      // "100%" says nothing: everything from that step goes the same way.
      if (r.thick < MIN_LABEL_H || r.share > 0.995) continue;
      const col = placed.get(r.link.from)!.col;
      if (taken[col].some(y => Math.abs(y - r.ly) < 22)) continue;
      taken[col].push(r.ly);
      labelled.add(r);
    }

    return { w, h: HEADER_H + tallest + 8, gap, placed, ribbons, labelled };
  }, [width, steps, nodes, links]);

  const touches = (r: Ribbon) => r.link.from === hover || r.link.to === hover;
  const active = (r: Ribbon) => (hover ? touches(r) || hover === `${r.link.from}>${r.link.to}` : false);

  return (
    <div className="sankey" ref={box}>
      <svg
        width={layout.w}
        height={layout.h}
        viewBox={`0 0 ${layout.w} ${layout.h}`}
        role="img"
        aria-label={t('Journeys over {steps} steps, {n} visits', { steps, n: formatLongNumber(total) })}
        className={hover ? 'has-hover' : undefined}
      >
        {Array.from({ length: steps }, (_, i) => (
          <text key={i} className="sankey-colhead" x={i * (NODE_W + layout.gap)} y={HEADER_H - 12}>
            {columnTitle(i)}
          </text>
        ))}
        <g className="sankey-ribbons">
          {layout.ribbons.map(r => {
            const id = `${r.link.from}>${r.link.to}`;
            return (
              <path
                key={id}
                d={r.d}
                fill={r.color}
                className={active(r) ? 'on' : undefined}
                onMouseEnter={() => setHover(id)}
                onMouseLeave={() => setHover(null)}
              >
                <title>{r.title}</title>
              </path>
            );
          })}
        </g>
        {layout.ribbons.map(r =>
          layout.labelled.has(r) || (hover === `${r.link.from}>${r.link.to}` && r.thick >= 6) ? (
            <text key={`${r.link.from}>${r.link.to}`} className="sankey-share" x={r.lx} y={r.ly + 4}>
              {pct(r.link.count, placed(layout, r.link.from).count)}
            </text>
          ) : null,
        )}
        {[...layout.placed.values()].map(n => {
          const clickable = !synthetic(n) && !!onSelect;
          const label = n.type === 'event' ? `⚡ ${n.value}` : nodeName(n);
          const tall = n.h >= 36;
          return (
            <g
              key={n.id}
              className={`sankey-node${clickable ? ' clickable' : ''}${selected === n.id ? ' selected' : ''}${synthetic(n) ? ' muted' : ''}`}
              onMouseEnter={() => setHover(n.id)}
              onMouseLeave={() => setHover(null)}
              onClick={clickable ? () => onSelect!(n.id) : undefined}
            >
              <title>
                {`${nodeName(n)}\n${visits(n.count)} · ${pct(n.count, total)}`}
                {clickable ? `\n${t('Click to follow only these visits')}` : ''}
              </title>
              <rect x={n.x} y={n.y} width={NODE_W} height={n.h} rx={6} fill={n.color} />
              <text className="sankey-label" x={n.x + 9} y={n.y + (tall ? 16 : n.h / 2 + 4)}>
                {clip(label, tall ? 20 : 15)}
                {!tall && <tspan className="sankey-value"> {pct(n.count, total)}</tspan>}
              </text>
              {tall && (
                <text className="sankey-value" x={n.x + 9} y={n.y + 30}>
                  {pct(n.count, total)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function placed(layout: { placed: Map<string, Placed> }, id: string) {
  return layout.placed.get(id)!;
}
