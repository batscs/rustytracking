import { ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate, useParams, useLocation } from 'react-router-dom';
import { del, getStoredUser, isShared, useApi } from '../api';
import { WeeklyTraffic } from '../components/controls';
import { MetricsBar } from '../components/metrics';
import { Avatar, Empty, ErrorMessage, Loading, Modal, Tabs } from '../components/ui';
import {
  Flag,
  browserLabel,
  countryName,
  deviceLabel,
  formatNumber,
  formatShortTime,
  languageName,
  osIcon,
  osLabel,
  regionName,
  useSubdivisions,
} from '../format';
import { timeAgo } from '../dates';
import { useDashboard } from '../hooks';
import { locale, t } from '../i18n';
import { DEFAULT_SHARE_PAGES } from './Sharing';
import type { Website } from './Websites';

type SessionRow = {
  id: string;
  browser: string | null;
  os: string | null;
  device: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  distinctId: string | null;
  firstAt: string;
  lastAt: string;
  visits: number;
  views: number;
  events: number;
};

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function coarseDayLabel(d: Date, long = false): string {
  const now = new Date();
  if (sameDay(d, now)) return t('Today');
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(d, yesterday)) return t('Yesterday');
  return long
    ? d.toLocaleDateString(locale(), { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
    : d.toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
}

function coarseDayPart(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const h = d.getUTCHours();
  return h < 6 ? t('Night') : h < 12 ? t('Morning') : h < 18 ? t('Afternoon') : t('Evening');
}

/** Formats a coarse UTC-bucket ISO timestamp as Today/Yesterday/date + broad time of day (for privacy mode). */
function formatCoarseTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${coarseDayLabel(d)}, ${coarseDayPart(iso).toLowerCase()}`;
}

export function Sessions() {
  const { websiteId = '', sessionId, shareId } = useParams();
  const sessionsBase = shareId ? `/dashboard/${shareId}/${websiteId}/sessions` : `/websites/${websiteId}/sessions`;
  const { query } = useDashboard(websiteId);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const navigate = useNavigate();
  const location = useLocation();
  useSubdivisions();

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const { data: stats, reload: reloadStats } = useApi(`/websites/${websiteId}/sessions/stats`, query);
  const { data, loading, error, reload } = useApi<{ data: SessionRow[]; count: number; pageSize: number; privacy?: boolean }>(
    `/websites/${websiteId}/sessions`,
    { ...query, page, pageSize: 25, search: debounced },
  );

  const metrics = useMemo(
    () =>
      stats
        ? [
            { label: t('Visitors'), value: stats.visitors.value },
            { label: t('Visits'), value: stats.visits.value },
            { label: t('Views'), value: stats.pageviews.value },
            { label: t('Events'), value: stats.events.value },
            { label: t('Countries'), value: stats.countries.value },
          ]
        : null,
    [stats],
  );
  const pages = data ? Math.max(1, Math.ceil(data.count / data.pageSize)) : 1;

  return (
    <div className="page">
      <MetricsBar metrics={metrics} />
      <div className="grid two-one">
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">{t('Sessions')}</h2>
            <input className="search-input" placeholder={t('Search')} value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <ErrorMessage error={error} />
          {!data && loading && <Loading />}
          {data && data.data.length === 0 && <Empty />}
          {data && data.data.length > 0 && (
            <div className="table-wrap">
              <table className="table sessions-table">
                <thead>
                  <tr>
                    <th>{t('Session')}</th>
                    <th className="num">{t('Visits')}</th>
                    <th className="num">{t('Views')}</th>
                    <th className="num">{t('Events')}</th>
                    <th>{t('Location')}</th>
                    <th>{t('Environment')}</th>
                    <th>{t('Last seen')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.data.map(s => (
                    <tr key={s.id} className="clickable" onClick={() => navigate(`${sessionsBase}/${s.id}${location.search}`)}>
                      <td>
                        <span className="session-cell">
                          <Avatar seed={s.id} size={28} />
                          <span className="mono small">{(!data.privacy && s.distinctId) || s.id.slice(0, 8)}</span>
                        </span>
                      </td>
                      <td className="num">{formatNumber(s.visits)}</td>
                      <td className="num">{formatNumber(s.views)}</td>
                      <td className="num">{formatNumber(s.events)}</td>
                      <td>
                        <span className="metric-label">
                          <Flag code={s.country} />
                          {s.city || countryName(s.country)}
                        </span>
                      </td>
                      <td>
                        <span className="env-icons">
                          {!data.privacy && <img src={`/images/browser/${s.browser || 'unknown'}.png`} alt="" title={browserLabel(s.browser)} />}
                          {!data.privacy && <img src={`/images/os/${osIcon(s.os || 'unknown')}.png`} alt="" title={osLabel(s.os)} />}
                          <img src={`/images/device/${s.device || 'unknown'}.png`} alt="" title={deviceLabel(s.device)} />
                        </span>
                      </td>
                      <td className="muted nowrap">{data.privacy ? formatCoarseTime(s.lastAt) : timeAgo(s.lastAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 && (
            <div className="pager">
              <button className="button small" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>
                ‹ {t('Prev')}
              </button>
              <span className="muted small">
                {t('Page {page} of {pages}', { page, pages })} · {t('{n} sessions', { n: formatNumber(data?.count ?? 0) })}
              </span>
              <button className="button small" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>
                {t('Next')} ›
              </button>
            </div>
          )}
        </section>
        <section className="panel">
          <h2 className="panel-title">{t('Weekly traffic')}</h2>
          <WeeklyTraffic websiteId={websiteId} />
        </section>
      </div>
      {sessionId && (
        <SessionModal
          websiteId={websiteId}
          sessionId={sessionId}
          onClose={() => navigate(`${sessionsBase}${location.search}`)}
          onDeleted={() => {
            navigate(`${sessionsBase}${location.search}`);
            // Deletion runs in the writer thread; give it a moment before refreshing.
            setTimeout(() => {
              reload();
              reloadStats();
            }, 400);
          }}
        />
      )}
    </div>
  );
}

type Activity = {
  createdAt: string;
  urlPath: string;
  urlQuery: string | null;
  eventId: string;
  eventType: number;
  eventName: string | null;
  visitId: string;
  hasData: boolean;
  pageTitle: string | null;
  referrerDomain: string | null;
};

function EventDataView({ websiteId, eventId }: { websiteId: string; eventId: string }) {
  const { data } = useApi<{ dataKey: string; stringValue: string | null }[]>(`/websites/${websiteId}/event-data/${eventId}`);
  if (!data) return <Loading />;
  return (
    <div className="event-data">
      {data.map(d => (
        <div key={d.dataKey} className="event-data-row">
          <span className="muted">{d.dataKey}</span>
          <span className="mono">{d.stringValue}</span>
        </div>
      ))}
    </div>
  );
}

function ActivityList({ websiteId, sessionId, privacy }: { websiteId: string; sessionId: string; privacy?: boolean }) {
  // Fixed once per mount; a fresh Date.now() on every render would refetch endlessly.
  const [endAt] = useState(() => Date.now());
  const { data, loading } = useApi<Activity[]>(`/websites/${websiteId}/sessions/${sessionId}/activity`, {
    startAt: 0,
    endAt,
  });
  const [open, setOpen] = useState<string | null>(null);
  if (!data && loading) return <Loading />;
  if (!data?.length) return <Empty />;

  let lastDay = '';
  let lastVisit = '';
  return (
    <div className="activity">
      {data.map(a => {
        const d = new Date(a.createdAt);
        const day = privacy
          ? coarseDayLabel(d, true)
          : d.toLocaleDateString(locale(), { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
        const showDay = day !== lastDay;
        const newVisit = a.visitId !== lastVisit && lastVisit !== '';
        lastDay = day;
        lastVisit = a.visitId;
        return (
          <div key={a.eventId}>
            {showDay && <h3 className="activity-day">{day}</h3>}
            {newVisit && !showDay && <div className="activity-visit-sep" />}
            <div className="activity-row">
              <span className={`activity-dot ${a.eventType === 2 ? 'event' : ''}`} />
              <span className="activity-time">{privacy ? coarseDayPart(a.createdAt) : d.toLocaleTimeString(locale())}</span>
              {a.eventType === 2 ? (
                <span>
                  <span className="muted">{t('Triggered event')}</span> <b>{a.eventName}</b>
                  {a.hasData && (
                    <button className="link-button small" onClick={() => setOpen(open === a.eventId ? null : a.eventId)}>
                      {open === a.eventId ? t('hide data') : t('show data')}
                    </button>
                  )}
                </span>
              ) : (
                <span title={a.pageTitle ?? ''}>
                  <span className="muted">{t('Viewed page')}</span> <b>{a.urlPath}</b>
                  {a.urlQuery && <span className="muted small">?{a.urlQuery}</span>}
                  {a.referrerDomain && <span className="muted small"> {t('from {referrer}', { referrer: a.referrerDomain })}</span>}
                </span>
              )}
            </div>
            {open === a.eventId && <EventDataView websiteId={websiteId} eventId={a.eventId} />}
          </div>
        );
      })}
    </div>
  );
}

function Properties({ websiteId, sessionId }: { websiteId: string; sessionId: string }) {
  const { data } = useApi<{ dataKey: string; stringValue: string | null }[]>(
    `/websites/${websiteId}/sessions/${sessionId}/properties`,
  );
  if (!data) return <Loading />;
  if (!data.length) return <Empty>{t('No properties. Use umami.identify() to attach data to a session.')}</Empty>;
  return (
    <div className="event-data">
      {data.map(d => (
        <div key={d.dataKey} className="event-data-row">
          <span className="muted">{d.dataKey}</span>
          <span className="mono">{d.stringValue}</span>
        </div>
      ))}
    </div>
  );
}

export function SessionModal({
  websiteId,
  sessionId,
  onClose,
  onDeleted,
}: {
  websiteId: string;
  sessionId: string;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const { data: s, error } = useApi(`/websites/${websiteId}/sessions/${sessionId}`);
  const [tab, setTab] = useState<'activity' | 'properties'>('activity');
  const [deleting, setDeleting] = useState(false);
  const canDelete = !isShared() && !!onDeleted && !!getStoredUser()?.isAdmin;

  const remove = async () => {
    if (!s || !confirm(t('Delete session {id} with {views} views and {events} events? This cannot be undone.', { id: s.id.slice(0, 8), views: s.views, events: s.events }))) return;
    setDeleting(true);
    try {
      await del(`/websites/${websiteId}/sessions/${sessionId}`);
      onDeleted?.();
    } catch (e) {
      alert(e instanceof Error ? t(e.message) : t('Delete failed'));
      setDeleting(false);
    }
  };
  useSubdivisions();

  return (
    <Modal onClose={onClose} wide>
      {error && <ErrorMessage error={error} />}
      {!s && !error && <Loading />}
      {s && (
        <div className="session-detail">
          <div className="session-head">
            <Avatar seed={s.id} size={96} />
            <div>
              <div className="label">ID</div>
              <code className="session-id">{s.id}</code>
            </div>
            {canDelete && (
              <button className="button danger session-delete" onClick={remove} disabled={deleting}>
                {deleting ? t('Deleting…') : t('Delete session')}
              </button>
            )}
          </div>
          <div className="metrics-bar compact">
            <div className="metric-card">
              <div className="metric-card-label">{t('Visits')}</div>
              <div className="metric-card-value">{formatNumber(s.visits)}</div>
            </div>
            <div className="metric-card">
              <div className="metric-card-label">{t('Views')}</div>
              <div className="metric-card-value">{formatNumber(s.views)}</div>
            </div>
            <div className="metric-card">
              <div className="metric-card-label">{t('Events')}</div>
              <div className="metric-card-value">{formatNumber(s.events)}</div>
            </div>
            <div className="metric-card">
              <div className="metric-card-label">{t('Visit duration')}</div>
              <div className="metric-card-value">{formatShortTime(s.visits ? s.totaltime / s.visits : 0)}</div>
            </div>
          </div>
          <div className="session-info">
            {!s.privacy && <Info label={t('Distinct ID')} value={s.distinctId || '—'} />}
            <Info label={t('Last seen')} value={s.lastAt ? (s.privacy ? formatCoarseTime(s.lastAt) : timeAgo(s.lastAt)) : '—'} title={s.privacy ? undefined : s.lastAt} />
            <Info label={t('First seen')} value={s.firstAt ? (s.privacy ? formatCoarseTime(s.firstAt) : timeAgo(s.firstAt)) : '—'} title={s.privacy ? undefined : s.firstAt} />
            <Info label={t('Country')} value={<span className="metric-label"><Flag code={s.country} />{s.country ? countryName(s.country) : '—'}</span>} />
            <Info label={t('Region')} value={s.region ? regionName(s.region) : '—'} />
            <Info label={t('City')} value={s.city || '—'} />
            {!s.privacy && (
              <Info label={t('Browser')} value={<span className="metric-label"><img className="metric-icon" src={`/images/browser/${s.browser || 'unknown'}.png`} alt="" />{browserLabel(s.browser)}</span>} />
            )}
            {!s.privacy && (
              <Info label={t('OS')} value={<span className="metric-label"><img className="metric-icon" src={`/images/os/${osIcon(s.os || 'unknown')}.png`} alt="" />{osLabel(s.os)}</span>} />
            )}
            <Info label={t('Device')} value={<span className="metric-label"><img className="metric-icon" src={`/images/device/${s.device || 'unknown'}.png`} alt="" />{deviceLabel(s.device)}</span>} />
            {!s.privacy && <Info label={t('Screen')} value={s.screen || '—'} />}
            {!s.privacy && <Info label={t('Language')} value={s.language ? languageName(s.language) : '—'} />}
            <Info label={t('Referrer')} value={s.referrerDomain || t('Direct')} />
          </div>
          {s.privacy ? (
            <>
              <h3 className="panel-title" style={{ marginTop: 14 }}>{t('Activity')}</h3>
              <ActivityList websiteId={websiteId} sessionId={sessionId} privacy />
            </>
          ) : (
            <>
              <Tabs
                tabs={[
                  { id: 'activity', label: t('Activity') },
                  { id: 'properties', label: t('Properties') },
                ]}
                value={tab}
                onChange={setTab}
              />
              {tab === 'activity' ? <ActivityList websiteId={websiteId} sessionId={sessionId} /> : <Properties websiteId={websiteId} sessionId={sessionId} />}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

function Info({ label, value, title }: { label: string; value: ReactNode; title?: string }) {
  return (
    <div className="info" title={title}>
      <div className="label">{label}</div>
      <div>{value}</div>
    </div>
  );
}

/** Session shown in a dialog over the current page; lives outside the rows that open it. */
type OpenSession = { websiteId: string; sessionId: string } | null;
let openSession: OpenSession = null;
const sessionListeners = new Set<() => void>();
function setOpenSession(v: OpenSession) {
  openSession = v;
  sessionListeners.forEach(l => l());
}
function subscribeSession(l: () => void) {
  sessionListeners.add(l);
  return () => {
    sessionListeners.delete(l);
  };
}

/** Renders the dialog opened by a `SessionLink`; mount once per page that uses them. */
export function SessionDialogHost() {
  const open = useSyncExternalStore(subscribeSession, () => openSession);
  useEffect(() => () => setOpenSession(null), []);
  if (!open) return null;
  return <SessionModal websiteId={open.websiteId} sessionId={open.sessionId} onClose={() => setOpenSession(null)} />;
}

/**
 * Opens the session in a dialog on top of the current page (events, realtime, …), so closing
 * it returns to exactly where the user was. Ctrl/middle click still opens the sessions page.
 * Needs a `SessionDialogHost` on the page.
 */
export function SessionLink({ websiteId, sessionId, children }: { websiteId: string; sessionId: string; children: ReactNode }) {
  const location = useLocation();
  const { shareId } = useParams();
  const shared = isShared();
  const { data: website } = useApi<Website>(shared ? `/websites/${websiteId}` : null);
  if (shared && (!shareId || !(website?.sharePages ?? DEFAULT_SHARE_PAGES).includes('sessions'))) return <>{children}</>;
  const to = shared ? `/dashboard/${shareId}/${websiteId}/sessions/${sessionId}${location.search}` : `/websites/${websiteId}/sessions/${sessionId}${location.search}`;
  return (
    <Link
      to={to}
      onClick={e => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        setOpenSession({ websiteId, sessionId });
      }}
    >
      {children}
    </Link>
  );
}
