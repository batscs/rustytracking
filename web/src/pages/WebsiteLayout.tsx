import { useEffect } from 'react';
import { Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { isShared, useApi } from '../api';
import { BotFilterButton, DateRangePicker, FilterButton, FilterChips } from '../components/controls';
import { Dropdown, Favicon } from '../components/ui';
import type { Website } from './Websites';
import { formatNumber } from '../format';
import { useDashboard } from '../hooks';
import { t } from '../i18n';

export function WebsiteLayout() {
  const { websiteId = '' } = useParams();
  const { botsParam } = useDashboard(websiteId);
  const { data: website, reload: reloadWebsite } = useApi<Website>(`/websites/${websiteId}`);
  useEffect(() => {
    const on = () => reloadWebsite(true);
    window.addEventListener('rt:website-changed', on);
    return () => window.removeEventListener('rt:website-changed', on);
  }, [reloadWebsite]);
  const shared = isShared();
  const { data: list } = useApi<{ data: Website[] }>(shared ? null : '/websites', { pageSize: 500 });
  const { data: active } = useApi<{ visitors: number }>(
    `/websites/${websiteId}/active`,
    botsParam ? { bots: botsParam } : undefined,
    30_000,
  );
  const navigate = useNavigate();
  const location = useLocation();
  const keep = location.search;

  return (
    <div className="website-layout">
      <div className="website-main">
        <div className="website-header">
          {shared ? (
            <div className="website-switch static">
              {website && <Favicon websiteId={websiteId} name={website.name} small />}
              <span className="website-name">{website?.name ?? '…'}</span>
              {website?.domain && <span className="muted">{website.domain}</span>}
            </div>
          ) : (
          <Dropdown
            button={() => (
              <button className="website-switch">
                {website && <Favicon websiteId={websiteId} name={website.name} small />}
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
          )}
          {active && active.visitors > 0 && (
            <span className="active-badge">
              <span className="pulse" /> {t('{n} online', { n: formatNumber(active.visitors) })}
            </span>
          )}
          <div className="header-controls">
            {/* Google's data, uptime and PageSpeed are not visitor-event streams; SEO improvements use fixed windows. */}
            {!location.pathname.endsWith('/search') &&
              !location.pathname.endsWith('/seo') &&
              !location.pathname.endsWith('/uptime') &&
              !location.pathname.endsWith('/performance') && (
                <>
                  <FilterButton websiteId={websiteId} />
                  <BotFilterButton websiteId={websiteId} defaultMode={website?.botFilter} />
                </>
              )}
            {!location.pathname.endsWith('/realtime') && !location.pathname.endsWith('/seo') && !location.pathname.endsWith('/reports') && (
              <DateRangePicker websiteId={websiteId} />
            )}
          </div>
        </div>
        <div className="header-chips">
          <FilterChips websiteId={websiteId} />
        </div>
        <Outlet />
      </div>
    </div>
  );
}
