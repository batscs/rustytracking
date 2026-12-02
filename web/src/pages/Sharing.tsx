import { useState } from 'react';
import { post, useApi } from '../api';
import { Empty, Favicon, Loading } from '../components/ui';
import { timeAgo } from '../dates';
import type { Website } from './Websites';

function shareUrl(shareId: string) {
  return `${location.origin}/share/${shareId}`;
}

function ShareRow({ w, onChange }: { w: Website; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const update = async (shareId: boolean) => {
    if (!shareId && !confirm(`Turn off the public link for ${w.name}? People with the link lose access.`)) return;
    setBusy(true);
    try {
      await post(`/websites/${w.id}`, { shareId });
      onChange();
    } finally {
      setBusy(false);
    }
  };
  const regenerate = async () => {
    if (!confirm('Create a new link? The old link stops working.')) return;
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

  return (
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
            <button className="button small" onClick={regenerate} disabled={busy} title="Create a new link; the old one stops working">
              New link
            </button>
          </>
        ) : (
          <span className="muted small">Not shared</span>
        )}
      </div>
      <div className="share-seen small" title={w.shareViewedAt ? new Date(w.shareViewedAt).toLocaleString() : undefined}>
        {w.shareId &&
          (w.shareViewedAt ? (
            <>
              <span className="muted">Last opened</span> {timeAgo(w.shareViewedAt)}
              <div className="muted">
                {w.shareViews === 1 ? '1 visit' : `${w.shareViews ?? 0} visits`}
              </div>
            </>
          ) : (
            <span className="muted">Not opened yet</span>
          ))}
      </div>
      <label className="switch" title={w.shareId ? 'Public link is on' : 'Public link is off'}>
        <input type="checkbox" checked={!!w.shareId} disabled={busy} onChange={e => update(e.target.checked)} />
        <span className="slider" />
      </label>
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
        A public link opens a read-only dashboard of one website without a login: overview, events, conversions, journeys,
        realtime, and uptime and performance where monitoring is on. Visitor sessions and settings are never shown. Links can be
        turned off or replaced at any time. “Last opened” only counts people who are not logged in here; reloads within 30
        minutes count as one visit.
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
