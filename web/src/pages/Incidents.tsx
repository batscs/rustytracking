import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { del, getStoredUser, post, useApi } from '../api';
import { DowntimeChart } from '../components/charts';
import { DateRangePicker } from '../components/controls';
import { MetricsBar } from '../components/metrics';
import { Empty, ErrorMessage, Loading, Modal } from '../components/ui';
import { formatLongNumber } from '../format';
import { ALL_WEBSITES, useDashboard } from '../hooks';
import { locale, t } from '../i18n';
import { CategoryBadge, fmtDuration } from './Monitoring';

export type Category = { id: number; name: string; color: string; planned: boolean; incidents: number };
type Incident = {
  id: number;
  websiteId: string;
  websiteName: string;
  start: string;
  end: string | null;
  durationMs: number;
  reason: string | null;
  note: string | null;
  categoryId: number | null;
  manual: boolean;
};
type IncidentData = { incidents: Incident[]; categories: Category[]; websites: { id: string; name: string; uptimeOn: boolean }[] };

const NONE = 'none';
const NONE_COLOR = '#9a948c';

/** `yyyy-mm-ddThh:mm` in local time, for <input type="datetime-local">. */
function toLocalInput(ms: number) {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const fromLocalInput = (v: string) => (v ? new Date(v).getTime() : null);

const fmtDate = (iso: string) => new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });

export function Incidents() {
  const { range } = useDashboard(ALL_WEBSITES);
  const [params, setParams] = useSearchParams();
  const site = params.get('website') ?? '';
  const [catFilter, setCatFilter] = useState<string>('all');
  const { data, loading, error, reload } = useApi<IncidentData>('/incidents', {
    startAt: range.startAt,
    endAt: range.endAt,
    websiteId: site,
  });
  const admin = !!getStoredUser()?.isAdmin;
  const [editing, setEditing] = useState<Incident | 'new' | null>(null);

  const cats = useMemo(() => new Map((data?.categories ?? []).map(c => [c.id, c])), [data]);
  const planned = (i: Incident) => !!(i.categoryId && cats.get(i.categoryId)?.planned);
  const now = Date.now();
  const end = Math.min(range.endAt, now);
  /** Downtime of an incident inside the selected range. */
  const within = (i: Incident) =>
    Math.max(0, Math.min(i.end ? new Date(i.end).getTime() : now, end) - Math.max(new Date(i.start).getTime(), range.startAt));

  const stats = useMemo(() => {
    const list = data?.incidents ?? [];
    let unplanned = 0;
    let expected = 0;
    for (const i of list) (planned(i) ? (expected += within(i)) : (unplanned += within(i)));
    return {
      count: list.length,
      unplannedCount: list.filter(i => !planned(i)).length,
      unplanned,
      expected,
      open: list.filter(i => !i.end).length,
      uncategorized: list.filter(i => !i.categoryId).length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, cats, range.startAt, end]);

  const groups = useMemo(
    () => [
      ...(data?.categories ?? []).map(c => ({ key: String(c.id), label: t(c.name), color: c.color })),
      { key: NONE, label: t('Uncategorized'), color: NONE_COLOR },
    ],
    [data],
  );
  const spans = useMemo(
    () =>
      (data?.incidents ?? []).map(i => ({
        group: i.categoryId ? String(i.categoryId) : NONE,
        start: new Date(i.start).getTime(),
        end: i.end ? new Date(i.end).getTime() : now,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data],
  );

  const bySite = useMemo(() => {
    const m = new Map<string, { id: string; name: string; count: number; downtime: number; unplanned: number }>();
    for (const i of data?.incidents ?? []) {
      const r = m.get(i.websiteId) ?? { id: i.websiteId, name: i.websiteName, count: 0, downtime: 0, unplanned: 0 };
      r.count++;
      r.downtime += within(i);
      if (!planned(i)) r.unplanned += within(i);
      m.set(i.websiteId, r);
    }
    return [...m.values()].sort((a, b) => b.unplanned - a.unplanned || b.downtime - a.downtime);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, cats, range.startAt, end]);

  const byCategory = useMemo(() => {
    const rows = groups.map(g => ({ ...g, count: 0, downtime: 0 }));
    for (const i of data?.incidents ?? []) {
      const r = rows.find(g => g.key === (i.categoryId ? String(i.categoryId) : NONE));
      if (r) {
        r.count++;
        r.downtime += within(i);
      }
    }
    return rows.filter(r => r.count > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, groups, range.startAt, end]);

  const shown = (data?.incidents ?? []).filter(i =>
    catFilter === 'all' ? true : catFilter === NONE ? !i.categoryId : String(i.categoryId) === catFilter,
  );

  return (
    <div className="page incidents">
      <div className="page-header">
        <h1>{t('Incidents')}</h1>
        <span className="muted">{t('Outages found by uptime monitoring and entries made by hand')}</span>
        <div className="header-controls">
          <select
            className="select-compact"
            value={site}
            onChange={e =>
              setParams(
                p => {
                  if (e.target.value) p.set('website', e.target.value);
                  else p.delete('website');
                  return p;
                },
                { replace: true },
              )
            }
          >
            <option value="">{t('All websites')}</option>
            {data?.websites.map(w => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          <DateRangePicker websiteId={ALL_WEBSITES} />
          {admin && (
            <button className="button primary" onClick={() => setEditing('new')}>
              {t('Add entry')}
            </button>
          )}
        </div>
      </div>

      <ErrorMessage error={error} />
      <MetricsBar
        loading={loading}
        metrics={
          data
            ? [
                { label: t('Incidents'), value: stats.count },
                { label: t('Unplanned downtime'), value: stats.unplanned, format: n => (n ? fmtDuration(n) : '–') },
                { label: t('Expected downtime'), value: stats.expected, format: n => (n ? fmtDuration(n) : '–') },
                { label: t('Ongoing'), value: stats.open },
                { label: t('Uncategorized'), value: stats.uncategorized },
              ]
            : null
        }
      />

      <section className="panel">
        <h2 className="panel-title">{t('Downtime over time')}</h2>
        {data && data.incidents.length === 0 ? (
          <Empty>{t('No incidents in this period.')}</Empty>
        ) : (
          <DowntimeChart spans={spans} groups={groups} startAt={range.startAt} endAt={range.endAt} unit={range.unit} />
        )}
      </section>

      {data && data.incidents.length > 0 && (
        <div className="grid two">
          <section className="panel">
            <h2 className="panel-title">{t('By website')}</h2>
            <div className="incident-summary">
              <div className="incident-summary-row head">
                <span>{t('Website')}</span>
                <span>{t('Incidents')}</span>
                <span>{t('Unplanned')}</span>
                <span>{t('Total')}</span>
              </div>
              {bySite.map(r => (
                <Link key={r.id} to={`/websites/${r.id}/uptime?${params.toString()}`} className="incident-summary-row">
                  <span className="ellipsis">{r.name}</span>
                  <span className="num">{formatLongNumber(r.count)}</span>
                  <span className={`num${r.unplanned ? ' bad' : ''}`}>{r.unplanned ? fmtDuration(r.unplanned) : '–'}</span>
                  <span className="num muted">{r.downtime ? fmtDuration(r.downtime) : '–'}</span>
                </Link>
              ))}
            </div>
          </section>
          <section className="panel">
            <h2 className="panel-title">{t('By category')}</h2>
            <div className="incident-summary">
              <div className="incident-summary-row head three">
                <span>{t('Category')}</span>
                <span>{t('Incidents')}</span>
                <span>{t('Downtime')}</span>
              </div>
              {byCategory.map(r => (
                <button key={r.key} className="incident-summary-row three" onClick={() => setCatFilter(r.key)}>
                  <span>
                    <CategoryBadge name={r.key === NONE ? 'Uncategorized' : r.label} color={r.color} />
                  </span>
                  <span className="num">{formatLongNumber(r.count)}</span>
                  <span className="num">{r.downtime ? fmtDuration(r.downtime) : '–'}</span>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">{t('All incidents')}</h2>
          <div className="category-filter">
            <button className={`chip${catFilter === 'all' ? ' active' : ''}`} onClick={() => setCatFilter('all')}>
              {t('All')}
            </button>
            {groups.map(g => (
              <button
                key={g.key}
                className={`chip${catFilter === g.key ? ' active' : ''}`}
                style={{ ['--cat' as string]: g.color }}
                onClick={() => setCatFilter(g.key)}
              >
                <i className="chip-dot" />
                {g.label}
              </button>
            ))}
          </div>
        </div>
        {!data && loading ? (
          <Loading />
        ) : shown.length === 0 ? (
          <Empty>{t('No incidents in this period.')}</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table incident-table">
              <thead>
                <tr>
                  <th>{t('Website')}</th>
                  <th>{t('Started')}</th>
                  <th>{t('Duration')}</th>
                  <th>{t('Category')}</th>
                  <th>{t('Reason')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(i => {
                  const c = i.categoryId ? cats.get(i.categoryId) : undefined;
                  return (
                    <tr
                      key={i.id}
                      className={admin ? 'clickable' : undefined}
                      onClick={admin ? () => setEditing(i) : undefined}
                      style={{ ['--cat' as string]: c?.color ?? NONE_COLOR }}
                    >
                      <td className="incident-site">{i.websiteName}</td>
                      <td className="nowrap">{fmtDate(i.start)}</td>
                      <td className="nowrap">
                        {i.end ? (
                          fmtDuration(i.durationMs)
                        ) : (
                          <span className="status-pill down small">
                            <span className="dot" /> {t('ongoing')}
                          </span>
                        )}
                      </td>
                      <td>{c ? <CategoryBadge {...c} /> : <span className="muted">{admin ? t('Assign…') : '–'}</span>}</td>
                      <td className="muted">
                        {i.manual ? t('Entered by hand') : i.reason && t(i.reason)}
                        {i.note && <div className="incident-note">{i.note}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {admin && (
          <p className="muted small">
            {t('Click an incident to assign a category and add a note.')}{' '}
            <Link to="/settings/incidents">{t('Manage categories')}</Link>
          </p>
        )}
      </section>

      {editing && data && (
        <IncidentEditor
          incident={editing === 'new' ? null : editing}
          categories={data.categories}
          websites={data.websites}
          defaultSite={site}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function IncidentEditor({
  incident,
  categories,
  websites,
  defaultSite,
  onClose,
  onSaved,
}: {
  incident: Incident | null;
  categories: Category[];
  websites: IncidentData['websites'];
  defaultSite: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const manual = !incident || incident.manual;
  const [website, setWebsite] = useState(incident?.websiteId ?? defaultSite ?? websites[0]?.id ?? '');
  const [category, setCategory] = useState<string>(incident?.categoryId ? String(incident.categoryId) : incident ? '' : String(categories[0]?.id ?? ''));
  const [note, setNote] = useState(incident?.note ?? '');
  const [start, setStart] = useState(toLocalInput(incident ? new Date(incident.start).getTime() : Date.now()));
  const [end, setEnd] = useState(incident?.end ? toLocalInput(new Date(incident.end).getTime()) : incident ? '' : toLocalInput(Date.now() + 3_600_000));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setErr(null);
    setBusy(true);
    const body: Record<string, unknown> = { categoryId: category ? Number(category) : null, note };
    if (manual) {
      body.start = fromLocalInput(start);
      body.end = fromLocalInput(end);
    }
    try {
      if (incident) await post(`/incidents/${incident.id}`, body);
      else await post('/incidents', { ...body, websiteId: website });
      onSaved();
    } catch (e) {
      setErr(t((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!incident || !confirm(t('Delete this incident? This cannot be undone.'))) return;
    await del(`/incidents/${incident.id}`);
    onSaved();
  };

  return (
    <Modal onClose={onClose}>
      <h2>{incident ? t('Edit incident') : t('Add entry')}</h2>
      {!incident && (
        <p className="muted small">{t('For example a maintenance window or an outage the monitor did not catch. It can also lie in the future.')}</p>
      )}
      <div className="form incident-form">
        {incident ? (
          <div className="incident-meta">
            <b>{incident.websiteName}</b>
            <span className="muted">
              {incident.manual ? t('Entered by hand') : incident.reason ? t(incident.reason) : t('Found by uptime monitoring')}
            </span>
          </div>
        ) : (
          <label>
            {t('Website')}
            <select value={website} onChange={e => setWebsite(e.target.value)}>
              {websites.map(w => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t('Category')}
          <select value={category} onChange={e => setCategory(e.target.value)}>
            <option value="">{t('Uncategorized')}</option>
            {categories.map(c => (
              <option key={c.id} value={c.id}>
                {t(c.name)}
                {c.planned ? ` · ${t('expected')}` : ''}
              </option>
            ))}
          </select>
        </label>
        {manual ? (
          <div className="row gap">
            <label className="grow">
              {t('Start')}
              <input type="datetime-local" value={start} onChange={e => setStart(e.target.value)} />
            </label>
            <label className="grow">
              {t('End')}
              <input type="datetime-local" value={end} onChange={e => setEnd(e.target.value)} />
            </label>
          </div>
        ) : (
          <div className="incident-meta">
            <span>
              {fmtDate(incident!.start)} – {incident!.end ? fmtDate(incident!.end) : t('ongoing')}
            </span>
            <span className="muted small">{t('Times measured by the monitor cannot be changed.')}</span>
          </div>
        )}
        {manual && <p className="muted small">{t('Leave the end empty while it is still going on.')}</p>}
        <label>
          {t('Note')}
          <textarea
            rows={3}
            value={note}
            maxLength={2000}
            placeholder={t('e.g. security updates of the server, hosting provider outage …')}
            onChange={e => setNote(e.target.value)}
          />
        </label>
        <p className="muted small">{t('The note stays internal; public dashboards only show the category.')}</p>
        {err && <div className="error-message">{err}</div>}
        <div className="row gap modal-actions">
          {incident && (
            <button className="button danger" onClick={remove}>
              {t('Delete')}
            </button>
          )}
          <span className="grow" />
          <button className="button" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button className="button primary" onClick={save} disabled={busy || (!incident && !website)}>
            {t('Save')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
