import { useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, Route, Routes, useNavigate } from 'react-router-dom';
import { User, get, getStoredUser, getToken, post, setAuth } from './api';
import { Logo } from './components/Logo';
import { Dropdown } from './components/ui';
import { Events } from './pages/Events';
import { Login } from './pages/Login';
import { Overview } from './pages/Overview';
import { Realtime } from './pages/Realtime';
import { Sessions } from './pages/Sessions';
import { ProfileSettings, SettingsLayout, UsersSettings, WebsiteSettings, WebsitesSettings } from './pages/Settings';
import { WebsiteLayout } from './pages/WebsiteLayout';
import { Websites } from './pages/Websites';

function Shell() {
  const [user, setUser] = useState<User | null>(getStoredUser());
  const navigate = useNavigate();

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
    <div className="app">
      <header className="topbar">
        <Link to="/websites" className="brand">
          <Logo size={26} />
          <span>rustytracking</span>
        </Link>
        <nav className="topnav">
          <NavLink to="/websites">Websites</NavLink>
          <NavLink to="/settings">Settings</NavLink>
        </nav>
        <div className="topbar-right">
          <Dropdown
            align="right"
            button={() => (
              <button className="button ghost">
                {user?.username ?? 'Account'} <span className="caret">▾</span>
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
                    Profile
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
                    Log out
                  </button>
                </li>
              </ul>
            )}
          </Dropdown>
        </div>
      </header>
      <main className="content">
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
