import { useEffect, useState } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { WebsiteNav, useSurfaceScroll } from '../App';
import { setDemoConfig, type DemoShareConfig } from '../demo';
import { get, setShareToken, useApi, useBranding } from '../api';
import { LANGS, Lang, Theme, applyDefaultLang, applyDefaultTheme, getLang, getTheme, setLang, setTheme, t } from '../i18n';
import { DEFAULT_SHARE_PAGES, SHARE_PAGES } from './Sharing';
import type { Website } from './Websites';
import { Brand } from '../components/Brand';
import { IconClose, IconMenu } from '../components/Icons';
import { Favicon, Loading } from '../components/ui';
import { WebsiteLayout } from './WebsiteLayout';

function letterFavicon(name: string): string {
  const letter = (name.replace(/[^\p{L}\p{N}]/gu, '')[0] || '?').toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#1e1915"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#e8ddd4" font-family="system-ui,sans-serif" font-size="34" font-weight="600">${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Public, read-only dashboard behind /dashboard/:shareId. */
export function SharedShell() {
  const { shareId = '', websiteId } = useParams();
  const location = useLocation();
  const [resolved, setResolved] = useState<{ websiteId: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const surface = useSurfaceScroll();
  const branding = useBranding();
  const { data: website } = useApi<Website>(resolved ? `/websites/${resolved.websiteId}` : null);

  // When platform branding is hidden on shared dashboards, use the customer's website name and favicon in the browser tab.
  useEffect(() => {
    if (!branding?.hideOnShared) return;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const touch = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
    if (!website || !resolved) {
      if (failed) document.title = t('Dashboard');
      return;
    }
    document.title = website.name;
    const url = `/api/websites/${resolved.websiteId}/favicon`;
    let live = true;
    const img = new Image();
    img.onload = () => {
      if (!live) return;
      if (icon) {
        icon.removeAttribute('type');
        icon.href = url;
      }
      if (touch) touch.href = url;
    };
    img.onerror = () => {
      if (!live) return;
      const fallback = letterFavicon(website.name);
      if (icon) {
        icon.type = 'image/svg+xml';
        icon.href = fallback;
      }
      if (touch) touch.href = fallback;
    };
    img.src = url;
    return () => {
      live = false;
    };
  }, [branding?.hideOnShared, website, resolved, failed]);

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
    get<{ websiteId: string; token: string; theme: string | null; lang: string | null } & Partial<DemoShareConfig>>(`/share/${shareId}`)
      .then(r => {
        if (!live) return;
        if (r.websiteId === 'demo') {
          setDemoConfig({
            enabled: true,
            sharePages: r.sharePages,
            shareSessionPrivacy: r.shareSessionPrivacy,
            shareTheme: r.theme,
            shareLang: r.lang,
          });
        }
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
          {!branding?.hideOnShared && (
            <div className="login-logo">
              <Brand size={56} large />
            </div>
          )}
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
        <div className="brand">
          {!branding ? (
            <span className="brand-placeholder" style={{ height: 28 }} />
          ) : branding.hideOnShared ? (
            website ? (
              <>
                <Favicon websiteId={websiteId} name={website.name} small />
                <span className="brand-name">{website.name}</span>
              </>
            ) : (
              <span className="brand-placeholder" style={{ height: 28 }} />
            )
          ) : (
            <Brand size={28} />
          )}
        </div>
        <div className={`side-backdrop${menuOpen ? ' open' : ''}`} onClick={() => setMenuOpen(false)} />
        <div className={`side-drawer${menuOpen ? ' open' : ''}`}>
          <div className="side-website">
            <WebsiteNav websiteId={websiteId} base={base} shared hideSiteHeader={!!branding?.hideOnShared} />
          </div>
        </div>
        <div className="side-bottom">
          <VisitorPrefs />
        </div>
      </aside>
      <main className="surface" ref={surface}>
        {shareId === 'demo' && (
          <div className="demo-banner no-print">
            <span className="demo-pill">{t('Demo')}</span>
            <span>{t('Interactive sample dashboard with fictional data — explore all reports freely.')}</span>
          </div>
        )}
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
      (page === 'bing' && !w.bingOn) ||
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
