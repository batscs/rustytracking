import { FormEvent, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, User, del, getStoredUser, post, setAuth, useApi } from '../api';
import { CopyField, Empty, ErrorMessage, Loading, Modal } from '../components/ui';
import type { Goal } from './Conversions';
import type { Website } from './Websites';

export function SettingsLayout() {
  const user = getStoredUser();
  return (
    <div className="page settings">
      <div className="page-header">
        <h1>Settings</h1>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav">
          <NavLink to="/settings/websites" className="nav-item">
            Websites
          </NavLink>
          {user?.isAdmin && (
            <NavLink to="/settings/users" className="nav-item">
              Users
            </NavLink>
          )}
          <NavLink to="/settings/profile" className="nav-item">
            Profile
          </NavLink>
        </nav>
        <div className="settings-content">
          <Outlet />
        </div>
      </div>
    </div>
  );
}

function domainsToText(list?: string[]) {
  return (list ?? []).join('\n');
}

function WebsiteForm({
  initial,
  onSaved,
  showId,
}: {
  initial?: Partial<Website>;
  onSaved: (w: Website) => void;
  showId?: boolean;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [domain, setDomain] = useState(initial?.domain ?? '');
  const [id, setId] = useState('');
  const [allowed, setAllowed] = useState(domainsToText(initial?.allowedDomains));
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = { name, domain, allowedDomains: allowed, ...(showId && id ? { id } : {}) };
      const w = await post<Website>(initial?.id ? `/websites/${initial.id}` : '/websites', body);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      onSaved(w);
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="form" onSubmit={submit}>
      <label>
        Name
        <input value={name} onChange={e => setName(e.target.value)} required maxLength={100} />
      </label>
      <label>
        Domain
        <input value={domain} onChange={e => setDomain(e.target.value)} placeholder="example.com" />
      </label>
      {showId && (
        <label>
          Website ID <span className="muted small">(optional — paste an existing Umami website ID to keep your tracking code)</span>
          <input value={id} onChange={e => setId(e.target.value)} placeholder="auto-generated" className="mono" />
        </label>
      )}
      <label>
        Allowed domains <span className="muted small">(optional — one per line; use *.example.com for subdomains)</span>
        <textarea
          rows={3}
          value={allowed}
          onChange={e => setAllowed(e.target.value)}
          placeholder={'example.com\n*.example.com'}
        />
        <span className="hint">
          When set, events are only accepted if the page hostname (and the browser's Origin header) matches. Protects
          against a leaked website ID being used on other sites. Leave empty to accept all.
        </span>
      </label>
      <ErrorMessage error={error ? new Error(error) : null} />
      <div className="row gap">
        <button className="button primary" disabled={busy}>
          {initial?.id ? 'Save' : 'Add website'}
        </button>
        {saved && <span className="muted">Saved.</span>}
      </div>
    </form>
  );
}

export function WebsitesSettings() {
  const [params, setParams] = useSearchParams();
  const { data, loading, error, reload } = useApi<{ data: Website[] }>('/websites', { pageSize: 500 });
  const navigate = useNavigate();
  const adding = params.get('add') === '1';

  return (
    <div>
      <div className="section-header">
        <h2>Websites</h2>
        <button className="button primary" onClick={() => setParams({ add: '1' })}>
          + Add website
        </button>
      </div>
      {getStoredUser()?.isAdmin && <Migration onChange={reload} />}
      <ErrorMessage error={error} />
      {!data && loading && <Loading />}
      {data && data.data.length === 0 && <Empty>No websites yet.</Empty>}
      {data && data.data.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Domain</th>
              <th>Restricted to</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.data.map(w => (
              <tr key={w.id}>
                <td>
                  <Link to={`/websites/${w.id}`}>{w.name}</Link>
                </td>
                <td className="muted">{w.domain}</td>
                <td className="muted small">{w.allowedDomains.length ? w.allowedDomains.join(', ') : 'any domain'}</td>
                <td className="right">
                  <Link className="button small" to={`/settings/websites/${w.id}`}>
                    Edit
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {adding && (
        <Modal onClose={() => setParams({})}>
          <h2>Add website</h2>
          <WebsiteForm
            showId
            onSaved={w => {
              reload();
              setParams({});
              navigate(`/settings/websites/${w.id}?tab=code`);
            }}
          />
        </Modal>
      )}
    </div>
  );
}

type Discovered = {
  id: string;
  hostname: string | null;
  firstSeen: string;
  lastSeen: string | null;
  events: number;
  visitors: number;
};

type ImportStatus = {
  state: 'idle' | 'running' | 'done' | 'error';
  file: string | null;
  step: string | null;
  websites: number;
  sessions: number;
  events: number;
  message: string | null;
};

function ImportBanner() {
  const [poll, setPoll] = useState<number | undefined>(5000);
  const { data } = useApi<ImportStatus>('/import/status', undefined, poll);
  useEffect(() => {
    if (data && data.state !== 'running') setPoll(undefined);
  }, [data]);
  if (!data || data.state === 'idle') return null;
  const counts = `${data.websites} websites, ${data.sessions.toLocaleString()} sessions, ${data.events.toLocaleString()} events`;
  return (
    <div className={`banner ${data.state}`}>
      <b>Umami import</b>{' '}
      {data.state === 'running' && <>running ({data.step}) — {counts} so far…</>}
      {data.state === 'done' && (
        <>
          finished. {data.message} {data.events > 0 && `Imported ${counts}.`}
        </>
      )}
      {data.state === 'error' && <>failed: {data.message}</>}
      {data.file && <div className="muted small mono">{data.file}</div>}
    </div>
  );
}

function Migration({ onChange }: { onChange: () => void }) {
  const { data: settings, reload: reloadSettings } = useApi<{ discoverWebsites: boolean }>('/settings');
  const discover = !!settings?.discoverWebsites;
  const { data: found, reload } = useApi<Discovered[]>('/websites/discovered', undefined, discover ? 10_000 : undefined);
  const [approving, setApproving] = useState<Discovered | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const toggle = async () => {
    setBusy(true);
    try {
      await post('/settings', { discoverWebsites: !discover });
      reloadSettings();
      reload();
    } finally {
      setBusy(false);
    }
  };

  const dismiss = async (d: Discovered) => {
    const label = d.hostname || d.id;
    if (confirm(`Dismiss ${label}? Its collected data is deleted and the ID is ignored from now on.`)) {
      await post(`/websites/${d.id}/dismiss`);
      reload();
    }
  };

  return (
    <div className="migration">
      <ImportBanner />
      <div className="discover-row">
        <div>
          <b>Discover website IDs</b>
          <div className="muted small">
            Accept events for unknown website IDs and list them below for approval. Turn this on while you point your old
            Umami domain at rustytracking; data is kept from the first request. Turn it off when you are done.
          </div>
        </div>
        <label className="switch" title={discover ? 'On' : 'Off'}>
          <input type="checkbox" checked={discover} disabled={busy || !settings} onChange={toggle} />
          <span className="slider" />
        </label>
      </div>
      {found && found.length > 0 && (
        <div className="discovered">
          <h3>Discovered websites</h3>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Hostname</th>
                  <th>Website ID</th>
                  <th className="num">Visitors</th>
                  <th className="num">Events</th>
                  <th>Last seen</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {found.map(d => (
                  <tr key={d.id}>
                    <td>
                      <b>{d.hostname || 'unknown'}</b>
                    </td>
                    <td className="mono small">{d.id}</td>
                    <td className="num">{d.visitors.toLocaleString()}</td>
                    <td className="num">{d.events.toLocaleString()}</td>
                    <td className="muted nowrap">{d.lastSeen ? new Date(d.lastSeen).toLocaleString() : '—'}</td>
                    <td className="right nowrap">
                      <button
                        className="button small primary"
                        onClick={() => {
                          setApproving(d);
                          setName(d.hostname || '');
                        }}
                      >
                        Approve
                      </button>{' '}
                      <button className="button small" onClick={() => dismiss(d)}>
                        Dismiss
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {approving && (
        <Modal onClose={() => setApproving(null)}>
          <form
            className="form"
            onSubmit={async e => {
              e.preventDefault();
              await post(`/websites/${approving.id}/approve`, { name, domain: approving.hostname ?? undefined });
              setApproving(null);
              reload();
              onChange();
            }}
          >
            <h2>Approve website</h2>
            <p className="muted">
              <span className="mono small">{approving.id}</span>
              <br />
              The {approving.visitors} visitors and {approving.events} events collected so far are kept.
            </p>
            <label>
              Name
              <input value={name} onChange={e => setName(e.target.value)} required autoFocus />
            </label>
            <button className="button primary">Approve and track</button>
          </form>
        </Modal>
      )}
    </div>
  );
}

function trackingCode(id: string) {
  const origin = location.origin;
  return `<script defer src="${origin}/script.js" data-website-id="${id}"></script>`;
}

function GoalsSettings({ websiteId }: { websiteId: string }) {
  const { data: goals, reload } = useApi<Goal[]>(`/websites/${websiteId}/goals`);
  const [range] = useState(() => {
    const end = Date.now();
    return { startAt: end - 90 * 86_400_000, endAt: end, limit: 100 };
  });
  const { data: events } = useApi<{ x: string }[]>(`/websites/${websiteId}/metrics`, { ...range, type: 'event' });
  const { data: paths } = useApi<{ x: string }[]>(`/websites/${websiteId}/metrics`, { ...range, type: 'path' });
  const [type, setType] = useState<'event' | 'path'>('event');
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await post(`/websites/${websiteId}/goals`, { name, type, value });
      setName('');
      setValue('');
      reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const remove = async (g: Goal) => {
    if (!confirm(`Delete goal "${g.name}"? Collected data is kept; only the goal is removed.`)) return;
    await del(`/websites/${websiteId}/goals/${g.id}`);
    reload();
  };

  return (
    <div className="form goals-settings">
      <p className="muted">
        Mark custom events or pages as conversions. A visitor counts as converted when a visit reaches one of them. The
        Conversions page shows the conversion rate and which channels, referrers, campaigns and keywords bring converting
        visitors. Goals also apply to data collected before they were added.
      </p>
      {goals && goals.length > 0 && (
        <div className="goal-list">
          {goals.map(g => (
            <div key={g.id} className="goal-item">
              <span className={`badge${g.type === 'event' ? ' event' : ''}`}>{g.type === 'event' ? 'Event' : 'Page'}</span>
              <b>{g.name}</b>
              {g.name !== g.value && <span className="muted mono small">{g.value}</span>}
              <button className="button small danger" onClick={() => remove(g)}>
                Delete
              </button>
            </div>
          ))}
        </div>
      )}
      <h3>Add goal</h3>
      <form className="goal-form" onSubmit={add}>
        <select value={type} onChange={e => setType(e.target.value as 'event' | 'path')}>
          <option value="event">Custom event</option>
          <option value="path">Page visited</option>
        </select>
        <input
          list={`goal-values-${type}`}
          placeholder={type === 'event' ? 'Event name, e.g. contact-submit' : 'Path, e.g. /thank-you or /booking/*'}
          value={value}
          onChange={e => setValue(e.target.value)}
          required
        />
        <input placeholder="Name (optional)" value={name} onChange={e => setName(e.target.value)} />
        <button className="button primary" type="submit">
          Add
        </button>
        <datalist id="goal-values-event">
          {events?.map(e => <option key={e.x} value={e.x} />)}
        </datalist>
        <datalist id="goal-values-path">
          {paths?.map(p => <option key={p.x} value={p.x} />)}
        </datalist>
      </form>
      {error && <div className="error-message">{error}</div>}
      <p className="muted small">
        Use <code>*</code> in paths as a wildcard. Clicks on phone or e-mail links can be goals too: add{' '}
        <code>data-umami-event="call"</code> to the <code>&lt;a href="tel:…"&gt;</code> link and use <code>call</code> as the event.
      </p>
    </div>
  );
}

export function WebsiteSettings() {
  const { websiteId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'details';
  const { data: website, error, reload } = useApi<Website>(`/websites/${websiteId}`);
  const [confirm, setConfirm] = useState<'reset' | 'delete' | null>(null);
  const [typed, setTyped] = useState('');
  const navigate = useNavigate();

  if (error) return <ErrorMessage error={error} />;
  if (!website) return <Loading />;

  const doConfirm = async () => {
    if (confirm === 'reset') {
      await post(`/websites/${websiteId}/reset`);
      setConfirm(null);
      reload();
    } else if (confirm === 'delete') {
      await del(`/websites/${websiteId}`);
      navigate('/settings/websites');
    }
  };

  return (
    <div>
      <div className="section-header">
        <h2>{website.name}</h2>
        <Link className="button" to={`/websites/${websiteId}`}>
          View dashboard
        </Link>
      </div>
      <div className="tabs">
        {[
          ['details', 'Details'],
          ['code', 'Tracking code'],
          ['goals', 'Goals'],
          ['data', 'Data'],
        ].map(([id, label]) => (
          <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setParams({ tab: id })}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'details' && (
        <>
          <label className="form">
            Website ID
            <CopyField value={website.id} />
          </label>
          <WebsiteForm initial={website} onSaved={() => reload()} />
        </>
      )}

      {tab === 'code' && (
        <div className="form">
          <p>
            Add this snippet to the <code>&lt;head&gt;</code> of your website. It is compatible with the Umami tracker, so
            existing <code>data-*</code> options, <code>umami.track()</code> and <code>umami.identify()</code> work unchanged.
          </p>
          <textarea className="code" readOnly rows={3} value={trackingCode(website.id)} onFocus={e => e.target.select()} />
          <h3>Custom events</h3>
          <pre className="code">{`<button data-umami-event="signup" data-umami-event-plan="pro">Sign up</button>

<script>
  umami.track('download', { file: 'report.pdf' });
  umami.identify('user-123', { plan: 'pro' });
</script>`}</pre>
          <h3>Useful options</h3>
          <ul className="muted">
            <li>
              <code>data-domains="example.com"</code> — only track on these hostnames (client side)
            </li>
            <li>
              <code>data-exclude-search="true"</code> / <code>data-exclude-hash="true"</code>
            </li>
            <li>
              <code>data-do-not-track="true"</code> — respect the browser's Do Not Track setting
            </li>
            <li>
              <code>data-tag="v2"</code> — tag events, e.g. for A/B tests
            </li>
            <li>
              <code>data-auto-track="false"</code> — disable automatic page views
            </li>
          </ul>
        </div>
      )}

      {tab === 'goals' && <GoalsSettings websiteId={websiteId} />}

      {tab === 'data' && (
        <div className="danger-zone">
          <div className="danger-row">
            <div>
              <b>Reset website</b>
              <div className="muted small">Delete all collected data for this website. The website and its ID stay.</div>
            </div>
            <button className="button danger" onClick={() => setConfirm('reset')}>
              Reset
            </button>
          </div>
          <div className="danger-row">
            <div>
              <b>Delete website</b>
              <div className="muted small">Delete the website and all of its data.</div>
            </div>
            <button className="button danger" onClick={() => setConfirm('delete')}>
              Delete
            </button>
          </div>
        </div>
      )}

      {confirm && (
        <Modal onClose={() => setConfirm(null)}>
          <h2>{confirm === 'reset' ? 'Reset website' : 'Delete website'}</h2>
          <p>
            This permanently deletes {confirm === 'reset' ? 'all data of' : ''} <b>{website.name}</b> and cannot be undone. Type{' '}
            <b>{website.name}</b> to confirm.
          </p>
          <input value={typed} onChange={e => setTyped(e.target.value)} autoFocus />
          <div className="row gap end" style={{ marginTop: 16 }}>
            <button className="button" onClick={() => setConfirm(null)}>
              Cancel
            </button>
            <button className="button danger" disabled={typed !== website.name} onClick={doConfirm}>
              {confirm === 'reset' ? 'Reset' : 'Delete'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function UsersSettings() {
  const { data, error, reload } = useApi<{ data: User[] }>('/users');
  const [editing, setEditing] = useState<Partial<User> | null>(null);
  const me = getStoredUser();
  return (
    <div>
      <div className="section-header">
        <h2>Users</h2>
        <button className="button primary" onClick={() => setEditing({ role: 'user' })}>
          + Add user
        </button>
      </div>
      <ErrorMessage error={error} />
      {!data && <Loading />}
      {data && (
        <table className="table">
          <thead>
            <tr>
              <th>Username</th>
              <th>Role</th>
              <th>Created</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.data.map(u => (
              <tr key={u.id}>
                <td>{u.username}</td>
                <td>{u.role}</td>
                <td className="muted">{new Date(u.createdAt).toLocaleDateString()}</td>
                <td className="right nowrap">
                  <button className="button small" onClick={() => setEditing(u)}>
                    Edit
                  </button>{' '}
                  {u.id !== me?.id && (
                    <button
                      className="button small danger"
                      onClick={async () => {
                        if (confirm(`Delete user ${u.username}? Their websites are transferred to you.`)) {
                          await del(`/users/${u.id}`);
                          reload();
                        }
                      }}
                    >
                      Delete
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing && (
        <Modal onClose={() => setEditing(null)}>
          <UserForm
            user={editing}
            onDone={() => {
              setEditing(null);
              reload();
            }}
          />
        </Modal>
      )}
    </div>
  );
}

function UserForm({ user, onDone }: { user: Partial<User>; onDone: () => void }) {
  const [username, setUsername] = useState(user.username ?? '');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState(user.role ?? 'user');
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await post(user.id ? `/users/${user.id}` : '/users', { username, password: password || undefined, role });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <form className="form" onSubmit={submit}>
      <h2>{user.id ? 'Edit user' : 'Add user'}</h2>
      <label>
        Username
        <input value={username} onChange={e => setUsername(e.target.value)} required />
      </label>
      <label>
        Password {user.id && <span className="muted small">(leave empty to keep)</span>}
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} required={!user.id} minLength={8} />
      </label>
      <label>
        Role
        <select value={role} onChange={e => setRole(e.target.value)}>
          <option value="user">User — sees only own websites</option>
          <option value="admin">Admin — sees everything</option>
        </select>
      </label>
      <ErrorMessage error={error ? new Error(error) : null} />
      <button className="button primary">Save</button>
    </form>
  );
}

function ThemeSwitch() {
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('rt.theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  useEffect(() => {
    const root = document.documentElement;
    try {
      if (theme === 'light') {
        root.setAttribute('data-theme', 'light');
        localStorage.setItem('rt.theme', 'light');
      } else {
        root.removeAttribute('data-theme');
        localStorage.removeItem('rt.theme');
      }
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new Event('rt-theme'));
  }, [theme]);
  return (
    <label>
      Theme
      <select value={theme} onChange={e => setTheme(e.target.value)}>
        <option value="dark">Dark (default)</option>
        <option value="light">Light</option>
      </select>
    </label>
  );
}

export function ProfileSettings() {
  const user = getStoredUser();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirmPw) {
      setMsg({ ok: false, text: 'Passwords do not match.' });
      return;
    }
    try {
      const res = await post('/me/password', { currentPassword: current, newPassword: next });
      setAuth(res.token, user);
      setMsg({ ok: true, text: 'Password changed.' });
      setCurrent('');
      setNext('');
      setConfirmPw('');
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  };

  return (
    <div>
      <div className="section-header">
        <h2>Profile</h2>
      </div>
      <div className="form">
        <label>
          Username
          <input value={user?.username ?? ''} readOnly />
        </label>
        <label>
          Role
          <input value={user?.role ?? ''} readOnly />
        </label>
        <ThemeSwitch />
      </div>
      <h3>Change password</h3>
      <form className="form" onSubmit={submit}>
        <label>
          Current password
          <input type="password" value={current} onChange={e => setCurrent(e.target.value)} required autoComplete="current-password" />
        </label>
        <label>
          New password
          <input type="password" value={next} onChange={e => setNext(e.target.value)} required minLength={8} autoComplete="new-password" />
        </label>
        <label>
          Confirm new password
          <input type="password" value={confirmPw} onChange={e => setConfirmPw(e.target.value)} required minLength={8} autoComplete="new-password" />
        </label>
        {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}
        <button className="button primary">Change password</button>
      </form>
    </div>
  );
}
