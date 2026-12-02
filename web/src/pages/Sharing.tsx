import { useState } from 'react';
import { post, useApi } from '../api';
import { Empty, Favicon, Loading } from '../components/ui';
import { timeAgo } from '../dates';
import type { Website } from './Websites';

/** Pages a share link can show besides the overview (same keys as the server). */
export const SHARE_PAGES: [string, string][] = [
  ['events', 'Events'],
  ['conversions', 'Conversions'],
  ['journeys', 'Journeys'],
  ['realtime', 'Realtime'],
  ['uptime', 'Uptime'],
  ['performance', 'Performance'],
];

function shareUrl(shareId: string) {
  return `${location.origin}/dashboard/${shareId}`;
}

const NAME_RE = /^[A-Za-z0-9_-]{3,64}$/;

function ShareConfig({ w, onChange }: { w: Website; onChange: () => void }) {
  const [name, setName] = useState(w.shareId ?? '');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const pages = w.sharePages ?? SHARE_PAGES.map(([k]) => k);

  const save = async (body: Record<string, unknown>, ok: string) => {
    setMsg(null);
    try {
      await post(`/websites/${w.id}`, body);
      setMsg({ ok: true, text: ok });
      onChange();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  };
  const toggle = (page: string, on: boolean) => {
    const next = SHARE_PAGES.map(([k]) => k).filter(k => (k === page ? on : pages.includes(k)));
    // Everything selected is stored as "all", so pages added later show up too.
    save({ sharePages: next.length === SHARE_PAGES.length ? null : next }, 'Saved.');
  };
  const rename = () => {
    if (name === w.shareId) return;
    if (!confirm('Change the link? The old link stops working.')) return;
    save({ shareId: name }, 'Link changed.');
  };
  const monitoringOff = (page: string) =>
    (page === 'uptime' && !w.uptimeOn) || (page === 'performance' && !w.speedOn);

  return (
    <div className="share-config">
      <div className="share-config-block">
        <div className="share-config-title">Link</div>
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
            Save
          </button>
        </form>
        <p className="muted small">Letters, digits, - and _ (3–64). Changing the link makes the old one stop working.</p>
      </div>
      <div className="share-config-block">
        <div className="share-config-title">Pages the visitor can see</div>
        <div className="share-pages">
          <label className="share-page">
            <input type="checkbox" checked disabled /> Overview
          </label>
          {SHARE_PAGES.map(([k, label]) => (
            <label key={k} className="share-page" title={monitoringOff(k) ? 'Monitoring is off for this website, so the page is hidden anyway' : undefined}>
              <input type="checkbox" checked={pages.includes(k)} onChange={e => toggle(k, e.target.checked)} /> {label}
              {monitoringOff(k) && <span className="muted small"> (monitoring off)</span>}
            </label>
          ))}
        </div>
        <p className="muted small">Hidden pages are also blocked for the link on the server, not just left out of the menu.</p>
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
    if (!shareId && !confirm(`Turn off the public link for ${w.name}? People with the link lose access.`)) return;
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
    if (!confirm('Create a new random link? The old link stops working.')) return;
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
  const shown = w.sharePages ? w.sharePages.length + 1 : SHARE_PAGES.length + 1;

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
                {copied ? 'Copied' : 'Copy'}
              </button>
              <a className="button small" href={shareUrl(w.shareId)} target="_blank" rel="noreferrer">
                Open
              </a>
              <button className={`button small${open ? ' active' : ''}`} onClick={() => setOpen(!open)}>
                Configure
              </button>
              <button className="button small" onClick={regenerate} disabled={busy} title="Create a new random link; the old one stops working">
                New link
              </button>
            </>
          ) : (
            <span className="muted small">Not shared</span>
          )}
        </div>
        <div className="share-seen small" title={w.shareViewedAt ? new Date(w.shareViewedAt).toLocaleString() : undefined}>
          {w.shareId && (
            <>
              {w.shareViewedAt ? (
                <>
                  <span className="muted">Last opened</span> {timeAgo(w.shareViewedAt)} ·{' '}
                  {w.shareViews === 1 ? '1 visit' : `${w.shareViews ?? 0} visits`}
                </>
              ) : (
                <span className="muted">Not opened yet</span>
              )}
              <div className="muted">{shown === SHARE_PAGES.length + 1 ? 'All pages' : `${shown} of ${SHARE_PAGES.length + 1} pages`}</div>
            </>
          )}
        </div>
        <label className="switch" title={w.shareId ? 'Public link is on' : 'Public link is off'}>
          <input type="checkbox" checked={!!w.shareId} disabled={busy} onChange={e => update(e.target.checked)} />
          <span className="slider" />
        </label>
      </div>
      {open && w.shareId && <ShareConfig key={w.shareId} w={w} onChange={onChange} />}
    </div>
  );
}

export function Sharing() {
  const { data, reload } = useApi<{ data: Website[] }>('/websites', { pageSize: 500 });
  return (
    <div className="page sharing">
      <div className="page-header">
        <h1>Sharing</h1>
      </div>
      <p className="muted page-intro">
        A public link opens a read-only dashboard of one website without a login. Under “Configure” you choose the link name and
        which pages the visitor sees. Visitor sessions and settings are never shown. “Last opened” only counts people who are
        not logged in here; reloads within 30 minutes count as one visit.
      </p>
      {!data && <Loading />}
      {data && data.data.length === 0 && <Empty>No websites yet.</Empty>}
      {data && data.data.length > 0 && (
        <div className="share-list">
          {data.data.map(w => (
            <ShareRow key={w.id} w={w} onChange={reload} />
          ))}
        </div>
      )}
    </div>
  );
}
