import { useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { User, get, getStoredUser, getToken, post, setAuth, useApi } from './api';
import {
  IconChevron,
  IconGoal,
  IconEvents,
  IconGlobe,
  IconLogout,
  IconOverview,
  IconRealtime,
  IconSessions,
  IconSettings,
  IconUser,
} from './components/Icons';
import { Logo } from './components/Logo';
import { Dropdown, Favicon } from './components/ui';
import { Conversions } from './pages/Conversions';
import { Events } from './pages/Events';
import { Login } from './pages/Login';
import { Overview } from './pages/Overview';
import { Realtime } from './pages/Realtime';
import { Sessions } from './pages/Sessions';
import { ProfileSettings, SettingsLayout, UsersSettings, WebsiteSettings, WebsitesSettings } from './pages/Settings';
import { WebsiteLayout } from './pages/WebsiteLayout';
import { Website, Websites } from './pages/Websites';

function Sidebar({ user }: { user: User | null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const match = useMatch('/websites/:websiteId/*');
  const websiteId = match?.params.websiteId;
  const { data: website } = useApi<Website>(websiteId ? `/websites/${websiteId}` : null);
  const keep = location.search;

  return (
    <aside className="sidebar">
      <Link to="/websites" className="brand">
        <Logo size={28} />
        <span>
          <b>rusty</b>tracking
        </span>
      </Link>

      {websiteId && (
        <nav className="side-group">
          <div className="side-site">
            {website && <Favicon websiteId={websiteId} name={website.name} small />}
            <span className="side-site-name">{website?.name ?? '…'}</span>
          </div>
          <NavLink end to={`/websites/${websiteId}${keep}`} className="nav-item">
            <IconOverview /> Overview
          </NavLink>
          <NavLink to={`/websites/${websiteId}/events${keep}`} className="nav-item">
            <IconEvents /> Events
          </NavLink>
          <NavLink to={`/websites/${websiteId}/conversions${keep}`} className="nav-item">
            <IconGoal /> Conversions
          </NavLink>
          <NavLink to={`/websites/${websiteId}/sessions${keep}`} className="nav-item">
            <IconSessions /> Sessions
          </NavLink>
          <NavLink to={`/websites/${websiteId}/realtime${keep}`} className="nav-item">
            <IconRealtime /> Realtime
          </NavLink>
          <NavLink to={`/settings/websites/${websiteId}`} className="nav-item">
            <IconSettings /> Site settings
          </NavLink>
        </nav>
      )}

      <nav className="side-group">
        {websiteId && <div className="nav-section">General</div>}
        <NavLink end to="/websites" className="nav-item">
          <IconGlobe /> Websites
        </NavLink>
        <NavLink to="/settings" className="nav-item">
          <IconSettings /> Settings
        </NavLink>
      </nav>

      <div className="side-bottom">
        <Dropdown
          up
          button={open => (
            <button className={`side-user${open ? ' open' : ''}`}>
              <span className="side-user-avatar">
                <IconUser />
              </span>
              <span className="side-user-name">{user?.username ?? 'Account'}</span>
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
                  <IconUser /> Profile
                </button>
              </li>
              <li>
                <button
                  onClick={async () => {
                    await post('/auth/logout').catch(() => {});
                    setAuth(null);
                    navigate('/login');
                  }}
                >
                  <IconLogout /> Log out
                </button>
              </li>
            </ul>
          )}
        </Dropdown>
      </div>
    </aside>
  );
}

function Shell() {
  const [user, setUser] = useState<User | null>(getStoredUser());

  useEffect(() => {
    get<User>('/auth/verify')
      .then(u => {
        setUser(u);
        setAuth(getToken(), u);
      })
      .catch(() => {});
  }, []);

  if (!getToken()) return <Navigate to="/login" replace />;

  return (
    <div className="shell">
      <Sidebar user={user} />
      <main className="surface">
        <Outlet />
      </main>
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<Shell />}>
        <Route index element={<Navigate to="/websites" replace />} />
        <Route path="/websites" element={<Websites />} />
        <Route path="/websites/:websiteId" element={<WebsiteLayout />}>
          <Route index element={<Overview />} />
          <Route path="events" element={<Events />} />
          <Route path="conversions" element={<Conversions />} />
          <Route path="sessions" element={<Sessions />} />
          <Route path="sessions/:sessionId" element={<Sessions />} />
          <Route path="realtime" element={<Realtime />} />
        </Route>
        <Route path="/settings" element={<SettingsLayout />}>
          <Route index element={<Navigate to="/settings/websites" replace />} />
          <Route path="websites" element={<WebsitesSettings />} />
          <Route path="websites/:websiteId" element={<WebsiteSettings />} />
          <Route path="users" element={<UsersSettings />} />
          <Route path="profile" element={<ProfileSettings />} />
        </Route>
        <Route path="*" element={<Navigate to="/websites" replace />} />
      </Route>
    </Routes>
  );
}
