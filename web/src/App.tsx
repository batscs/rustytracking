import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, Route, Routes, useLocation, useMatch, useNavigate, useParams } from 'react-router-dom';
import { User, canEdit, get, getStoredUser, getToken, makeAppIcon, post, refreshBranding, setAuth, useApi, useBranding } from './api';
import { Brand } from './components/Brand';
import {
  IconBing,
  IconChevron,
  IconClose,
  IconMenu,
  IconDashboard,
  IconIncident,
  IconGoal,
  IconEvents,
  IconGlobe,
  IconJourney,
  IconPerformance,
  IconShare,
  IconUptime,
  IconLogout,
  IconOverview,
  IconRealtime,
  IconReport,
  IconSearch,
  IconSeo,
  IconSessions,
  IconSettings,
  IconUser,
} from './components/Icons';
import { Dropdown, Favicon } from './components/ui';
import { t } from './i18n';
import { Conversions } from './pages/Conversions';
import { Events } from './pages/Events';
import { Journeys } from './pages/Journeys';
import { Performance, Uptime } from './pages/Monitoring';
import { SharedShell } from './pages/Shared';
import { DEFAULT_SHARE_PAGES, Sharing } from './pages/Sharing';
import { Invite } from './pages/Invite';
import { Login } from './pages/Login';
import { IncidentCategorySettings } from './pages/IncidentCategories';
import { Incidents } from './pages/Incidents';
import { GlobalOverview } from './pages/GlobalOverview';
import { Overview } from './pages/Overview';
import { Realtime } from './pages/Realtime';
import { Report } from './pages/Report';
import { SearchOverview, SearchReport, SeoImprovements } from './pages/Search';
import { BingOverview, BingReport } from './pages/Bing';
import { Sessions } from './pages/Sessions';
import {
  AlertsSettings,
  BotFilterSettings,
  BrandingSettings,
  EmailSettings,
  MonitoringSettings,
  ProfileSettings,
  SettingsLayout,
  UsersSettings,
  WebsiteSettings,
  WebsitesSettings,
} from './pages/Settings';
import { WebsiteLayout } from './pages/WebsiteLayout';
import { SearchSettings } from './pages/SearchSettings';
import { Website, Websites } from './pages/Websites';

/** Navigation for one website; `base` is /websites/:id or a share link. */
export function WebsiteNav({
  websiteId,
  base,
  shared,
  hideSiteHeader,
}: {
  websiteId: string;
  base: string;
  shared?: boolean;
  hideSiteHeader?: boolean;
}) {
  const location = useLocation();
  const keep = location.search;
  const { data: website, reload } = useApi<Website>(`/websites/${websiteId}`);
  useEffect(() => {
    const on = () => reload(true);
    window.addEventListener('rt:website-changed', on);
    return () => window.removeEventListener('rt:website-changed', on);
  }, [reload]);
  // Share links only show the pages the owner picked (the server enforces it too).
  const can = (page: string) => !shared || (website?.sharePages ?? DEFAULT_SHARE_PAGES).includes(page);
  return (
    <nav className="side-group">
      {!hideSiteHeader && (
        <div className="side-site">
          {website && <Favicon websiteId={websiteId} name={website.name} small />}
          <span className="side-site-name">{website?.name ?? '…'}</span>
        </div>
      )}
      <div className="nav-section">{t('Visitors')}</div>
      <NavLink end to={`${base}${keep}`} className="nav-item">
        <IconOverview /> {t('Overview')}
      </NavLink>
      {can('events') && (
        <NavLink to={`${base}/events${keep}`} className="nav-item">
          <IconEvents /> {t('Events')}
        </NavLink>
      )}
      {can('conversions') && (
        <NavLink to={`${base}/conversions${keep}`} className="nav-item">
          <IconGoal /> {t('Conversions')}
        </NavLink>
      )}
      {can('journeys') && (
        <NavLink to={`${base}/journeys${keep}`} className="nav-item">
          <IconJourney /> {t('Journeys')}
        </NavLink>
      )}
      {can('sessions') && (
        <NavLink to={`${base}/sessions${keep}`} className="nav-item">
          <IconSessions /> {t('Sessions')}
        </NavLink>
      )}
      {can('realtime') && (
        <NavLink to={`${base}/realtime${keep}`} className="nav-item">
          <IconRealtime /> {t('Realtime')}
        </NavLink>
      )}
      {can('reports') && (
        <NavLink to={`${base}/reports${keep}`} className="nav-item">
          <IconReport /> {t('Reports')}
        </NavLink>
      )}
      {((website?.searchOn ? can('search') || can('seo') : !shared && canEdit()) ||
        (website?.bingOn ? can('bing') : !shared && canEdit())) && (
        <>
          <div className="nav-section">{t('Search engines')}</div>
          {(website?.searchOn ? can('search') : !shared && canEdit()) && (
            <NavLink to={`${base}/search${keep}`} className="nav-item">
              <IconSearch /> {t('Google Search')}
            </NavLink>
          )}
          {(website?.bingOn ? can('bing') : !shared && canEdit()) && (
            <NavLink to={`${base}/bing${keep}`} className="nav-item">
              <IconBing /> {t('Bing Search')}
            </NavLink>
          )}
          {(website?.searchOn ? can('seo') : !shared && canEdit()) && (
            <NavLink to={`${base}/seo${keep}`} className="nav-item">
              <IconSeo /> {t('SEO improvements')}
            </NavLink>
          )}
        </>
      )}
      {(!shared || (website?.uptimeOn && can('uptime')) || (website?.speedOn && can('performance'))) && (
        <div className="nav-section">{t('Website')}</div>
      )}
      {website?.uptimeOn && can('uptime') && (
        <NavLink to={`${base}/uptime${keep}`} className="nav-item">
          <IconUptime /> {t('Uptime')}
        </NavLink>
      )}
      {website?.speedOn && can('performance') && (
        <NavLink to={`${base}/performance${keep}`} className="nav-item">
          <IconPerformance /> {t('Performance')}
        </NavLink>
      )}
      {!shared && canEdit() && (
        <NavLink to={`/websites/${websiteId}/settings`} className="nav-item">
          <IconSettings /> {t('Site settings')}
        </NavLink>
      )}
    </nav>
  );
}

function MainNav({ user }: { user: User | null }) {
  return (
    <nav className="side-group main-nav">
      <div className="nav-section">{t('General')}</div>
      <NavLink to="/overview" className="nav-item">
        <IconDashboard /> {t('Overview')}
      </NavLink>
      <NavLink end to="/websites" className="nav-item">
        <IconGlobe /> {t('Websites')}
      </NavLink>

      <div className="nav-section">{t('Search engines')}</div>
      <NavLink to="/search" className="nav-item">
        <IconSearch /> {t('Google Search')}
      </NavLink>
      <NavLink to="/bing" className="nav-item">
        <IconBing /> {t('Bing Search')}
      </NavLink>

      <div className="nav-section">{t('Management')}</div>
      <NavLink to="/incidents" className="nav-item">
        <IconIncident /> {t('Incidents')}
      </NavLink>
      {user?.isAdmin && (
        <NavLink to="/sharing" className="nav-item">
          <IconShare /> {t('Sharing')}
        </NavLink>
      )}
      <NavLink to="/settings" className="nav-item">
        <IconSettings /> {t('Settings')}
      </NavLink>
    </nav>
  );
}

function Sidebar({ user }: { user: User | null }) {
  const navigate = useNavigate();
  const match = useMatch('/websites/:websiteId/*');
  const websiteId = match?.params.websiteId;
  const [menuOpen, setMenuOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'website' | 'main'>('website');
  const { pathname } = useLocation();
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);
  useEffect(() => {
    setDrawerTab(websiteId ? 'website' : 'main');
  }, [websiteId]);
  useEffect(() => {
    document.body.classList.toggle('menu-open', menuOpen);
    return () => document.body.classList.remove('menu-open');
  }, [menuOpen]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  const toggleMenu = () => {
    setMenuOpen(open => {
      const next = !open;
      if (next && websiteId) setDrawerTab('website');
      return next;
    });
  };

  return (
    <aside className="sidebar">
      <button className="side-burger" onClick={toggleMenu} aria-label={t('Menu')} aria-expanded={menuOpen}>
        {menuOpen ? <IconClose /> : <IconMenu />}
      </button>
      <Link to="/overview" className="brand">
        <Brand size={28} />
      </Link>

      <div className={`side-backdrop${menuOpen ? ' open' : ''}`} onClick={() => setMenuOpen(false)} />

      <div className={`side-drawer${menuOpen ? ' open' : ''}`}>
        {websiteId && (
          <div className="mobile-drawer-switch" role="tablist" aria-label={t('Menu')}>
            <button
              type="button"
              role="tab"
              aria-selected={drawerTab === 'website'}
              className={drawerTab === 'website' ? 'active' : ''}
              onClick={() => setDrawerTab('website')}
            >
              {t('Website')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={drawerTab === 'main'}
              className={drawerTab === 'main' ? 'active' : ''}
              onClick={() => setDrawerTab('main')}
            >
              {t('Main menu')}
            </button>
          </div>
        )}

        {websiteId && drawerTab === 'website' ? (
          <div className="side-website">
            <Link to="/websites" className="side-back">
              <IconChevron /> {t('All websites')}
            </Link>
            <WebsiteNav websiteId={websiteId} base={`/websites/${websiteId}`} />
          </div>
        ) : (
          <MainNav user={user} />
        )}
      </div>

      <div className="side-bottom">
        <Dropdown
          up
          button={open => (
            <button className={`side-user${open ? ' open' : ''}`}>
              <span className="side-user-avatar">
                <IconUser />
              </span>
              <span className="side-user-name">{user?.username ?? t('Account')}</span>
              <IconChevron />
            </button>
          )}
        >
          {close => (
            <ul className="menu">
              <li>
                <button
                  onClick={() => {
                    close();
                    navigate('/settings/profile');
                  }}
                >
                  <IconUser /> {t('Profile')}
                </button>
              </li>
              <li>
                <button
                  onClick={async () => {
                    await post('/auth/logout').catch(() => { });
                    setAuth(null);
                    navigate('/login');
                  }}
                >
                  <IconLogout /> {t('Log out')}
                </button>
              </li>
            </ul>
          )}
        </Dropdown>
      </div>
    </aside>
  );
}

/** The content surface scrolls on its own; start each page at the top. */
export function useSurfaceScroll() {
  const ref = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    ref.current?.scrollTo(0, 0);
  }, [pathname]);
  return ref;
}

function Shell() {
  const [user, setUser] = useState<User | null>(getStoredUser());
  const surface = useSurfaceScroll();
  const { pathname } = useLocation();
  const brand = useBranding();
  // Logos uploaded before the app was installable have no app icon yet; an admin's browser renders one once.
  useEffect(() => {
    if (!user?.isAdmin || !brand?.logo || brand.hasIcon) return;
    makeAppIcon(brand.logo)
      .then(brandIcon => post('/settings', { brandIcon }))
      .then(refreshBranding)
      .catch(() => { });
  }, [user?.isAdmin, brand]);
  // On phones the settings sections are a swipeable row; keep the current one in view.
  useEffect(() => {
    if (!window.matchMedia('(max-width: 860px)').matches) return;
    for (const sel of ['.settings-nav .active']) {
      const el = document.querySelector<HTMLElement>(sel);
      const row = el?.parentElement?.closest<HTMLElement>('.settings-nav');
      if (el && row) row.scrollTo({ left: el.offsetLeft - row.clientWidth / 2 + el.offsetWidth / 2 });
    }
  }, [pathname]);

  useEffect(() => {
    get<User>('/auth/verify')
      .then(u => {
        setUser(u);
        setAuth(getToken(), u);
      })
      .catch(() => { });
  }, []);

  if (!getToken()) return <Navigate to="/login" replace />;

  return (
    <div className="shell">
      <Sidebar user={user} />
      <main className="surface" ref={surface}>
        <Outlet />
      </main>
    </div>
  );
}

/** Site settings used to live under /settings/websites/:id. */
function OldSiteSettings() {
  const { websiteId } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/websites/${websiteId}/settings${search}`} replace />;
}

/** Public links used to be /share/...; they are /dashboard/... now. */
function OldShareLink() {
  const { pathname, search } = useLocation();
  return <Navigate to={pathname.replace(/^\/share\//, '/dashboard/') + search} replace />;
}

/** Reports moved under /websites/:websiteId/reports. */
function OldReports() {
  const { search } = useLocation();
  const site = new URLSearchParams(search).get('website');
  return <Navigate to={site ? `/websites/${site}/reports` : '/websites'} replace />;
}

/** Users without admin rights only have their profile in settings. */
function SettingsHome() {
  return <Navigate to={getStoredUser()?.isAdmin ? '/settings/websites' : '/settings/profile'} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/invite/:token" element={<Invite />} />
      <Route path="/share/*" element={<OldShareLink />} />
      <Route path="/dashboard/:shareId" element={<SharedShell />} />
      <Route path="/dashboard/:shareId/:websiteId" element={<SharedShell />}>
        <Route index element={<Overview />} />
        <Route path="events" element={<Events />} />
        <Route path="conversions" element={<Conversions />} />
        <Route path="journeys" element={<Journeys />} />
        <Route path="sessions" element={<Sessions />} />
        <Route path="sessions/:sessionId" element={<Sessions />} />
        <Route path="realtime" element={<Realtime />} />
        <Route path="reports" element={<Report />} />
        <Route path="uptime" element={<Uptime />} />
        <Route path="performance" element={<Performance />} />
        <Route path="search" element={<SearchReport />} />
        <Route path="bing" element={<BingReport />} />
        <Route path="seo" element={<SeoImprovements />} />
      </Route>
      <Route element={<Shell />}>
        <Route index element={<Navigate to="/overview" replace />} />
        <Route path="/websites" element={<Websites />} />
        <Route path="/overview" element={<GlobalOverview />} />
        <Route path="/search" element={<SearchOverview />} />
        <Route path="/bing" element={<BingOverview />} />
        <Route path="/incidents" element={<Incidents />} />
        <Route path="/sharing" element={<Sharing />} />
        <Route path="/reports" element={<OldReports />} />
        <Route
          path="/websites/:websiteId/settings"
          element={
            <div className="page">
              <WebsiteSettings />
            </div>
          }
        />
        <Route path="/websites/:websiteId" element={<WebsiteLayout />}>
          <Route index element={<Overview />} />
          <Route path="events" element={<Events />} />
          <Route path="conversions" element={<Conversions />} />
          <Route path="journeys" element={<Journeys />} />
          <Route path="uptime" element={<Uptime />} />
          <Route path="performance" element={<Performance />} />
          <Route path="sessions" element={<Sessions />} />
          <Route path="sessions/:sessionId" element={<Sessions />} />
          <Route path="realtime" element={<Realtime />} />
          <Route path="reports" element={<Report />} />
          <Route path="search" element={<SearchReport />} />
          <Route path="bing" element={<BingReport />} />
          <Route path="seo" element={<SeoImprovements />} />
        </Route>
        <Route path="/settings" element={<SettingsLayout />}>
          <Route index element={<SettingsHome />} />
          <Route path="websites" element={<WebsitesSettings />} />
          <Route path="websites/:websiteId" element={<OldSiteSettings />} />
          <Route path="users" element={<UsersSettings />} />
          <Route path="bots" element={<BotFilterSettings />} />
          <Route path="monitoring" element={<MonitoringSettings />} />
          <Route path="search" element={<SearchSettings />} />
          <Route path="alerts" element={<AlertsSettings />} />
          <Route path="email" element={<EmailSettings />} />
          <Route path="incidents" element={<IncidentCategorySettings />} />
          <Route path="branding" element={<BrandingSettings />} />
          <Route path="profile" element={<ProfileSettings />} />
        </Route>
        <Route path="*" element={<Navigate to="/overview" replace />} />
      </Route>
    </Routes>
  );
}
