import { NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../api';
import { Dropdown } from '../components/ui';
import type { Website } from './Websites';

const NAV = [
  { to: '', label: 'Overview', icon: '▦' },
  { to: 'events', label: 'Events', icon: '⚑' },
  { to: 'sessions', label: 'Sessions', icon: '◉' },
  { to: 'realtime', label: 'Realtime', icon: '⚡' },
];

export function WebsiteLayout() {
  const { websiteId = '' } = useParams();
  const { data: website } = useApi<Website>(`/websites/${websiteId}`);
  const { data: list } = useApi<{ data: Website[] }>('/websites', { pageSize: 500 });
  const { data: active } = useApi<{ visitors: number }>(`/websites/${websiteId}/active`, undefined, 30_000);
  const navigate = useNavigate();
  const location = useLocation();
  const keep = location.search;

  return (
    <div className="website-layout">
      <aside className="website-nav">
        <NavLink to="/websites" className="nav-back">
          ‹ Websites
        </NavLink>
        <div className="nav-section">Traffic</div>
        {NAV.map(n => (
          <NavLink key={n.to} end={n.to === ''} to={`/websites/${websiteId}/${n.to}${keep}`} className="nav-item">
            <span className="nav-icon" aria-hidden>
              {n.icon}
            </span>
            {n.label}
          </NavLink>
        ))}
        <div className="nav-section">Manage</div>
        <NavLink to={`/settings/websites/${websiteId}`} className="nav-item">
          <span className="nav-icon" aria-hidden>
            ⚙
          </span>
          Settings
        </NavLink>
      </aside>
      <div className="website-main">
        <div className="website-header">
          <Dropdown
            button={() => (
              <button className="website-switch">
                <span className="website-name">{website?.name ?? '…'}</span>
                {website?.domain && <span className="muted">{website.domain}</span>}
                <span className="caret">▾</span>
              </button>
            )}
          >
            {close => (
              <ul className="menu scroll">
                {list?.data.map(w => (
                  <li key={w.id}>
                    <button
                      className={w.id === websiteId ? 'selected' : ''}
                      onClick={() => {
                        const sub = location.pathname.split('/').slice(3).join('/');
                        navigate(`/websites/${w.id}/${sub}${keep}`);
                        close();
                      }}
                    >
                      {w.name}
                      <span className="muted small"> {w.domain}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Dropdown>
          {active && (
            <span className="active-badge">
              <span className="pulse" /> {active.visitors} current {active.visitors === 1 ? 'visitor' : 'visitors'}
            </span>
          )}
        </div>
        <Outlet />
      </div>
    </div>
  );
}
