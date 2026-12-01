import { FormEvent, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, User, del, getStoredUser, post, setAuth, useApi } from '../api';
import { CopyField, Empty, ErrorMessage, Loading, Modal } from '../components/ui';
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

function trackingCode(id: string) {
  const origin = location.origin;
  return `<script defer src="${origin}/script.js" data-website-id="${id}"></script>`;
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
      return localStorage.getItem('rt.theme') || 'system';
    } catch {
      return 'system';
    }
  });
  useEffect(() => {
    const root = document.documentElement;
    try {
      if (theme === 'system') {
        root.removeAttribute('data-theme');
        localStorage.removeItem('rt.theme');
      } else {
        root.setAttribute('data-theme', theme);
        localStorage.setItem('rt.theme', theme);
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
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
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
