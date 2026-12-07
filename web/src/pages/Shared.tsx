import { useEffect, useState } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { WebsiteNav, useSurfaceScroll } from '../App';
import { get, setShareToken, useApi, useBranding } from '../api';
import { LANGS, Lang, Theme, applyDefaultLang, applyDefaultTheme, getLang, getTheme, setLang, setTheme, t } from '../i18n';
import { DEFAULT_SHARE_PAGES, SHARE_PAGES } from './Sharing';
import type { Website } from './Websites';
import { Brand } from '../components/Brand';
import { IconClose, IconMenu } from '../components/Icons';
import { Loading } from '../components/ui';
import { WebsiteLayout } from './WebsiteLayout';

/** Public, read-only dashboard behind /dashboard/:shareId. */
export function SharedShell() {
  const { shareId = '', websiteId } = useParams();
  const location = useLocation();
  const [resolved, setResolved] = useState<{ websiteId: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const surface = useSurfaceScroll();
  const branding = useBranding();

  useEffect(() => setMenuOpen(false), [location.pathname]);
  useEffect(() => {
    document.body.classList.toggle('menu-open', menuOpen);
    return () => document.body.classList.remove('menu-open');
  }, [menuOpen]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  useEffect(() => {
    let live = true;
    get<{ websiteId: string; token: string; theme: string | null; lang: string | null }>(`/share/${shareId}`)
      .then(r => {
        if (!live) return;
        setShareToken(r.token);
        // The dashboard's defaults, unless the visitor picked their own.
        applyDefaultLang(r.lang);
        applyDefaultTheme(r.theme);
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
            {t('This link is not valid anymore.')}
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
        <button className="side-burger" onClick={() => setMenuOpen(o => !o)} aria-label={t('Menu')} aria-expanded={menuOpen}>
          {menuOpen ? <IconClose /> : <IconMenu />}
        </button>
        {!branding?.hideOnShared && (
          <div className="brand">
            <Brand size={28} />
          </div>
        )}
        <div className={`side-website${menuOpen ? ' open' : ''}`}>
          <WebsiteNav websiteId={websiteId} base={base} shared />
        </div>
        <div className="side-bottom">
          <VisitorPrefs />
        </div>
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
    (!(w.sharePages ?? DEFAULT_SHARE_PAGES).includes(page) ||
      (page === 'uptime' && !w.uptimeOn) ||
      (page === 'performance' && !w.speedOn) ||
      ((page === 'search' || page === 'seo') && !w.searchOn));
  if (hidden) return <Navigate to={`${base}${search}`} replace />;
  return <WebsiteLayout />;
}

/** Theme and language for visitors of a public dashboard; remembered in their browser. */
function VisitorPrefs() {
  const [theme, set] = useState<Theme>(getTheme);
  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  return (
    <div className="visitor-prefs">
      <button
        className="button small"
        onClick={() => {
          setTheme(next);
          set(next);
        }}
        title={next === 'light' ? t('Switch to the light theme') : t('Switch to the dark theme')}
        aria-label={next === 'light' ? t('Switch to the light theme') : t('Switch to the dark theme')}
      >
        <span aria-hidden>{theme === 'dark' ? '☀' : '☾'}</span>
        <span className="theme-label"> {next === 'light' ? t('Light') : t('Dark')}</span>
      </button>
      <select value={getLang()} onChange={e => setLang(e.target.value as Lang)} aria-label={t('Language')}>
        {LANGS.map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}
