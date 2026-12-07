import { getLang, locale, t } from './i18n';

export type Unit = 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';

export type DateRange = {
  value: string;
  offset: number;
  startAt: number;
  endAt: number;
  unit: Unit;
  label: string;
};

export const TIMEZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

export const RANGE_OPTIONS: { value: string; label: string; divider?: boolean }[] = [
  { value: '0day', label: 'Today' },
  { value: '24hour', label: 'Last 24 hours' },
  { value: '0week', label: 'This week', divider: true },
  { value: '7day', label: 'Last 7 days' },
  { value: '0month', label: 'This month', divider: true },
  { value: '30day', label: 'Last 30 days' },
  { value: '90day', label: 'Last 90 days' },
  { value: '0year', label: 'This year', divider: true },
  { value: '6month', label: 'Last 6 months' },
  { value: '12month', label: 'Last 12 months' },
  { value: 'all', label: 'All time', divider: true },
];

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
const addMonths = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth() + n, 1);

export function unitForSpan(ms: number): Unit {
  const hours = ms / 3_600_000;
  if (hours <= 1.01) return 'minute';
  if (hours <= 48) return 'hour';
  if (hours <= 24 * 92) return 'day';
  if (hours <= 24 * 250) return 'week';
  return 'month';
}

const fmtDay = (d: Date) => d.toLocaleDateString(locale(), { month: 'short', day: 'numeric', year: 'numeric' });

export function parseRange(value: string, offset = 0, allTime?: { startDate?: string | null; endDate?: string | null }): DateRange {
  const now = new Date();
  const option = RANGE_OPTIONS.find(o => o.value === value)?.label;
  const label = option ? t(option) : '';

  if (value.startsWith('range:')) {
    const [, s, e] = value.split(':');
    const start = Number(s);
    const end = Number(e);
    const span = end - start + 1;
    const startAt = start + offset * span;
    const endAt = end + offset * span;
    return { value, offset, startAt, endAt, unit: unitForSpan(endAt - startAt), label: `${fmtDay(new Date(startAt))} – ${fmtDay(new Date(endAt))}` };
  }

  if (value === 'all') {
    const start = allTime?.startDate ? startOfDay(new Date(allTime.startDate)) : startOfDay(addDays(now, -29));
    const end = now;
    return { value, offset: 0, startAt: start.getTime(), endAt: end.getTime(), unit: unitForSpan(end.getTime() - start.getTime()), label };
  }

  const m = value.match(/^(\d+)(hour|day|week|month|year)$/);
  if (!m) return parseRange('24hour');
  const num = Number(m[1]);
  const kind = m[2];

  let start: Date;
  let end: Date;
  let unit: Unit;

  if (num === 0) {
    // Calendar period ("this day/week/month/year"), shifted by offset.
    switch (kind) {
      case 'day':
        start = startOfDay(addDays(now, offset));
        end = endOfDay(start);
        unit = 'hour';
        break;
      case 'week': {
        // German weeks start on Monday.
        const back = getLang() === 'de' ? (now.getDay() + 6) % 7 : now.getDay();
        const s = startOfDay(addDays(now, -back + offset * 7));
        start = s;
        end = endOfDay(addDays(s, 6));
        unit = 'day';
        break;
      }
      case 'month':
        start = addMonths(new Date(now.getFullYear(), now.getMonth(), 1), offset);
        end = new Date(start.getFullYear(), start.getMonth() + 1, 0, 23, 59, 59, 999);
        unit = 'day';
        break;
      default:
        start = new Date(now.getFullYear() + offset, 0, 1);
        end = new Date(start.getFullYear(), 11, 31, 23, 59, 59, 999);
        unit = 'month';
    }
  } else {
    switch (kind) {
      case 'hour':
        end = new Date(now.getTime() + offset * num * 3_600_000);
        start = new Date(end.getTime() - num * 3_600_000 + 1);
        // Align to whole hours so buckets are complete.
        start = new Date(start.getFullYear(), start.getMonth(), start.getDate(), start.getHours() + 1);
        unit = 'hour';
        break;
      case 'day':
        end = endOfDay(addDays(now, offset * num));
        start = startOfDay(addDays(end, -(num - 1)));
        unit = num > 250 ? 'month' : num > 92 ? 'week' : 'day';
        break;
      default: {
        // N months
        const months = kind === 'year' ? num * 12 : num;
        const base = addMonths(new Date(now.getFullYear(), now.getMonth(), 1), offset * months);
        start = addMonths(base, -(months - 1));
        end = new Date(base.getFullYear(), base.getMonth() + 1, 0, 23, 59, 59, 999);
        // Up to ~8 months, weekly bars read better than a handful of fat monthly ones.
        unit = months >= 4 && months <= 8 ? 'week' : 'month';
      }
    }
  }

  let text = label;
  if (offset !== 0) {
    text = unit === 'hour' && kind === 'day' ? fmtDay(start) : `${fmtDay(start)} – ${fmtDay(end)}`;
  }
  return { value, offset, startAt: start.getTime(), endAt: Math.min(end.getTime(), end.getTime()), unit, label: text };
}

export function canGoForward(range: DateRange) {
  return range.endAt < Date.now() && range.value !== 'all';
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Server bucket label for a local date, e.g. `2026-11-30T14:00:00Z` (local wall clock). */
export function bucketLabel(d: Date, unit: Unit) {
  const y = d.getFullYear();
  const mo = pad(d.getMonth() + 1);
  const da = pad(d.getDate());
  switch (unit) {
    case 'minute':
      return `${y}-${mo}-${da}T${pad(d.getHours())}:${pad(d.getMinutes())}:00Z`;
    case 'hour':
      return `${y}-${mo}-${da}T${pad(d.getHours())}:00:00Z`;
    case 'day':
      return `${y}-${mo}-${da}T00:00:00Z`;
    case 'week': {
      const m = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
      return `${m.getFullYear()}-${pad(m.getMonth() + 1)}-${pad(m.getDate())}T00:00:00Z`;
    }
    case 'month':
      return `${y}-${mo}-01T00:00:00Z`;
    default:
      return `${y}-01-01T00:00:00Z`;
  }
}

export function labelToDate(label: string) {
  const m = label.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return new Date(label);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

/** All bucket labels between start and end for the given unit. */
export function buckets(startAt: number, endAt: number, unit: Unit): string[] {
  const out: string[] = [];
  const s = new Date(startAt);
  let d: Date;
  switch (unit) {
    case 'minute':
      d = new Date(s.getFullYear(), s.getMonth(), s.getDate(), s.getHours(), s.getMinutes());
      break;
    case 'hour':
      d = new Date(s.getFullYear(), s.getMonth(), s.getDate(), s.getHours());
      break;
    case 'day':
      d = startOfDay(s);
      break;
    case 'week':
      d = new Date(s.getFullYear(), s.getMonth(), s.getDate() - ((s.getDay() + 6) % 7));
      break;
    case 'month':
      d = new Date(s.getFullYear(), s.getMonth(), 1);
      break;
    default:
      d = new Date(s.getFullYear(), 0, 1);
  }
  let guard = 0;
  while (d.getTime() <= endAt && guard++ < 2000) {
    out.push(bucketLabel(d, unit));
    switch (unit) {
      case 'minute':
        d = new Date(d.getTime() + 60_000);
        break;
      case 'hour':
        d = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1);
        break;
      case 'day':
        d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
        break;
      case 'week':
        d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7);
        break;
      case 'month':
        d = new Date(d.getFullYear(), d.getMonth() + 1, 1);
        break;
      default:
        d = new Date(d.getFullYear() + 1, 0, 1);
    }
  }
  return out;
}

export function formatBucket(label: string, unit: Unit, long = false) {
  const d = labelToDate(label);
  switch (unit) {
    case 'minute':
    case 'hour':
      return long
        ? d.toLocaleString(locale(), { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
        : d.toLocaleTimeString(locale(), { hour: 'numeric', minute: unit === 'minute' ? '2-digit' : undefined });
    case 'week':
      return long
        ? t('Week of {date}', { date: d.toLocaleDateString(locale(), { month: 'long', day: 'numeric', year: 'numeric' }) })
        : d.toLocaleDateString(locale(), { month: 'short', day: 'numeric' });
    case 'day':
      return long
        ? d.toLocaleDateString(locale(), { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
        : d.toLocaleDateString(locale(), { month: 'short', day: 'numeric' });
    case 'month':
      return d.toLocaleDateString(locale(), { month: long ? 'long' : 'short', year: 'numeric' });
    default:
      return String(d.getFullYear());
  }
}

export function timeAgo(iso: string) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  if (diff < 60) return rtf.format(-Math.round(diff), 'second');
  if (diff < 3600) return rtf.format(-Math.round(diff / 60), 'minute');
  if (diff < 86400) return rtf.format(-Math.round(diff / 3600), 'hour');
  if (diff < 86400 * 30) return rtf.format(-Math.round(diff / 86400), 'day');
  if (diff < 86400 * 365) return rtf.format(-Math.round(diff / (86400 * 30)), 'month');
  return rtf.format(-Math.round(diff / (86400 * 365)), 'year');
}
