import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi } from './api';
import { DateRange, TIMEZONE, parseRange } from './dates';

export const FILTER_FIELDS: { name: string; label: string }[] = [
  { name: 'path', label: 'Path' },
  { name: 'title', label: 'Title' },
  { name: 'query', label: 'Query' },
  { name: 'referrer', label: 'Referrer' },
  { name: 'hostname', label: 'Hostname' },
  { name: 'browser', label: 'Browser' },
  { name: 'os', label: 'OS' },
  { name: 'device', label: 'Device' },
  { name: 'country', label: 'Country' },
  { name: 'region', label: 'Region' },
  { name: 'city', label: 'City' },
  { name: 'language', label: 'Language' },
  { name: 'event', label: 'Event' },
  { name: 'tag', label: 'Tag' },
  { name: 'distinctId', label: 'Distinct ID' },
  { name: 'utmSource', label: 'UTM source' },
  { name: 'utmMedium', label: 'UTM medium' },
  { name: 'utmCampaign', label: 'UTM campaign' },
  { name: 'utmContent', label: 'UTM content' },
  { name: 'utmTerm', label: 'UTM term' },
];

const FILTER_NAMES = new Set(FILTER_FIELDS.map(f => f.name));

export const OPERATORS: { value: string; label: string }[] = [
  { value: 'eq', label: 'is' },
  { value: 'neq', label: 'is not' },
  { value: 'c', label: 'contains' },
  { value: 'dnc', label: 'does not contain' },
];

export type Filter = { name: string; operator: string; value: string };
export type BotFilterMode = 'strict' | 'balanced' | 'off';

export function parseBotFilter(raw: string | null | undefined): BotFilterMode | null {
  if (raw === 'strict' || raw === 'balanced' || raw === 'off') return raw;
  return null;
}

export function parseFilterValue(raw: string): { operator: string; value: string } {
  const m = raw.match(/^(eq|neq|c|dnc|re|nre)\.(.*)$/s);
  return m ? { operator: m[1], value: m[2] } : { operator: 'eq', value: raw };
}

/** Fresh visits start at 30 days; a range picked in this tab is kept while navigating. */
const DEFAULT_RANGE = '30day';

/** Pass as website id for pages that span every website (global overview, incidents). */
export const ALL_WEBSITES = '*';

function storedRange() {
  try {
    return sessionStorage.getItem('rt.range') || DEFAULT_RANGE;
  } catch {
    return DEFAULT_RANGE;
  }
}

/** Date range and filters live in the URL so views are linkable. */
export function useDashboard(websiteId?: string) {
  const [params, setParams] = useSearchParams();
  const value = params.get('date') || storedRange();
  const offset = Number(params.get('offset') || 0);
  const needsAllTime = value === 'all';
  const { data: allTime } = useApi<{ startDate: string | null; endDate: string | null }>(
    needsAllTime && websiteId ? (websiteId === ALL_WEBSITES ? '/overview/daterange' : `/websites/${websiteId}/daterange`) : null,
  );

  const range: DateRange = useMemo(() => parseRange(value, offset, allTime), [value, offset, allTime]);
  const botsParam: BotFilterMode | null = parseBotFilter(params.get('bots'));

  const filters: Filter[] = useMemo(() => {
    const out: Filter[] = [];
    params.forEach((v, k) => {
      if (FILTER_NAMES.has(k)) out.push({ name: k, ...parseFilterValue(v) });
    });
    return out;
  }, [params]);

  const update = useCallback(
    (fn: (p: URLSearchParams) => void) => {
      const next = new URLSearchParams(params);
      fn(next);
      setParams(next, { replace: true });
    },
    [params, setParams],
  );

  const setRange = useCallback(
    (v: string) => {
      try {
        if (!v.startsWith('range:')) sessionStorage.setItem('rt.range', v);
      } catch {
        /* ignore */
      }
      update(p => {
        p.set('date', v);
        p.delete('offset');
      });
    },
    [update],
  );

  const setOffset = useCallback(
    (o: number) =>
      update(p => {
        if (!p.get('date')) p.set('date', value);
        if (o) p.set('offset', String(o));
        else p.delete('offset');
      }),
    [update, value],
  );

  const setFilter = useCallback(
    (name: string, operator: string, v: string) =>
      update(p => {
        p.set(name, operator === 'eq' ? v : `${operator}.${v}`);
      }),
    [update],
  );

  const removeFilter = useCallback((name: string) => update(p => p.delete(name)), [update]);
  const clearFilters = useCallback(() => update(p => FILTER_NAMES.forEach(n => p.delete(n))), [update]);

  const setBots = useCallback(
    (mode: BotFilterMode, defaultMode: BotFilterMode = 'strict') =>
      update(p => {
        if (mode === defaultMode) p.delete('bots');
        else p.set('bots', mode);
      }),
    [update],
  );

  const query = useMemo(() => {
    const q: Record<string, string | number> = {
      startAt: range.startAt,
      endAt: range.endAt,
      unit: range.unit,
      timezone: TIMEZONE,
    };
    for (const f of filters) q[f.name] = f.operator === 'eq' ? f.value : `${f.operator}.${f.value}`;
    if (botsParam) q.bots = botsParam;
    return q;
  }, [range, filters, botsParam]);

  return { range, filters, botsParam, query, setRange, setOffset, setFilter, removeFilter, clearFilters, setBots };
}
