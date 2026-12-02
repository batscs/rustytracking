import { useEffect, useState } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { WebsiteNav, useSurfaceScroll } from '../App';
import { get, setShareToken } from '../api';
import { Brand } from '../components/Brand';
import { Loading } from '../components/ui';
import { WebsiteLayout } from './WebsiteLayout';

/** Public, read-only dashboard behind /share/:shareId. */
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
    return <Navigate to={`/share/${shareId}/${resolved.websiteId}${location.search}`} replace />;
  }

  const base = `/share/${shareId}/${websiteId}`;
  return (
    <div className="shell shared">
      <aside className="sidebar">
        <div className="brand">
          <Brand size={28} />
        </div>
        <WebsiteNav websiteId={websiteId} base={base} shared />
      </aside>
      <main className="surface" ref={surface}>
        <WebsiteLayout />
      </main>
    </div>
  );
}
