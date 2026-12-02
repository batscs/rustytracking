import { useEffect, useMemo, useState } from 'react';
import { geoMercator, geoPath } from 'd3-geo';
import { ALPHA3_TO_ALPHA2 } from '../countryCodes';
import { countryName, formatNumber } from '../format';
import { t } from '../i18n';

type Feature = { type: string; id: string; properties: { name: string }; geometry: any };

let worldCache: Feature[] | null = null;
let worldPromise: Promise<Feature[]> | null = null;

function useWorld() {
  const [world, setWorld] = useState<Feature[] | null>(worldCache);
  useEffect(() => {
    if (worldCache) return;
    worldPromise ??= fetch('/datamaps.world.json')
      .then(r => r.json())
      .then(d => (worldCache = (d.features as Feature[]).filter(f => f.id !== 'ATA')));
    worldPromise.then(setWorld).catch(() => setWorld([]));
  }, []);
  return world;
}

/** Choropleth of visitors per country (data keyed by ISO alpha-2). */
export function WorldMap({ data }: { data?: { x: string | null; y: number }[] | Record<string, number> }) {
  const world = useWorld();
  const [hover, setHover] = useState<{ name: string; value: number } | null>(null);

  const values = useMemo(() => {
    const m = new Map<string, number>();
    if (Array.isArray(data)) data.forEach(r => r.x && m.set(r.x.toUpperCase(), Number(r.y)));
    else if (data) Object.entries(data).forEach(([k, v]) => m.set(k.toUpperCase(), Number(v)));
    return m;
  }, [data]);
  const max = Math.max(1, ...values.values());

  const width = 800;
  const height = 420;
  const paths = useMemo(() => {
    if (!world) return [];
    const projection = geoMercator().scale(125).translate([width / 2, height / 1.55]);
    const path = geoPath(projection);
    return world.map(f => ({ id: f.id, code: ALPHA3_TO_ALPHA2[f.id], d: path(f as any) ?? '' }));
  }, [world]);

  return (
    <div className="world-map">
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet">
        {paths.map(p => {
          const v = (p.code && values.get(p.code)) || 0;
          const intensity = v ? 0.25 + 0.75 * (v / max) : 0;
          return (
            <path
              key={p.id}
              d={p.d}
              className={`country${v ? ' has-data' : ''}`}
              style={v ? { fillOpacity: intensity } : undefined}
              onMouseEnter={() => setHover({ name: countryName(p.code), value: v })}
              onMouseLeave={() => setHover(null)}
            />
          );
        })}
      </svg>
      {hover && (
        <div className="map-tooltip">
          {hover.name}: <b>{formatNumber(hover.value)}</b> {hover.value === 1 ? t('visitor') : t('visitors')}
        </div>
      )}
    </div>
  );
}
