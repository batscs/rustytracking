import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { canEdit, post, useApi, useBranding } from '../api';
import {
  DEFAULT_MODULES,
  MODULE_LABELS,
  REPORT_MODULES,
  ReportConfig,
  ReportData,
  ReportDocument,
  ReportModule,
  cleanName,
  moduleHasData,
  periodLabel,
} from '../components/ReportDocument';
import { Empty, ErrorMessage, Loading, Modal } from '../components/ui';
import { TIMEZONE } from '../dates';
import { useDashboard } from '../hooks';
import { LANGS, Lang, getLang, t, withLang } from '../i18n';
import { NO_BRAND, ReportBrand, loadReportBrand } from '../reportBrand';

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

/** A day as YYYY-MM-DD in the browser's timezone. */
type Day = string;
type Range = [Day, Day];

const PRESETS: { value: string; label: string }[] = [
  { value: 'lastMonth', label: 'Last month' },
  { value: 'monthToDate', label: 'This month so far' },
  { value: 'last30', label: 'Last 30 days' },
  { value: 'yearToDate', label: 'This year so far' },
  { value: 'lastQuarter', label: 'Last quarter' },
  { value: 'lastYear', label: 'Last year' },
  { value: 'all', label: 'Since the beginning' },
  { value: 'custom', label: 'Custom' },
];
const COMPARE: { value: string; label: string }[] = [
  { value: 'none', label: 'No comparison' },
  { value: 'previous', label: 'Period before' },
  { value: 'year', label: 'Same period last year' },
  { value: 'custom', label: 'Custom' },
];
/** The server accepts at most five years. */
const MAX_DAYS = 5 * 365;

const pad = (n: number) => String(n).padStart(2, '0');
const day = (d: Date): Day => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (d: Day) => {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(y, m - 1, dd);
};
const startMs = (d: Day) => parse(d).getTime();
const endMs = (d: Day) => {
  const x = parse(d);
  return new Date(x.getFullYear(), x.getMonth(), x.getDate() + 1).getTime() - 1;
};
const validDay = (d: string | null): d is Day => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
const validRange = (a: string | null, b: string | null): Range | null => (validDay(a) && validDay(b) ? [a, b] : null);

function presetRange(preset: string, firstDay: Day | null, now = new Date()): Range | null {
  const y = now.getFullYear();
  const m = now.getMonth();
  const range = (a: Date, b: Date): Range => [day(a), day(b)];
  switch (preset) {
    case 'lastMonth':
      return range(new Date(y, m - 1, 1), new Date(y, m, 0));
    case 'monthToDate':
      return range(new Date(y, m, 1), now);
    case 'yearToDate':
      return range(new Date(y, 0, 1), now);
    case 'last30':
      return range(new Date(y, m, now.getDate() - 29), now);
    case 'lastQuarter': {
      const q = Math.floor(m / 3) * 3;
      return range(new Date(y, q - 3, 1), new Date(y, q, 0));
    }
    case 'lastYear':
      return range(new Date(y - 1, 0, 1), new Date(y - 1, 11, 31));
    case 'all': {
      if (!firstDay) return null;
      const oldest = day(new Date(y, m, now.getDate() - MAX_DAYS + 1));
      return [firstDay > oldest ? firstDay : oldest, day(now)];
    }
    default:
      return null;
  }
}

/** Moves a day by whole months, staying inside the target month (31 March − 1 → 28 February). */
function shiftMonths(d: Date, months: number): Date {
  const last = new Date(d.getFullYear(), d.getMonth() + months + 1, 0);
  const isMonthEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getDate() === 1;
  return isMonthEnd ? last : new Date(last.getFullYear(), last.getMonth(), Math.min(d.getDate(), last.getDate()));
}

function compareRange(mode: string, [from, to]: Range): Range | null {
  const [a, b] = [parse(from), parse(to)];
  if (mode === 'year') return [day(shiftMonths(a, -12)), day(shiftMonths(b, -12))];
  if (mode !== 'previous') return null;
  if (a.getDate() === 1) {
    // Calendar months compare with calendar months, however many days they have.
    const months = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() + 1;
    return [day(shiftMonths(a, -months)), day(shiftMonths(b, -months))];
  }
  const days = Math.round((b.getTime() - a.getTime()) / 86_400_000) + 1;
  return [
    day(new Date(a.getFullYear(), a.getMonth(), a.getDate() - days)),
    day(new Date(a.getFullYear(), a.getMonth(), a.getDate() - 1)),
  ];
}

function RangeFields({ legend, range, onChange }: { legend: string; range: Range; onChange: (r: Range) => void }) {
  return (
    <fieldset className="report-range">
      <legend>{legend}</legend>
      <input type="date" value={range[0]} onChange={e => e.target.value && onChange([e.target.value, range[1]])} />
      <span>–</span>
      <input type="date" value={range[1]} onChange={e => e.target.value && onChange([range[0], e.target.value])} />
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Settings of the website's report
// ---------------------------------------------------------------------------

function ReportSettings({ config, onSave, onClose }: { config: ReportConfig; onSave: (c: ReportConfig) => Promise<void>; onClose: () => void }) {
  const [colors, setColors] = useState(config.brandColors);
  const [exclude, setExclude] = useState(config.exclude.join('\n'));
  const [branded, setBranded] = useState(config.branded);
  const [clean, setClean] = useState(config.cleanName);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSave({ ...config, brandColors: colors, branded, cleanName: clean, exclude: exclude.split(/[\s,;]+/).filter(Boolean) });
      onClose();
    } catch (err) {
      setError(t((err as Error).message));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose}>
      <h2>{t('Report settings')}</h2>
      <form className="form" onSubmit={save}>
        <label className="inline-check">
          <input type="checkbox" checked={colors} onChange={e => setColors(e.target.checked)} />
          {t("Use the client's brand colours (from the favicon)")}
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={branded} onChange={e => setBranded(e.target.checked)} />
          {t('Show my name and logo in the report')}
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={clean} onChange={e => setClean(e.target.checked)} />
          {t('Remove sorting signs such as # in front of the name')}
        </label>
        <label>
          {t('Leave out visitors from these websites')}
          <textarea rows={3} value={exclude} onChange={e => setExclude(e.target.value)} placeholder="example.com" />
          <small className="muted">
            {t('One domain per line, subdomains included. Google figures are not affected.')}
            {config.own && ` ${t('{domain} is always left out because this dashboard runs there.', { domain: config.own })}`}
          </small>
        </label>
        {error && <div className="error-message">{error}</div>}
        <div className="report-settings-actions">
          <button type="button" className="button" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            {t('Save')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

/** Remounts per website, so nothing chosen for one client carries over to the next. */
export function Report() {
  const { websiteId = '' } = useParams();
  return <ReportPage key={websiteId} websiteId={websiteId} />;
}

function ReportPage({ websiteId }: { websiteId: string }) {
  const { shareId } = useParams();
  const { filters, botsParam } = useDashboard(websiteId);
  const [params, setParams] = useSearchParams();
  const admin = canEdit();

  const preset = PRESETS.some(p => p.value === params.get('period')) ? params.get('period')! : 'lastMonth';
  const { data: span, error: spanError } = useApi<{ startDate: string | null }>(preset === 'all' ? `/websites/${websiteId}/daterange` : null);
  const firstDay = span ? day(span.startDate ? new Date(span.startDate) : new Date()) : null;
  const range: Range | null =
    preset === 'custom'
      ? (validRange(params.get('from'), params.get('to')) ?? presetRange('lastMonth', null))
      : presetRange(preset, firstDay);

  const mode = COMPARE.some(c => c.value === params.get('compare')) ? params.get('compare')! : 'none';
  const compare: Range | null =
    range && (mode === 'custom' ? (validRange(params.get('cfrom'), params.get('cto')) ?? compareRange('previous', range)) : compareRange(mode, range));
  const valid = !!range && range[0] <= range[1] && (!compare || compare[0] <= compare[1]);

  const update = (next: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) p.set(k, v);
    if (p.get('period') !== 'custom') ['from', 'to'].forEach(k => p.delete(k));
    if (p.get('compare') !== 'custom') ['cfrom', 'cto'].forEach(k => p.delete(k));
    setParams(p, { replace: true });
  };

  const [from, to] = range ?? ['', ''];
  const [cfrom, cto] = compare ?? ['', ''];
  const query = useMemo(() => {
    const q: Record<string, string | number> = { timezone: TIMEZONE };
    if (from && to) Object.assign(q, { startAt: startMs(from), endAt: endMs(to) });
    if (cfrom && cto) Object.assign(q, { compareStartAt: startMs(cfrom), compareEndAt: endMs(cto) });
    for (const f of filters) q[f.name] = f.operator === 'eq' ? f.value : `${f.operator}.${f.value}`;
    if (botsParam) q.bots = botsParam;
    return q;
  }, [from, to, cfrom, cto, filters, botsParam]);

  const { data, loading, error, reload } = useApi<ReportData>(valid ? `/websites/${websiteId}/report` : null, query);
  const { data: loaded, error: configError } = useApi<ReportConfig>(`/websites/${websiteId}/report/config`);
  const [changed, setChanged] = useState<ReportConfig | null>(null);
  const config = changed ?? loaded;
  const modules = config?.modules ?? DEFAULT_MODULES;
  const [settings, setSettings] = useState(false);
  const [saveError, setSaveError] = useState<Error | null>(null);

  const brand = useBranding();
  const creator =
    !brand || !config?.branded || (shareId && brand.hideOnShared) ? null : { name: brand.name || (brand.logo ? null : 'rustytracking'), logo: brand.logo };

  const send = (next: ReportConfig) =>
    post<ReportConfig>(`/websites/${websiteId}/report/config`, {
      ...next,
      modules: next.modules ?? DEFAULT_MODULES,
      exclude: next.exclude.join(','),
    });
  const save = async (next: ReportConfig) => {
    const saved = await send(next);
    setChanged({ ...saved, own: next.own });
    if (saved.exclude.join() !== config?.exclude.join()) reload();
  };
  /** Applies a choice at once. */
  const choose = (change: Partial<ReportConfig>) => {
    if (!config) return;
    const next = { ...config, ...change };
    setChanged(next);
    setSaveError(null);
    // Others can choose for their own print; only admins change the website's default.
    if (admin) {
      send(next).catch(setSaveError);
    }
  };
  const toggle = (m: ReportModule) =>
    choose({ modules: REPORT_MODULES.filter(x => (x === m ? !modules.includes(m) : modules.includes(x))) });

  const [favicon, setFavicon] = useState<ReportBrand | null>(null);
  useEffect(() => {
    let live = true;
    loadReportBrand(websiteId)
      .catch(() => NO_BRAND)
      .then(b => live && setFavicon(b));
    return () => {
      live = false;
    };
  }, [websiteId]);

  const ready = data && config && brand && favicon && range && valid && !error;
  // A website that was not measured yet back then has nothing to compare with.
  const comparable = !!data && data.compareStats.visitors > 0;
  const lang: Lang = config?.lang || getLang();
  const name = data && config?.cleanName ? cleanName(data.website.name) : (data?.website.name ?? '');
  const fileName = ready ? withLang(lang, () => `${t('Website report')} ${name} ${periodLabel(...range)}`) : '';

  // The browser suggests the page title as the name of the PDF.
  useEffect(() => {
    if (!fileName) return;
    let title: string | null = null;
    const before = () => {
      title ??= document.title;
      document.title = fileName;
    };
    const after = () => {
      if (title !== null) document.title = title;
      title = null;
    };
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
      after();
    };
  }, [fileName]);

  return (
    <div className="page report-page">
      <style>{'@page { size: A4; margin: 0 }'}</style>
      <div className="report-controls no-print">
        <label>
          {t('Period')}
          <select
            value={preset}
            onChange={e => update({ period: e.target.value, ...(e.target.value === 'custom' && range ? { from: range[0], to: range[1] } : {}) })}
          >
            {PRESETS.map(p => (
              <option key={p.value} value={p.value}>
                {t(p.label)}
              </option>
            ))}
          </select>
        </label>
        {preset === 'custom' && range && (
          <RangeFields legend={t('From – to')} range={range} onChange={r => update({ period: 'custom', from: r[0], to: r[1] })} />
        )}
        <label>
          {t('Compared with')}
          <select
            value={mode}
            onChange={e => {
              const start = range && (compare ?? compareRange('previous', range));
              update({ compare: e.target.value, ...(e.target.value === 'custom' && start ? { cfrom: start[0], cto: start[1] } : {}) });
            }}
          >
            {COMPARE.map(c => (
              <option key={c.value} value={c.value}>
                {t(c.label)}
              </option>
            ))}
          </select>
        </label>
        {mode === 'custom' && compare && (
          <RangeFields legend={t('From – to')} range={compare} onChange={r => update({ compare: 'custom', cfrom: r[0], cto: r[1] })} />
        )}
        <label className="report-lang">
          {t('PDF language')}
          <select value={lang} disabled={!config} onChange={e => choose({ lang: e.target.value as Lang })}>
            {LANGS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="report-actions">
          {admin && (
            <button className="button" onClick={() => setSettings(true)} disabled={!config}>
              {t('Report settings')}
            </button>
          )}
          <button className="button primary" onClick={() => window.print()} disabled={!ready || loading}>
            {t('Download PDF')}
          </button>
        </div>
      </div>
      {ready && (
        <div className="report-sections no-print" role="group" aria-label={t('Contents')}>
          {REPORT_MODULES.map(m => {
            const filled = moduleHasData(data, m);
            return (
              <label key={m} className={filled ? '' : 'off'} title={filled ? undefined : t('No data in this period')}>
                <input type="checkbox" checked={filled && modules.includes(m)} disabled={!filled} onChange={() => toggle(m)} />
                {t(MODULE_LABELS[m])}
              </label>
            );
          })}
        </div>
      )}
      {range && !valid && <div className="error-message no-print">{t('A period must not end before it starts.')}</div>}
      <ErrorMessage error={error ?? configError ?? spanError ?? saveError} />
      {!ready && !error && !configError && !spanError && (valid || !range) && <Loading />}

      {ready && compare && !comparable && !loading && (
        <p className="muted no-print">{t('There are no visitors in the comparison period, so the report is shown without a comparison.')}</p>
      )}
      {ready && data.stats.visitors === 0 && (
        <div className="no-print">
          <Empty>{t('There were no visitors in this period.')}</Empty>
        </div>
      )}
      {ready && (
        <div className={loading ? 'report-loading' : undefined}>
          <ReportDocument
            data={data}
            look={config.brandColors ? favicon : NO_BRAND}
            modules={modules}
            period={range}
            compare={comparable ? compare : null}
            creator={creator}
            name={name}
            lang={lang}
          />
        </div>
      )}
      {settings && config && <ReportSettings config={config} onSave={save} onClose={() => setSettings(false)} />}
    </div>
  );
}
