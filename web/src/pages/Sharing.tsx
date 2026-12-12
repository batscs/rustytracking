import { FormEvent, useMemo, useState } from 'react';
import { IconCheck, IconCopy, IconExternalLink, IconRefresh } from '../components/Icons';
import { SortHeader, compareBy, useSort } from '../components/Sort';
import { post, useApi } from '../api';
import { Empty, Favicon, Loading, Modal } from '../components/ui';
import type { DemoShareConfig } from '../demo';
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
  ['search', 'Google Search'],
  ['bing', 'Bing Search'],
  ['seo', 'SEO improvements'],
];

/** Pages shown when no list is stored. Sessions, search data, SEO to-dos and reports are opt-in. */
export const DEFAULT_SHARE_PAGES = SHARE_PAGES.map(([k]) => k).filter(
  k => k !== 'sessions' && k !== 'search' && k !== 'bing' && k !== 'seo' && k !== 'reports',
);

function shareUrl(shareId: string) {
  return `${location.origin}/dashboard/${shareId}`;
}

const NAME_RE = /^[A-Za-z0-9_-]{3,64}$/;

function monitoringOff(w: Website, page: string) {
  return (
    (page === 'uptime' && !w.uptimeOn) ||
    (page === 'performance' && !w.speedOn) ||
    (page === 'bing' && !w.bingOn) ||
    ((page === 'search' || page === 'seo') && !w.searchOn)
  );
}

function offHint(page: string) {
  if (page === 'search' || page === 'seo') return t('This website is not connected to Google Search Console, so the page is hidden anyway');
  if (page === 'bing') return t('This website is not connected to Bing Webmaster Tools, so the page is hidden anyway');
  return t('Monitoring is off for this website, so the page is hidden anyway');
}

function ShareConfigModal({
  targets,
  onClose,
  onSaved,
}: {
  targets: Website[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const single = targets.length === 1 ? targets[0] : null;
  const isDemo = single?.id === 'demo';
  const first = targets[0];
  const [currentShareId, setCurrentShareId] = useState(single?.shareId ?? '');
  const [name, setName] = useState(single?.shareId ?? '');
  const [pages, setPages] = useState<string[]>(() => first.sharePages ?? DEFAULT_SHARE_PAGES);
  const [privacy, setPrivacy] = useState<boolean>(() => !!first.shareSessionPrivacy);
  const [theme, setTheme] = useState<string>(() => first.shareTheme ?? 'dark');
  const [lang, setLang] = useState<string>(() => first.shareLang ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [undoShareId, setUndoShareId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const { data: history, reload: reloadHistory } = useApi<{ id: number; shareId: string; replacedAt: string }[]>(
    single && !isDemo ? `/websites/${single.id}/share-history` : null,
  );

  const togglePage = (page: string, on: boolean) => {
    setPages(prev => SHARE_PAGES.map(([k]) => k).filter(k => (k === page ? on : prev.includes(k))));
  };

  const regenerateNow = async () => {
    if (!single || isDemo) return;
    setErr('');
    setNotice('');
    setBusy(true);
    try {
      const prevId = currentShareId;
      const updated = await post<Website>(`/websites/${single.id}`, { shareId: true });
      const nextId = updated.shareId ?? '';
      setCurrentShareId(nextId);
      setName(nextId);
      setUndoShareId(prevId || null);
      setConfirmRegen(false);
      setNotice(t('New link created.'));
      reloadHistory();
      onSaved();
    } catch (error) {
      setErr(t((error as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const restoreLink = async (targetShareId: string) => {
    if (!single || isDemo) return;
    setErr('');
    setNotice('');
    setBusy(true);
    try {
      await post(`/websites/${single.id}`, { shareId: targetShareId });
      setCurrentShareId(targetShareId);
      setName(targetShareId);
      setUndoShareId(null);
      setConfirmRegen(false);
      setNotice(t('Link restored.'));
      reloadHistory();
      onSaved();
    } catch (error) {
      setErr(t((error as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (single && !isDemo && name !== currentShareId) {
      if (!NAME_RE.test(name) || name.toLowerCase() === 'demo') {
        setErr(t('Use 3–64 letters, digits, - or _ for the link'));
        return;
      }
      if (!confirm(t('Change the link? The old link stops working.'))) return;
    }
    const isDefault = pages.length === DEFAULT_SHARE_PAGES.length && DEFAULT_SHARE_PAGES.every(k => pages.includes(k));
    const commonBody: Record<string, unknown> = {
      sharePages: isDefault ? null : pages,
      shareSessionPrivacy: privacy,
      shareTheme: theme,
      shareLang: lang || null,
    };
    setBusy(true);
    try {
      for (const w of targets) {
        if (w.id === 'demo') {
          await post('/settings/demo', commonBody);
        } else {
          const body = single && name !== currentShareId ? { ...commonBody, shareId: name } : commonBody;
          await post(`/websites/${w.id}`, body);
        }
      }
      onSaved();
      onClose();
    } catch (error) {
      setErr(t((error as Error).message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} wide>
      <form className="share-modal-form" onSubmit={submit}>
        <div className="share-modal-head">
          {single ? (
            <div className="share-site">
              <Favicon websiteId={single.id} name={single.name} small />
              <div>
                <h2>
                  {single.name} {isDemo && <span className="demo-pill">{t('Demo')}</span>}
                </h2>
                <div className="muted small">{single.domain}</div>
              </div>
            </div>
          ) : (
            <div>
              <h2>{t('Configure {n} websites', { n: targets.length })}</h2>
              <p className="muted small">{targets.map(w => w.name).join(', ')}</p>
            </div>
          )}
        </div>

        <div className="share-modal-grid">
          <div className="share-config-block">
            <div className="share-pages-head">
              <div className="share-config-title">{t('Pages the visitor can see')}</div>
              <div className="share-pages-actions">
                <button
                  type="button"
                  className="link-button small"
                  onClick={() => setPages(SHARE_PAGES.map(([k]) => k))}
                >
                  {t('All')}
                </button>
                <span className="muted small">·</span>
                <button
                  type="button"
                  className="link-button small"
                  onClick={() => setPages(DEFAULT_SHARE_PAGES)}
                >
                  {t('Select default')}
                </button>
              </div>
            </div>
            <div className="share-pages-vertical">
              <label className="share-page disabled">
                <input type="checkbox" checked disabled />
                <span>{t('Overview')}</span>
              </label>
              {SHARE_PAGES.map(([k, label]) => {
                const off = single ? monitoringOff(single, k) : false;
                return (
                  <label key={k} className="share-page" title={off ? offHint(k) : undefined}>
                    <input type="checkbox" checked={pages.includes(k)} onChange={e => togglePage(k, e.target.checked)} />
                    <span>{t(label)}</span>
                    {off && <span className="share-page-hint muted small">{k === 'search' || k === 'seo' || k === 'bing' ? t('(not connected)') : t('(monitoring off)')}</span>}
                  </label>
                );
              })}
            </div>
            <p className="muted small">{t('Hidden pages are also blocked for the link on the server, not just left out of the menu.')}</p>
          </div>

          <div className="share-modal-side">
            {single && (
              <div className="share-config-block">
                <div className="share-config-title">{t('Link')}</div>
                {isDemo ? (
                  <div className="share-name">
                    <span className="share-prefix">{shareUrl('demo')}</span>
                  </div>
                ) : (
                  <>
                    <div className="share-name">
                      <span className="share-prefix">{location.origin}/dashboard/</span>
                      <input value={name} onChange={e => setName(e.target.value.trim())} spellCheck={false} />
                    </div>
                    <p className="muted small">{t('Letters, digits, - and _ (3–64). Changing the link makes the old one stop working.')}</p>
                    {notice && (
                      <div className="share-link-notice">
                        <span>{notice}</span>
                        {undoShareId && (
                          <button type="button" className="button small" onClick={() => restoreLink(undoShareId)} disabled={busy}>
                            {t('Undo')}
                          </button>
                        )}
                      </div>
                    )}
                    {!confirmRegen ? (
                      <div className="share-danger-row">
                        <button type="button" className="button small danger" onClick={() => setConfirmRegen(true)} disabled={busy}>
                          <IconRefresh />
                          <span>{t('New random link')}</span>
                        </button>
                      </div>
                    ) : (
                      <div className="share-danger-confirm" role="alert">
                        <div className="share-danger-title">{t('Replace current link?')}</div>
                        <p className="muted small">
                          {t(
                            'The current link will immediately stop working for everyone who has it. It will be saved in the link history below so you can restore it anytime.',
                          )}
                        </p>
                        <div className="share-danger-actions">
                          <button type="button" className="button small" onClick={() => setConfirmRegen(false)} disabled={busy}>
                            {t('Cancel')}
                          </button>
                          <button type="button" className="button small danger" onClick={regenerateNow} disabled={busy}>
                            {t('Yes, generate new link')}
                          </button>
                        </div>
                      </div>
                    )}
                    {history && history.length > 0 && (
                      <div className="share-history">
                        <div className="share-history-title muted small">{t('Previous links')}</div>
                        <div className="share-history-list">
                          {history.map(h => (
                            <div key={h.id} className="share-history-row">
                              <span className="mono small share-history-slug" title={shareUrl(h.shareId)}>
                                {h.shareId}
                              </span>
                              <span className="muted small" title={new Date(h.replacedAt).toLocaleString(locale())}>
                                {timeAgo(h.replacedAt)}
                              </span>
                              <button type="button" className="button small" onClick={() => restoreLink(h.shareId)} disabled={busy}>
                                {t('Restore')}
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="share-config-block">
              <div className="share-config-title">{t('Sessions privacy')}</div>
              <div className="share-privacy-card">
                <label className="share-page">
                  <input type="checkbox" checked={privacy} onChange={e => setPrivacy(e.target.checked)} />
                  <span>{t('Privacy mode for sessions (coarsen times, hide browser/OS/ID)')}</span>
                </label>
                <p className="muted small">
                  {t('Shows only coarse time-of-day instead of exact timestamps and hides browser, OS, screen, language and ID. City and region stay visible.')}
                </p>
              </div>
            </div>

            <div className="share-config-block">
              <div className="share-config-title">{t('Defaults for visitors')}</div>
              <div className="share-defaults">
                <label>
                  {t('Theme')}
                  <select value={theme} onChange={e => setTheme(e.target.value)}>
                    <option value="dark">{t('Dark')}</option>
                    <option value="light">{t('Light')}</option>
                  </select>
                </label>
                <label>
                  {t('Language')}
                  <select value={lang} onChange={e => setLang(e.target.value)}>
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
          </div>
        </div>

        {err && <div className="error-message">{err}</div>}
        <div className="modal-actions">
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </button>
          <button type="submit" className="button primary" disabled={busy || (!!single && !isDemo && (!NAME_RE.test(name) || name.toLowerCase() === 'demo'))}>
            {busy ? t('Saving…') : single ? t('Save') : t('Apply to {n} websites', { n: targets.length })}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ShareRow({
  w,
  selected,
  onSelect,
  onConfigure,
  onChange,
}: {
  w: Website;
  selected?: boolean;
  onSelect?: (on: boolean) => void;
  onConfigure?: () => void;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const isDemo = w.id === 'demo';
  const update = async (shareId: boolean) => {
    if (!shareId && !confirm(t('Turn off the public link for {name}? People with the link lose access.', { name: w.name }))) return;
    setBusy(true);
    try {
      if (isDemo) {
        await post('/settings/demo', { enabled: shareId });
      } else {
        await post(`/websites/${w.id}`, { shareId });
      }
      onChange();
    } finally {
      setBusy(false);
    }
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
    <div className={`share-item${selected ? ' selected' : ''}`}>
      <div className={`share-row${onSelect ? ' with-check' : ''}${!w.shareId ? ' unshared' : ''}`}>
        {onSelect && (
          <input
            type="checkbox"
            className="share-select-check"
            checked={!!selected}
            onChange={e => onSelect(e.target.checked)}
            aria-label={t('Select {name}', { name: w.name })}
          />
        )}
        <div className="share-site">
          <Favicon websiteId={w.id} name={w.name} small />
          <div className="share-site-meta">
            <b>
              {w.name} {isDemo && <span className="demo-pill">{t('Demo')}</span>}
            </b>
            <div className="muted small">{w.domain}</div>
          </div>
        </div>
        {w.shareId && (
          <>
            <div className="share-link">
              <div className="share-url-group">
                <input readOnly value={shareUrl(w.shareId)} onFocus={e => e.target.select()} />
                <button
                  type="button"
                  className={`share-url-btn${copied ? ' copied' : ''}`}
                  onClick={copy}
                  title={copied ? t('Copied') : t('Copy')}
                  aria-label={copied ? t('Copied') : t('Copy')}
                >
                  {copied ? <IconCheck /> : <IconCopy />}
                </button>
                <a
                  className="share-url-btn"
                  href={shareUrl(w.shareId)}
                  target="_blank"
                  rel="noreferrer"
                  title={t('Open')}
                  aria-label={t('Open')}
                >
                  <IconExternalLink />
                </a>
              </div>
            </div>
            <div className="share-seen small" title={w.shareViewedAt ? new Date(w.shareViewedAt).toLocaleString(locale()) : undefined}>
              {isDemo ? (
                <div className="muted">{t('Demo dashboard')}</div>
              ) : w.shareViewedAt ? (
                <div>
                  {timeAgo(w.shareViewedAt)} · {w.shareViews === 1 ? t('1 visit') : t('{n} visits', { n: w.shareViews ?? 0 })}
                </div>
              ) : (
                <div className="muted">{t('Not opened yet')}</div>
              )}
              <div className="muted">
                {shown === SHARE_PAGES.length + 1 ? t('All pages') : t('{n} of {total} pages', { n: shown, total: SHARE_PAGES.length + 1 })}
              </div>
            </div>
            <div className="share-actions">
              <button className="button small" onClick={onConfigure}>
                {t('Configure')}
              </button>
            </div>
          </>
        )}
        <label className="switch" title={w.shareId ? t('Public link is on') : t('Public link is off')}>
          <input type="checkbox" checked={!!w.shareId} disabled={busy} onChange={e => update(e.target.checked)} />
          <span className="slider" />
        </label>
      </div>
    </div>
  );
}

const SHARE_SORT_KEYS = ['name', 'opened'] as const;
type ShareSortKey = (typeof SHARE_SORT_KEYS)[number];

export function Sharing() {
  const { data, reload } = useApi<{ data: Website[] }>('/websites', { pageSize: 500 });
  const { data: demoCfg, reload: reloadDemo } = useApi<DemoShareConfig>('/settings/demo');
  const { sort, toggle } = useSort<ShareSortKey>('rt.sort.sharing', { key: 'name', dir: 'asc' }, SHARE_SORT_KEYS);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [modalTargets, setModalTargets] = useState<Website[] | null>(null);

  const reloadAll = () => {
    reload();
    reloadDemo();
  };

  const { sharedList, unsharedList } = useMemo(() => {
    const demoSite: Website | null = demoCfg
      ? {
        id: 'demo',
        name: 'Muster GmbH',
        domain: 'muster-gmbh.de',
        allowedDomains: [],
        shareId: demoCfg.enabled ? 'demo' : null,
        createdAt: '',
        uptimeOn: true,
        speedOn: true,
        searchOn: true,
        bingOn: true,
        sharePages: demoCfg.sharePages,
        shareSessionPrivacy: demoCfg.shareSessionPrivacy,
        shareTheme: demoCfg.shareTheme,
        shareLang: demoCfg.shareLang,
      }
      : null;
    const all = [...(data?.data ?? []), ...(demoSite ? [demoSite] : [])];
    const shared = all
      .filter(w => !!w.shareId)
      .sort(
        (a, b) =>
          (sort.key === 'name'
            ? compareBy(a.name, b.name, sort.dir)
            : compareBy(a.shareViewedAt, b.shareViewedAt, sort.dir)) || a.name.localeCompare(b.name),
      );
    const unshared = all.filter(w => !w.shareId).sort((a, b) => compareBy(a.name, b.name, 'asc'));
    return { sharedList: shared, unsharedList: unshared };
  }, [data, demoCfg, sort]);

  const selectedShared = useMemo(
    () => sharedList.filter(w => selectedIds.includes(w.id)),
    [sharedList, selectedIds],
  );
  const allSharedSelected = sharedList.length > 0 && selectedShared.length === sharedList.length;

  const toggleOne = (id: string, on: boolean) => {
    setSelectedIds(prev => (on ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter(x => x !== id)));
  };

  return (
    <div className="page sharing">
      <div className="page-header">
        <h1>{t('Sharing')}</h1>
      </div>
      <p className="muted page-intro">
        {t(
          'A public link opens a read-only dashboard of one website without a login. Under “Configure” you choose the link name and which pages the visitor sees. Settings are never shown; visitor sessions, reports and search engine data are off by default. “Last opened” only counts people who are not logged in here; reloads within 30 minutes count as one visit.',
        )}
      </p>
      {!data && <Loading />}
      {data && data.data.length === 0 && <Empty>{t('No websites yet.')}</Empty>}

      {data && data.data.length > 0 && (
        <>
          <section className="share-section">
            <div className="share-section-head">
              <h2>
                {t('Shared dashboards')} <span className="muted small">({sharedList.length})</span>
              </h2>
              {selectedShared.length > 0 && (
                <div className="share-bulk-bar">
                  <span className="small">{t('{n} selected', { n: selectedShared.length })}</span>
                  <button className="button small primary" onClick={() => setModalTargets(selectedShared)}>
                    {t('Configure selected')}
                  </button>
                  <button className="button small" onClick={() => setSelectedIds([])}>
                    {t('Clear')}
                  </button>
                </div>
              )}
            </div>
            {sharedList.length === 0 ? (
              <Empty>{t('No websites are shared yet. Enable a public link below to share a dashboard.')}</Empty>
            ) : (
              <div className="share-list">
                <div className="share-row share-head with-check">
                  <input
                    type="checkbox"
                    className="share-select-check"
                    checked={allSharedSelected}
                    onChange={e => setSelectedIds(e.target.checked ? sharedList.map(w => w.id) : [])}
                    aria-label={t('Select all')}
                  />
                  <SortHeader label={t('Website')} k="name" sort={sort} onSort={toggle} />
                  <span className="share-head-link">{t('Public link')}</span>
                  <SortHeader label={t('Last opened')} k="opened" sort={sort} onSort={toggle} />
                  <span className="share-head-actions">{t('Actions')}</span>
                  <span />
                </div>
                {sharedList.map(w => (
                  <ShareRow
                    key={w.id}
                    w={w}
                    selected={selectedIds.includes(w.id)}
                    onSelect={on => toggleOne(w.id, on)}
                    onConfigure={() => setModalTargets([w])}
                    onChange={reloadAll}
                  />
                ))}
              </div>
            )}
          </section>

          {unsharedList.length > 0 && (
            <section className="share-section share-section-unshared">
              <div className="share-section-head">
                <h2>
                  {t('Not shared')} <span className="muted small">({unsharedList.length})</span>
                </h2>
              </div>
              <div className="share-list">
                {unsharedList.map(w => (
                  <ShareRow key={w.id} w={w} onChange={reloadAll} />
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {modalTargets && (
        <ShareConfigModal
          targets={modalTargets}
          onClose={() => setModalTargets(null)}
          onSaved={reloadAll}
        />
      )}
    </div>
  );
}
