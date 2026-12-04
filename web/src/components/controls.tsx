import { useEffect, useState } from 'react';
import { useApi } from '../api';
import { RANGE_OPTIONS, canGoForward } from '../dates';
import { ALL_WEBSITES, BotFilterMode, FILTER_FIELDS, OPERATORS, useDashboard } from '../hooks';
import { IconShield } from './Icons';
import { MetricLabel, formatNumber, useSubdivisions } from '../format';
import { locale, t } from '../i18n';
import { Dropdown } from './ui';

function toInputDate(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function DateRangePicker({ websiteId }: { websiteId: string }) {
  const { range, setRange, setOffset } = useDashboard(websiteId);
  const [custom, setCustom] = useState(false);
  const [from, setFrom] = useState(toInputDate(range.startAt));
  const [to, setTo] = useState(toInputDate(range.endAt));

  return (
    <div className="date-controls">
      <button className="icon-button bordered" onClick={() => setOffset(range.offset - 1)} disabled={range.value === 'all'} title={t('Previous')}>
        ‹
      </button>
      <button className="icon-button bordered" onClick={() => setOffset(range.offset + 1)} disabled={!canGoForward(range)} title={t('Next')}>
        ›
      </button>
      <Dropdown
        align="right"
        button={() => (
          <button className="button select">
            {range.label} <span className="caret">▾</span>
          </button>
        )}
      >
        {close =>
          custom ? (
            <div className="custom-range" onClick={e => e.stopPropagation()}>
              <label>
                {t('From')}
                <input type="date" value={from} onChange={e => setFrom(e.target.value)} />
              </label>
              <label>
                {t('To')}
                <input type="date" value={to} onChange={e => setTo(e.target.value)} />
              </label>
              <div className="row gap">
                <button className="button small" onClick={() => setCustom(false)}>
                  {t('Back')}
                </button>
                <button
                  className="button small primary"
                  onClick={() => {
                    const [fy, fm, fd] = from.split('-').map(Number);
                    const [ty, tm, td] = to.split('-').map(Number);
                    const s = new Date(fy, fm - 1, fd).getTime();
                    const e = new Date(ty, tm - 1, td, 23, 59, 59, 999).getTime();
                    if (s && e && s <= e) {
                      setRange(`range:${s}:${e}`);
                      setCustom(false);
                      close();
                    }
                  }}
                >
                  {t('Apply')}
                </button>
              </div>
            </div>
          ) : (
            <ul className="menu">
              {RANGE_OPTIONS.map(o => (
                <li key={o.value} className={o.divider ? 'divider-before' : ''}>
                  <button
                    className={range.value === o.value && range.offset === 0 ? 'selected' : ''}
                    onClick={() => {
                      setRange(o.value);
                      close();
                    }}
                  >
                    {t(o.label)}
                  </button>
                </li>
              ))}
              <li className="divider-before">
                <button onClick={() => setCustom(true)}>{t('Custom range…')}</button>
              </li>
            </ul>
          )
        }
      </Dropdown>
    </div>
  );
}

function FilterValueInput({
  websiteId,
  field,
  value,
  onChange,
}: {
  websiteId: string;
  field: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const { query } = useDashboard(websiteId);
  const [search, setSearch] = useState(value);
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search), 250);
    return () => clearTimeout(timer);
  }, [search]);
  useSubdivisions();
  // Suggestions come from one website; across all websites the value is typed freely.
  const { data } = useApi<{ value: string }[]>(websiteId === ALL_WEBSITES ? null : `/websites/${websiteId}/values`, {
    startAt: query.startAt,
    endAt: query.endAt,
    type: field,
    search: debounced,
  });
  return (
    <div className="filter-value">
      <input
        placeholder={t('Value')}
        value={search}
        onChange={e => {
          setSearch(e.target.value);
          onChange(e.target.value);
        }}
        autoFocus
      />
      {data && data.length > 0 && (
        <ul className="suggestions">
          {data.slice(0, 30).map(d => (
            <li key={d.value}>
              <button
                className={d.value === value ? 'selected' : ''}
                onClick={() => {
                  setSearch(d.value);
                  onChange(d.value);
                }}
              >
                <MetricLabel type={field} value={d.value} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function FilterButton({ websiteId }: { websiteId: string }) {
  const { setFilter } = useDashboard(websiteId);
  const [field, setField] = useState<string | null>(null);
  const [operator, setOperator] = useState('eq');
  const [value, setValue] = useState('');

  return (
    <Dropdown
      button={() => (
        <button className="button">
          <span aria-hidden>⏷</span> {t('Filter')}
        </button>
      )}
    >
      {close =>
        !field ? (
          <ul className="menu scroll">
            {FILTER_FIELDS.map(f => (
              <li key={f.name}>
                <button onClick={() => setField(f.name)}>{t(f.label)}</button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="filter-editor" onClick={e => e.stopPropagation()}>
            <div className="filter-editor-title">{t(FILTER_FIELDS.find(f => f.name === field)?.label ?? field)}</div>
            <select value={operator} onChange={e => setOperator(e.target.value)}>
              {OPERATORS.map(o => (
                <option key={o.value} value={o.value}>
                  {t(o.label)}
                </option>
              ))}
            </select>
            <FilterValueInput websiteId={websiteId} field={field} value={value} onChange={setValue} />
            <div className="row gap end">
              <button
                className="button small"
                onClick={() => {
                  setField(null);
                  setValue('');
                }}
              >
                {t('Back')}
              </button>
              <button
                className="button small primary"
                disabled={!value}
                onClick={() => {
                  setFilter(field, operator, value);
                  setField(null);
                  setValue('');
                  setOperator('eq');
                  close();
                }}
              >
                {t('Apply')}
              </button>
            </div>
          </div>
        )
      }
    </Dropdown>
  );
}

const BOT_MODES: { value: BotFilterMode; short: string; label: string; desc: string }[] = [
  {
    value: 'strict',
    short: 'Strict',
    label: 'Strict',
    desc: 'Shows only real visitors — hides automated traffic and brief visits without any interaction',
  },
  {
    value: 'balanced',
    short: 'Balanced',
    label: 'Balanced',
    desc: 'Hides clearly recognizable bots and automated mass requests',
  },
  {
    value: 'off',
    short: 'Off',
    label: 'Off (raw data)',
    desc: 'Shows all unfiltered visits including bots and automated checks',
  },
];

export function BotFilterButton({ websiteId, defaultMode = 'strict' }: { websiteId: string; defaultMode?: BotFilterMode }) {
  const { botsParam, setBots } = useDashboard(websiteId);
  const active: BotFilterMode = botsParam ?? defaultMode;
  const cur = BOT_MODES.find(m => m.value === active) ?? BOT_MODES[0];

  return (
    <Dropdown
      align="right"
      button={() => (
        <button
          className={`button bot-toggle${active !== 'off' ? ' active' : ''}`}
          title={t('Bot filter: {mode}', { mode: t(cur.label) })}
        >
          <IconShield /> {t('Bots')}: {t(cur.short)} <span className="caret">▾</span>
        </button>
      )}
    >
      {close => (
        <ul className="menu bot-menu">
          {BOT_MODES.map(m => (
            <li key={m.value}>
              <button
                className={active === m.value ? 'selected' : ''}
                onClick={() => {
                  setBots(m.value, defaultMode);
                  close();
                }}
              >
                <div className="bot-menu-head">
                  <b>{t(m.label)}</b>
                  {defaultMode === m.value && <span className="muted small">{t('Default')}</span>}
                </div>
                <div className="muted small bot-menu-desc">{t(m.desc)}</div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dropdown>
  );
}

export function FilterChips({ websiteId }: { websiteId: string }) {
  const { filters, removeFilter, clearFilters } = useDashboard(websiteId);
  if (!filters.length) return null;
  return (
    <div className="filter-chips">
      {filters.map(f => (
        <span className="chip" key={f.name}>
          <b>{t(FILTER_FIELDS.find(x => x.name === f.name)?.label ?? f.name)}</b>
          <span className="muted">{t(OPERATORS.find(o => o.value === f.operator)?.label ?? f.operator)}</span>
          <MetricLabel type={f.name} value={f.value} />
          <button className="chip-remove" onClick={() => removeFilter(f.name)} aria-label={t('Remove filter')}>
            ✕
          </button>
        </span>
      ))}
      {filters.length > 1 && (
        <button className="link-button" onClick={clearFilters}>
          {t('Clear all')}
        </button>
      )}
    </div>
  );
}

export function WebsiteControls({ websiteId, hideDate }: { websiteId: string; hideDate?: boolean }) {
  return (
    <div className="website-controls">
      <div className="row gap wrap">
        <FilterButton websiteId={websiteId} />
        <FilterChips websiteId={websiteId} />
      </div>
      {!hideDate && <DateRangePicker websiteId={websiteId} />}
    </div>
  );
}

/** Short weekday name, 0 = Sunday (7 Jan 2024 was a Sunday). */
const dayName = (d: number) => new Date(2024, 0, 7 + d).toLocaleDateString(locale(), { weekday: 'short' });

export function WeeklyTraffic({ websiteId }: { websiteId: string }) {
  const DAYS = Array.from({ length: 7 }, (_, d) => dayName(d));
  const { query } = useDashboard(websiteId);
  const { data } = useApi<number[][]>(`/websites/${websiteId}/sessions/weekly`, query);
  const max = Math.max(1, ...(data ?? []).flat());
  const hours = Array.from({ length: 24 }, (_, h) => h);
  // Show Monday first, like most of Europe.
  const order = [1, 2, 3, 4, 5, 6, 0];
  return (
    <div className="weekly">
      <div className="weekly-grid">
        <div className="weekly-col hours">
          <div className="weekly-head" />
          {hours.map(h => (
            <div key={h} className="weekly-hour">
              {h % 3 === 0 ? `${String(h).padStart(2, '0')}:00` : ''}
            </div>
          ))}
        </div>
        {order.map(d => (
          <div key={d} className="weekly-col">
            <div className="weekly-head">{DAYS[d]}</div>
            {hours.map(h => {
              const v = data?.[d]?.[h] ?? 0;
              const size = v ? 4 + 12 * Math.sqrt(v / max) : 0;
              return (
                <div key={h} className="weekly-cell" title={
                  v === 1
                    ? t('{day} {time} — 1 visitor', { day: DAYS[d], time: `${String(h).padStart(2, '0')}:00` })
                    : t('{day} {time} — {n} visitors', { day: DAYS[d], time: `${String(h).padStart(2, '0')}:00`, n: formatNumber(v) })
                }>
                  <span className="dot-bg" />
                  {v > 0 && <span className="dot" style={{ width: size, height: size }} />}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
