import { useMemo, useState } from 'react';
import { SortHeader, compareBy, useSort } from '../components/Sort';
import { post, useApi } from '../api';
import { Empty, Favicon, Loading } from '../components/ui';
import { timeAgo } from '../dates';
import { LANGS, locale, t } from '../i18n';
import type { Website } from './Websites';

/** Pages a share link can show besides the overview (same keys as the server). */
export const SHARE_PAGES: [string, string][] = [
  ['events', 'Events'],
  ['conversions', 'Conversions'],
  ['journeys', 'Journeys'],
  ['sessions', 'Sessions'],
  ['realtime', 'Realtime'],
  ['reports', 'Reports'],
  ['uptime', 'Uptime'],
  ['performance', 'Performance'],
  ['search', 'Search traffic'],
  ['seo', 'SEO improvements'],
];

/** Pages shown when no list is stored. Sessions, search data, SEO to-dos and reports are opt-in. */
export const DEFAULT_SHARE_PAGES = SHARE_PAGES.map(([k]) => k).filter(
  k => k !== 'sessions' && k !== 'search' && k !== 'seo' && k !== 'reports',
);

function shareUrl(shareId: string) {
  return `${location.origin}/dashboard/${shareId}`;
}

const NAME_RE = /^[A-Za-z0-9_-]{3,64}$/;

function ShareConfig({ w, onChange }: { w: Website; onChange: () => void }) {
  const [name, setName] = useState(w.shareId ?? '');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const pages = w.sharePages ?? DEFAULT_SHARE_PAGES;

  const save = async (body: Record<string, unknown>, ok: string) => {
    setMsg(null);
    try {
      await post(`/websites/${w.id}`, body);
      setMsg({ ok: true, text: ok });
      onChange();
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
    }
  };
  const toggle = (page: string, on: boolean) => {
    const next = SHARE_PAGES.map(([k]) => k).filter(k => (k === page ? on : pages.includes(k)));
    // The default selection is stored as "all", so pages added later show up too.
    const isDefault = next.length === DEFAULT_SHARE_PAGES.length && DEFAULT_SHARE_PAGES.every(k => next.includes(k));
    save({ sharePages: isDefault ? null : next }, t('Saved.'));
  };
  const rename = () => {
    if (name === w.shareId) return;
    if (!confirm(t('Change the link? The old link stops working.'))) return;
    save({ shareId: name }, t('Link changed.'));
  };
  const monitoringOff = (page: string) =>
    (page === 'uptime' && !w.uptimeOn) || (page === 'performance' && !w.speedOn) || ((page === 'search' || page === 'seo') && !w.searchOn);

  return (
    <div className="share-config">
      <div className="share-config-block">
        <div className="share-config-title">{t('Link')}</div>
        <form
          className="share-name"
          onSubmit={e => {
            e.preventDefault();
            rename();
          }}
        >
          <span className="share-prefix">{location.origin}/dashboard/</span>
          <input value={name} onChange={e => setName(e.target.value.trim())} spellCheck={false} />
          <button className="button small primary" type="submit" disabled={name === w.shareId || !NAME_RE.test(name)}>
            {t('Save')}
          </button>
        </form>
        <p className="muted small">{t('Letters, digits, - and _ (3–64). Changing the link makes the old one stop working.')}</p>
      </div>
      <div className="share-config-block">
        <div className="share-config-title">{t('Pages the visitor can see')}</div>
        <div className="share-pages">
          <label className="share-page">
            <input type="checkbox" checked disabled /> {t('Overview')}
          </label>
          {SHARE_PAGES.map(([k, label]) => (
            <label
              key={k}
              className="share-page"
              title={
                !monitoringOff(k)
                  ? undefined
                  : k === 'search' || k === 'seo'
                    ? t('This website is not connected to Google Search Console, so the page is hidden anyway')
                    : t('Monitoring is off for this website, so the page is hidden anyway')
              }
            >
              <input type="checkbox" checked={pages.includes(k)} onChange={e => toggle(k, e.target.checked)} /> {t(label)}
              {monitoringOff(k) && <span className="muted small"> {k === 'search' || k === 'seo' ? t('(not connected)') : t('(monitoring off)')}</span>}
            </label>
          ))}
        </div>
        <p className="muted small">{t('Hidden pages are also blocked for the link on the server, not just left out of the menu.')}</p>
      </div>
      <div className="share-config-block">
        <div className="share-config-title">{t('Defaults for visitors')}</div>
        <div className="share-defaults">
          <label>
            {t('Theme')}
            <select value={w.shareTheme ?? 'dark'} onChange={e => save({ shareTheme: e.target.value }, t('Saved.'))}>
              <option value="dark">{t('Dark')}</option>
              <option value="light">{t('Light')}</option>
            </select>
          </label>
          <label>
            {t('Language')}
            <select value={w.shareLang ?? ''} onChange={e => save({ shareLang: e.target.value || null }, t('Saved.'))}>
              <option value="">{t('Visitor’s browser')}</option>
              {LANGS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted small">{t('Visitors can switch both on the dashboard; their choice is remembered in their browser.')}</p>
      </div>
      {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}
    </div>
  );
}

function ShareRow({ w, onChange }: { w: Website; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const update = async (shareId: boolean) => {
    if (!shareId && !confirm(t('Turn off the public link for {name}? People with the link lose access.', { name: w.name }))) return;
    setBusy(true);
    try {
      await post(`/websites/${w.id}`, { shareId });
      if (!shareId) setOpen(false);
      onChange();
    } finally {
      setBusy(false);
    }
  };
  const regenerate = async () => {
    if (!confirm(t('Create a new random link? The old link stops working.'))) return;
    await update(true);
  };
  const copy = async () => {
    if (!w.shareId) return;
    try {
      await navigator.clipboard.writeText(shareUrl(w.shareId));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };
  const shown = (w.sharePages ?? DEFAULT_SHARE_PAGES).length + 1;

  return (
    <div className="share-item">
      <div className="share-row">
        <div className="share-site">
          <Favicon websiteId={w.id} name={w.name} small />
          <div>
            <b>{w.name}</b>
            <div className="muted small">{w.domain}</div>
          </div>
        </div>
        <div className="share-link">
          {w.shareId ? (
            <>
              <input readOnly value={shareUrl(w.shareId)} onFocus={e => e.target.select()} />
              <button className="button small" onClick={copy}>
                {copied ? t('Copied') : t('Copy')}
              </button>
              <a className="button small" href={shareUrl(w.shareId)} target="_blank" rel="noreferrer">
                {t('Open')}
              </a>
              <button className={`button small${open ? ' active' : ''}`} onClick={() => setOpen(!open)}>
                {t('Configure')}
              </button>
              <button className="button small" onClick={regenerate} disabled={busy} title={t('Create a new random link; the old one stops working')}>
                {t('New link')}
              </button>
            </>
          ) : (
            <span className="muted small">{t('Not shared')}</span>
          )}
        </div>
        <div className="share-seen small" title={w.shareViewedAt ? new Date(w.shareViewedAt).toLocaleString(locale()) : undefined}>
          {w.shareId && (
            <>
              {w.shareViewedAt ? (
                <>
                  <span className="muted">{t('Last opened')}</span> {timeAgo(w.shareViewedAt)} ·{' '}
                  {w.shareViews === 1 ? t('1 visit') : t('{n} visits', { n: w.shareViews ?? 0 })}
                </>
              ) : (
                <span className="muted">{t('Not opened yet')}</span>
              )}
              <div className="muted">
                {shown === SHARE_PAGES.length + 1 ? t('All pages') : t('{n} of {total} pages', { n: shown, total: SHARE_PAGES.length + 1 })}
              </div>
            </>
          )}
        </div>
        <label className="switch" title={w.shareId ? t('Public link is on') : t('Public link is off')}>
          <input type="checkbox" checked={!!w.shareId} disabled={busy} onChange={e => update(e.target.checked)} />
          <span className="slider" />
        </label>
      </div>
      {open && w.shareId && <ShareConfig key={w.shareId} w={w} onChange={onChange} />}
    </div>
  );
}

const SHARE_SORT_KEYS = ['name', 'opened'] as const;
type ShareSortKey = (typeof SHARE_SORT_KEYS)[number];

export function Sharing() {
  const { data, reload } = useApi<{ data: Website[] }>('/websites', { pageSize: 500 });
  const { sort, toggle } = useSort<ShareSortKey>('rt.sort.sharing', { key: 'name', dir: 'asc' }, SHARE_SORT_KEYS);
  const list = useMemo(
    () =>
      [...(data?.data ?? [])].sort(
        (a, b) =>
          (sort.key === 'name'
            ? compareBy(a.name, b.name, sort.dir)
            : // Sites that are not shared or never opened go last either way.
              compareBy(a.shareId ? a.shareViewedAt : null, b.shareId ? b.shareViewedAt : null, sort.dir)) ||
          a.name.localeCompare(b.name),
      ),
    [data, sort],
  );
  return (
    <div className="page sharing">
      <div className="page-header">
        <h1>{t('Sharing')}</h1>
      </div>
      <p className="muted page-intro">
        {t(
          'A public link opens a read-only dashboard of one website without a login. Under “Configure” you choose the link name and which pages the visitor sees. Settings are never shown; visitor sessions, reports and Google Search data are off by default. “Last opened” only counts people who are not logged in here; reloads within 30 minutes count as one visit.',
        )}
      </p>
      {!data && <Loading />}
      {data && data.data.length === 0 && <Empty>{t('No websites yet.')}</Empty>}
      {data && data.data.length > 0 && (
        <div className="share-list">
          <div className="share-row share-head">
            <SortHeader label={t('Website')} k="name" sort={sort} onSort={toggle} />
            <span />
            <SortHeader label={t('Last opened')} k="opened" sort={sort} onSort={toggle} numeric />
            <span />
          </div>
          {list.map(w => (
            <ShareRow key={w.id} w={w} onChange={reload} />
          ))}
        </div>
      )}
    </div>
  );
}
