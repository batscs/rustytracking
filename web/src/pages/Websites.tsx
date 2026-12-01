import { Link } from 'react-router-dom';
import { useApi } from '../api';
import { Empty, ErrorMessage, Loading } from '../components/ui';
import { formatLongNumber } from '../format';
import { parseRange, TIMEZONE } from '../dates';
import { useMemo } from 'react';

export type Website = {
  id: string;
  name: string;
  domain: string | null;
  allowedDomains: string[];
  shareId: string | null;
  createdAt: string;
};

function WebsiteCard({ website }: { website: Website }) {
  const range = useMemo(() => parseRange('24hour'), []);
  const { data } = useApi(`/websites/${website.id}/stats`, {
    startAt: range.startAt,
    endAt: range.endAt,
    timezone: TIMEZONE,
  });
  const { data: active } = useApi<{ visitors: number }>(`/websites/${website.id}/active`, undefined, 30_000);
  return (
    <Link to={`/websites/${website.id}`} className="website-card panel">
      <div className="website-card-head">
        <div>
          <div className="website-card-name">{website.name}</div>
          <div className="muted small">{website.domain}</div>
        </div>
        {active && active.visitors > 0 && (
          <span className="active-badge">
            <span className="pulse" /> {active.visitors} online
          </span>
        )}
      </div>
      <div className="website-card-stats">
        <div>
          <div className="muted small">Visitors (24h)</div>
          <b>{data ? formatLongNumber(data.visitors) : '…'}</b>
        </div>
        <div>
          <div className="muted small">Views (24h)</div>
          <b>{data ? formatLongNumber(data.pageviews) : '…'}</b>
        </div>
      </div>
    </Link>
  );
}

export function Websites() {
  const { data, loading, error } = useApi<{ data: Website[] }>('/websites', { pageSize: 500 });
  return (
    <div className="page">
      <div className="page-header">
        <h1>Websites</h1>
        <Link className="button primary" to="/settings/websites?add=1">
          + Add website
        </Link>
      </div>
      <ErrorMessage error={error} />
      {!data && loading && <Loading />}
      {data && data.data.length === 0 && (
        <Empty>
          No websites yet. <Link to="/settings/websites?add=1">Add your first website</Link>.
        </Empty>
      )}
      <div className="website-grid">
        {data?.data.map(w => (
          <WebsiteCard key={w.id} website={w} />
        ))}
      </div>
    </div>
  );
}
