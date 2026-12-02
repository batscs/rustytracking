import { useEffect, useState } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { WebsiteNav, useSurfaceScroll } from '../App';
import { get, setShareToken, useApi } from '../api';
import { SHARE_PAGES } from './Sharing';
import type { Website } from './Websites';
import { Brand } from '../components/Brand';
import { Loading } from '../components/ui';
import { WebsiteLayout } from './WebsiteLayout';

/** Public, read-only dashboard behind /dashboard/:shareId. */
export function SharedShell() {
  const { shareId = '', websiteId } = useParams();
  const location = useLocation();
  const [resolved, setResolved] = useState<{ websiteId: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const surface = useSurfaceScroll();

  useEffect(() => {
    let live = true;
    get<{ websiteId: string; token: string }>(`/share/${shareId}`)
      .then(r => {
        if (!live) return;
        setShareToken(r.token);
        setResolved({ websiteId: r.websiteId });
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
      setShareToken(null);
    };
  }, [shareId]);

  if (failed) {
    return (
      <div className="login-page">
        <div className="login-card">
          <div className="login-logo">
            <Brand size={56} large />
          </div>
          <p className="muted" style={{ textAlign: 'center' }}>
            This link is not valid anymore.
          </p>
        </div>
      </div>
    );
  }
  if (!resolved) return <Loading />;
  if (!websiteId || websiteId !== resolved.websiteId) {
    return <Navigate to={`/dashboard/${shareId}/${resolved.websiteId}${location.search}`} replace />;
  }

  const base = `/dashboard/${shareId}/${websiteId}`;
  return (
    <div className="shell shared">
      <aside className="sidebar">
        <div className="brand">
          <Brand size={28} />
        </div>
        <WebsiteNav websiteId={websiteId} base={base} shared />
      </aside>
      <main className="surface" ref={surface}>
        <SharedPage websiteId={websiteId} base={base} />
      </main>
    </div>
  );
}

/** Sends visitors of a page the owner hid (or without monitoring) back to the overview. */
function SharedPage({ websiteId, base }: { websiteId: string; base: string }) {
  const { pathname, search } = useLocation();
  const { data: w } = useApi<Website>(`/websites/${websiteId}`);
  if (!w) return <Loading />;
  const page = pathname.slice(base.length).split('/')[1] ?? '';
  const known = SHARE_PAGES.some(([k]) => k === page);
  const hidden =
    known &&
    ((w.sharePages && !w.sharePages.includes(page)) || (page === 'uptime' && !w.uptimeOn) || (page === 'performance' && !w.speedOn));
  if (hidden) return <Navigate to={`${base}${search}`} replace />;
  return <WebsiteLayout />;
}
