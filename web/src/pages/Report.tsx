import { Fragment, ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { canEdit, post, useApi, useBranding } from '../api';
import {
  DEFAULT_MODULES,
  MODULE_LABELS,
  ON_REQUEST,
  REPORT_MODULES,
  ReportConfig,
  ReportData,
  ReportDocument,
  ReportModule,
  cleanName,
  loadReportFonts,
  moduleHasData,
  periodLabel,
} from '../components/ReportDocument';
import { Empty, ErrorMessage, Loading } from '../components/ui';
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
// Settings panel
// ---------------------------------------------------------------------------

const CLOSING: ReportModule[] = ['glossary', 'checklist', 'thanks'];
const CONTENT = REPORT_MODULES.filter(m => !CLOSING.includes(m));

function Check({ checked, onChange, disabled, title, children }: { checked: boolean; onChange: () => void; disabled?: boolean; title?: string; children: ReactNode }) {
  return (
    <label className={disabled ? 'report-check off' : 'report-check'} title={title}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} />
      <span>{children}</span>
    </label>
  );
}

/** Saved when the field is left, so half-typed domains are never applied. */
function ExcludeField({ config, onSave }: { config: ReportConfig; onSave: (exclude: string[]) => void }) {
  const saved = config.exclude.join('\n');
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  return (
    <>
      <textarea
        rows={2}
        value={text}
        aria-label={t('Leave out visitors from these websites')}
        onChange={e => setText(e.target.value)}
        onBlur={() => text !== saved && onSave(text.split(/[\s,;]+/).filter(Boolean))}
        placeholder="example.com"
      />
      <small className="muted">
        {t('One domain per line, subdomains included.')} {t('Always left out: IP addresses and localhost.')}
        {config.own && ` ${t('Also {domain}, because this dashboard runs there.', { domain: config.own })}`}
      </small>
    </>
  );
}

/** Height left on the screen for the panel, so it scrolls on its own instead of the page. */
function usePanelRoom() {
  const ref = useRef<HTMLElement>(null);
  const [room, setRoom] = useState<number>();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (!window.matchMedia('(min-width: 1000px)').matches) return setRoom(undefined);
      const box = el.getBoundingClientRect();
      // Screen pixels per CSS pixel: the app itself is zoomed on large screens.
      const scale = box.width / parseFloat(getComputedStyle(el).width) || 1;
      setRoom(Math.max(320, Math.floor(window.innerHeight / scale - box.top / scale - 28)));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return [ref, room] as const;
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

  const preset = PRESETS.some(p => p.value === params.get('period')) ? params.get('period')! : 'yearToDate';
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

  const { data: loaded, error: configError } = useApi<ReportConfig>(`/websites/${websiteId}/report/config`);
  const [changed, setChanged] = useState<ReportConfig | null>(null);
  const config = changed ?? loaded;
  const modules = config?.modules ?? DEFAULT_MODULES;
  const extra = modules.filter(m => ON_REQUEST.includes(m)).join(',');
  const trendUnit = modules.includes('trend') ? config?.trendUnit : undefined;

  const [from, to] = range ?? ['', ''];
  const [cfrom, cto] = compare ?? ['', ''];
  const query = useMemo(() => {
    const q: Record<string, string | number> = { timezone: TIMEZONE };
    if (from && to) Object.assign(q, { startAt: startMs(from), endAt: endMs(to) });
    if (cfrom && cto) Object.assign(q, { compareStartAt: startMs(cfrom), compareEndAt: endMs(cto) });
    for (const f of filters) q[f.name] = f.operator === 'eq' ? f.value : `${f.operator}.${f.value}`;
    if (botsParam) q.bots = botsParam;
    if (extra) q.with = extra;
    if (trendUnit) q.trendUnit = trendUnit;
    return q;
  }, [from, to, cfrom, cto, filters, botsParam, extra, trendUnit]);

  const { data, loading, error, reload } = useApi<ReportData>(valid && config ? `/websites/${websiteId}/report` : null, query);
  const [saveError, setSaveError] = useState<Error | null>(null);

  const brand = useBranding();
  const creator =
    !brand || !config?.branded || (shareId && brand.hideOnShared)
      ? null
      : { name: data?.company || brand.name || (brand.logo ? null : 'rustytracking'), logo: brand.logo };

  // One after the other, so the last choice is also the one that stays.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const send = (next: ReportConfig) => {
    const sent = queue.current.then(() =>
      post<ReportConfig>(`/websites/${websiteId}/report/config`, {
        ...next,
        modules: next.modules ?? DEFAULT_MODULES,
        exclude: next.exclude.join(','),
      }),
    );
    queue.current = sent.catch(() => undefined);
    return sent;
  };
  /** Applies a choice at once. */
  const choose = (change: Partial<ReportConfig>) => {
    if (!config) return;
    const next = { ...config, ...change };
    setChanged(next);
    setSaveError(null);
    // Others can choose for their own print; only admins change the website's default.
    if (admin) send(next).catch(setSaveError);
  };
  const exclude = (list: string[]) => {
    if (!config) return;
    setSaveError(null);
    send({ ...config, exclude: list })
      .then(saved => {
        setChanged(now => ({ ...(now ?? config), exclude: saved.exclude }));
        reload();
      })
      .catch(setSaveError);
  };
  const [switched, setSwitched] = useState<{ module: ReportModule } | null>(null);
  const toggle = (m: ReportModule) => {
    choose({ modules: REPORT_MODULES.filter(x => (x === m ? !modules.includes(m) : modules.includes(x))) });
    setSwitched({ module: m });
  };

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

  const [fonts, setFonts] = useState(false);
  useEffect(() => {
    let live = true;
    loadReportFonts()
      .catch(() => undefined)
      .then(() => live && setFonts(true));
    return () => {
      live = false;
    };
  }, []);

  const ready = fonts && data && config && brand && favicon && range && valid && !error;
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

  const sheets = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const download = async () => {
    const report = sheets.current?.querySelector<HTMLElement>('.rp');
    if (!report || saving) return;
    setSaving(true);
    try {
      const { canWritePdf, saveFile, sheetsToPdf } = await import('../pdf');
      if (canWritePdf()) saveFile(await sheetsToPdf(report, fileName), `${fileName}.pdf`);
      else window.print();
    } catch (e) {
      // The print dialog can save a PDF as well.
      console.error(e);
      window.print();
    } finally {
      setSaving(false);
    }
  };

  const [panel, room] = usePanelRoom();
  const contact = data?.contact;
  const contactLine = contact && [contact.company, contact.name, contact.email, contact.website].filter(Boolean).join(' · ');
  const box = (m: ReportModule) => {
    // What the server only sends on request, and what needs no data, can always be chosen.
    const open = ON_REQUEST.includes(m) || !data || moduleHasData(data, m);
    return (
      <Check key={m} checked={open && modules.includes(m)} disabled={!open} title={open ? undefined : t('No data in this period')} onChange={() => toggle(m)}>
        {t(MODULE_LABELS[m])}
      </Check>
    );
  };

  return (
    <div className="page report-page">
      <style>{'@page { size: A4; margin: 0 }'}</style>
      <aside className="report-panel no-print" ref={panel} style={{ maxHeight: room }} aria-label={t('Report settings')}>
        <div className="report-options">
          <section>
            <label className="report-row">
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
              <RangeFields legend={t('Period')} range={range} onChange={r => update({ period: 'custom', from: r[0], to: r[1] })} />
            )}
            <label className="report-row">
              {t('Comparison')}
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
              <RangeFields legend={t('Comparison')} range={compare} onChange={r => update({ compare: 'custom', cfrom: r[0], cto: r[1] })} />
            )}
            <label className="report-row">
              {t('Language')}
              <select value={lang} disabled={!config} onChange={e => choose({ lang: e.target.value as Lang })}>
                {LANGS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </section>
          {config && (
            <>
              <section>
                <h2>{t('Contents')}</h2>
                {CONTENT.map(m =>
                  m === 'trend' ? (
                    <div key={m}>
                      <div className="report-with">
                        {box(m)}
                        {modules.includes(m) && (
                          <select value={config.trendUnit} aria-label={t('Breakdown')} onChange={e => choose({ trendUnit: e.target.value as 'month' | 'week' })}>
                            <option value="month">{t('monthly')}</option>
                            <option value="week">{t('weekly')}</option>
                          </select>
                        )}
                      </div>
                      {modules.includes(m) && !loading && data?.trend && !moduleHasData(data, m) && (
                        <small className="muted">
                          {t(config.trendUnit === 'month' ? 'Needs at least two months of data.' : 'Needs at least two weeks of data.')}
                        </small>
                      )}
                    </div>
                  ) : (
                    <Fragment key={m}>
                      {box(m)}
                      {m === 'places' && modules.includes(m) && !loading && data?.places && !moduleHasData(data, m) && (
                        <small className="muted">{t('No places in Germany, Austria or Switzerland are known in this period.')}</small>
                      )}
                    </Fragment>
                  ),
                )}
              </section>
              <section>
                <h2>{t('Closing')}</h2>
                {CLOSING.map(box)}
                {admin && data && modules.includes('thanks') && (
                  <small className="muted">
                    {contactLine || t('No contact entered yet.')}{' '}
                    <Link to="/settings/branding">{t(contactLine ? 'Change contact' : 'Enter contact')}</Link>
                  </small>
                )}
              </section>
              <section>
                <h2>{t('Appearance')}</h2>
                <Check checked={config.brandColors} onChange={() => choose({ brandColors: !config.brandColors })}>
                  {t('Colours from the favicon')}
                </Check>
                <Check checked={config.branded} onChange={() => choose({ branded: !config.branded })}>
                  {t('My name and logo')}
                </Check>
                <Check checked={config.cleanName} onChange={() => choose({ cleanName: !config.cleanName })}>
                  {t('Remove signs such as # before the name')}
                </Check>
              </section>
              {admin && (
                <section>
                  <h2>{t('Leave out visitors from')}</h2>
                  <ExcludeField config={config} onSave={exclude} />
                </section>
              )}
            </>
          )}
        </div>
        <button className="button primary" onClick={download} disabled={!ready || loading || saving}>
          {t(saving ? 'Creating PDF …' : 'Download PDF')}
        </button>
      </aside>
      <div className="report-main">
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
          <div ref={sheets} className={loading ? 'report-loading' : undefined}>
            <ReportDocument
              data={data}
              look={config.brandColors ? favicon : NO_BRAND}
              modules={modules}
              period={range}
              compare={comparable ? compare : null}
              creator={creator}
              name={name}
              lang={lang}
              switched={switched}
            />
          </div>
        )}
      </div>
    </div>
  );
}
