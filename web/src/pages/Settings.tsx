import { LANGS, Lang, Theme, getLang, getTheme, locale, setLang, setTheme, t } from '../i18n';
import { ChangeEvent, FormEvent, Fragment, ReactNode, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, del, getStoredUser, makeAppIcon, post, refreshBranding, setAuth, useApi, useBranding } from '../api';
import { CopyField, Empty, ErrorMessage, Loading, Modal } from '../components/ui';
import type { Contact } from '../components/ReportDocument';
import type { Goal } from './Conversions';
import type { Website } from './Websites';

import { SiteUsersSettings } from './Users';
export { UsersSettings } from './Users';

export function SettingsLayout() {
  const user = getStoredUser();
  return (
    <div className="page settings">
      <div className="page-header">
        <h1>{t('Settings')}</h1>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav">
          {user?.isAdmin && (
            <NavLink to="/settings/websites" className="nav-item">
              {t('Websites')}
            </NavLink>
          )}
          {user?.isAdmin && (
            <NavLink to="/settings/users" className="nav-item">
              {t('Users')}
            </NavLink>
          )}
          {user?.isAdmin && (
            <>
              <NavLink to="/settings/bots" className="nav-item">
                {t('Bot filter')}
              </NavLink>
              <NavLink to="/settings/monitoring" className="nav-item">
                {t('Monitoring')}
              </NavLink>
              <NavLink to="/settings/search" className="nav-item">
                {t('Search engines')}
              </NavLink>
              <NavLink to="/settings/alerts" className="nav-item">
                {t('Alerts')}
              </NavLink>
              <NavLink to="/settings/email" className="nav-item">
                {t('Email')}
              </NavLink>
              <NavLink to="/settings/incidents" className="nav-item">
                {t('Incident categories')}
              </NavLink>
              <NavLink to="/settings/branding" className="nav-item">
                {t('Branding')}
              </NavLink>
            </>
          )}
          <NavLink to="/settings/profile" className="nav-item">
            {t('Profile')}
          </NavLink>
        </nav>
        <div className="settings-content">
          <Outlet />
        </div>
      </div>
    </div>
  );
}

/** Fills `{name}` placeholders of a translated sentence with JSX (links, code, bold). */
function rich(text: string, parts: Record<string, ReactNode>): ReactNode {
  return text.split(/\{(\w+)\}/).map((piece, i) => <Fragment key={i}>{i % 2 ? parts[piece] : piece}</Fragment>);
}

function domainsToText(list?: string[]) {
  return (list ?? []).join('\n');
}

function roleLabel(role: string | undefined) {
  if (role === 'admin') return t('Admin');
  if (role === 'user') return t('User');
  return role ?? '';
}

function botModeLabel(mode: string | undefined) {
  if (mode === 'balanced') return t('Balanced');
  if (mode === 'off') return t('Off (raw data)');
  return t('Strict');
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
  const admin = !!getStoredUser()?.isAdmin;
  const { data: globalSettings } = useApi<{ defaultBotFilter: 'strict' | 'balanced' | 'off' }>(
    !initial?.defaultBotFilter && admin ? '/settings' : null,
  );
  const defaultBotFilter = initial?.defaultBotFilter ?? globalSettings?.defaultBotFilter ?? 'strict';
  const [name, setName] = useState(initial?.name ?? '');
  const [domain, setDomain] = useState(initial?.domain ?? '');
  const [id, setId] = useState('');
  const [allowed, setAllowed] = useState(domainsToText(initial?.allowedDomains));
  const [customBotFilter, setCustomBotFilter] = useState(!!initial?.customBotFilter);
  const [botFilter, setBotFilter] = useState<'strict' | 'balanced' | 'off'>(initial?.botFilter ?? defaultBotFilter);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!customBotFilter) setBotFilter(defaultBotFilter);
  }, [defaultBotFilter, customBotFilter]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = {
        name,
        domain,
        allowedDomains: allowed,
        customBotFilter,
        botFilter: customBotFilter ? botFilter : defaultBotFilter,
        ...(showId && id ? { id } : {}),
      };
      const w = await post<Website>(initial?.id ? `/websites/${initial.id}` : '/websites', body);
      window.dispatchEvent(new Event('rt:website-changed'));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      onSaved(w);
    } catch (err) {
      setError(t((err as ApiError).message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="form" onSubmit={submit}>
      <label>
        {t('Name')}
        <input value={name} onChange={e => setName(e.target.value)} required maxLength={100} />
      </label>
      <label>
        {t('Domain')}
        <input value={domain} onChange={e => setDomain(e.target.value)} placeholder="example.com" />
      </label>
      {showId && (
        <label>
          {t('Website ID')}{' '}
          <span className="muted small">
            {t('(optional — paste an existing Umami website ID to keep your tracking code)')}
          </span>
          <input value={id} onChange={e => setId(e.target.value)} placeholder={t('auto-generated')} className="mono" />
        </label>
      )}
      <label>
        {t('Allowed domains')}{' '}
        <span className="muted small">{t('(optional — one per line; use *.example.com for subdomains)')}</span>
        <textarea
          rows={3}
          value={allowed}
          onChange={e => setAllowed(e.target.value)}
          placeholder={'example.com\n*.example.com'}
        />
        <span className="hint">
          {t(
            "When set, events are only accepted if the page hostname (and the browser's Origin header) matches. Protects against a leaked website ID being used on other sites. Leave empty to accept all.",
          )}
        </span>
      </label>
      <div className="monitor-block">
        <div>
          <b>{t('Bot filter')}</b>{' '}
          <span className="muted small">{t('Default view for this website and its public share link')}</span>
        </div>
        {!customBotFilter && (
          <p className="muted small">
            {t('Uses platform-wide setting ({mode}).', { mode: botModeLabel(defaultBotFilter) })}{' '}
            {admin && <Link to="/settings/bots">{t('Change default')}</Link>}
          </p>
        )}
        <label className="check small">
          <input
            type="checkbox"
            checked={customBotFilter}
            onChange={e => {
              setCustomBotFilter(e.target.checked);
              if (!e.target.checked) setBotFilter(defaultBotFilter);
            }}
          />
          <span>{t('Custom setting for this website (optional)')}</span>
          {customBotFilter && (
            <span className="muted">({t('Platform default: {value}', { value: botModeLabel(defaultBotFilter) })})</span>
          )}
        </label>
        {customBotFilter && (
          <div className="monitor-override">
            <select value={botFilter} onChange={e => setBotFilter(e.target.value as 'strict' | 'balanced' | 'off')}>
              <option value="strict">{t('Strict (recommended) — only real visitors')}</option>
              <option value="balanced">{t('Balanced — hide clear bots & mass requests')}</option>
              <option value="off">{t('Off — show all unfiltered visits')}</option>
            </select>
          </div>
        )}
      </div>
      <ErrorMessage error={error ? new Error(error) : null} />
      <div className="row gap">
        <button className="button primary" disabled={busy}>
          {initial?.id ? t('Save') : t('Add website')}
        </button>
        {saved && <span className="muted">{t('Saved.')}</span>}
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
        <h2>{t('Websites')}</h2>
        <button className="button primary" onClick={() => setParams({ add: '1' })}>
          {t('+ Add website')}
        </button>
      </div>
      {getStoredUser()?.isAdmin && <Migration onChange={reload} />}
      <ErrorMessage error={error} />
      {!data && loading && <Loading />}
      {data && data.data.length === 0 && <Empty>{t('No websites yet.')}</Empty>}
      {data && data.data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
          <thead>
            <tr>
              <th>{t('Name')}</th>
              <th>{t('Domain')}</th>
              <th>{t('Restricted to')}</th>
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
                <td className="muted small">{w.allowedDomains.length ? w.allowedDomains.join(', ') : t('any domain')}</td>
                <td className="right">
                  <Link className="button small" to={`/websites/${w.id}/settings`}>
                    {t('Edit')}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
      {adding && (
        <Modal onClose={() => setParams({})}>
          <h2>{t('Add website')}</h2>
          <WebsiteForm
            showId
            onSaved={w => {
              reload();
              setParams({});
              navigate(`/websites/${w.id}/settings?tab=code`);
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
  const counts = t('{websites} websites, {sessions} sessions, {events} events', {
    websites: data.websites.toLocaleString(locale()),
    sessions: data.sessions.toLocaleString(locale()),
    events: data.events.toLocaleString(locale()),
  });
  const message = data.message ? t(data.message) : '';
  return (
    <div className={`banner ${data.state}`}>
      <b>{t('Umami import')}</b>{' '}
      {data.state === 'running' && <>{t('running ({step}) — {counts} so far…', { step: data.step ?? '', counts })}</>}
      {data.state === 'done' && (
        <>
          {t('finished.')} {message} {data.events > 0 && t('Imported {counts}.', { counts })}
        </>
      )}
      {data.state === 'error' && <>{t('failed: {message}', { message })}</>}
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
    if (confirm(t('Dismiss {label}? Its collected data is deleted and the ID is ignored from now on.', { label }))) {
      await post(`/websites/${d.id}/dismiss`);
      reload();
    }
  };

  return (
    <div className="migration">
      <ImportBanner />
      <div className="discover-row">
        <div>
          <b>{t('Discover website IDs')}</b>
          <div className="muted small">
            {t(
              'Accept events for unknown website IDs and list them below for approval. Turn this on while you point your old Umami domain at rustytracking; data is kept from the first request. Turn it off when you are done.',
            )}
          </div>
        </div>
        <label className="switch" title={discover ? t('On') : t('Off')}>
          <input type="checkbox" checked={discover} disabled={busy || !settings} onChange={toggle} />
          <span className="slider" />
        </label>
      </div>
      {found && found.length > 0 && (
        <div className="discovered">
          <h3>{t('Discovered websites')}</h3>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('Hostname')}</th>
                  <th>{t('Website ID')}</th>
                  <th className="num">{t('Visitors')}</th>
                  <th className="num">{t('Events')}</th>
                  <th>{t('Last seen')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {found.map(d => (
                  <tr key={d.id}>
                    <td>
                      <b>{d.hostname || t('unknown')}</b>
                    </td>
                    <td className="mono small">{d.id}</td>
                    <td className="num">{d.visitors.toLocaleString(locale())}</td>
                    <td className="num">{d.events.toLocaleString(locale())}</td>
                    <td className="muted nowrap">{d.lastSeen ? new Date(d.lastSeen).toLocaleString(locale()) : '—'}</td>
                    <td className="right nowrap">
                      <button
                        className="button small primary"
                        onClick={() => {
                          setApproving(d);
                          setName(d.hostname || '');
                        }}
                      >
                        {t('Approve')}
                      </button>{' '}
                      <button className="button small" onClick={() => dismiss(d)}>
                        {t('Dismiss')}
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
            <h2>{t('Approve website')}</h2>
            <p className="muted">
              <span className="mono small">{approving.id}</span>
              <br />
              {t('The {visitors} visitors and {events} events collected so far are kept.', {
                visitors: approving.visitors.toLocaleString(locale()),
                events: approving.events.toLocaleString(locale()),
              })}
            </p>
            <label>
              {t('Name')}
              <input value={name} onChange={e => setName(e.target.value)} required autoFocus />
            </label>
            <button className="button primary">{t('Approve and track')}</button>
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
      setError(t((err as Error).message));
    }
  };
  const remove = async (g: Goal) => {
    if (!confirm(t('Delete goal "{name}"? Collected data is kept; only the goal is removed.', { name: g.name }))) return;
    await del(`/websites/${websiteId}/goals/${g.id}`);
    reload();
  };

  return (
    <div className="form goals-settings">
      <p className="muted">
        {t(
          'Mark custom events or pages as conversions. A visitor counts as converted when a visit reaches one of them. The Conversions page shows the conversion rate and which channels, referrers, campaigns and keywords bring converting visitors. Goals also apply to data collected before they were added.',
        )}
      </p>
      {goals && goals.length > 0 && (
        <div className="goal-list">
          {goals.map(g => (
            <div key={g.id} className="goal-item">
              <span className={`badge${g.type === 'event' ? ' event' : ''}`}>{g.type === 'event' ? t('Event') : t('Page')}</span>
              <b>{g.name}</b>
              {g.name !== g.value && <span className="muted mono small">{g.value}</span>}
              <button className="button small danger" onClick={() => remove(g)}>
                {t('Delete')}
              </button>
            </div>
          ))}
        </div>
      )}
      <h3>{t('Add goal')}</h3>
      <form className="goal-form" onSubmit={add}>
        <select value={type} onChange={e => setType(e.target.value as 'event' | 'path')}>
          <option value="event">{t('Custom event')}</option>
          <option value="path">{t('Page visited')}</option>
        </select>
        <input
          list={`goal-values-${type}`}
          placeholder={type === 'event' ? t('Event name, e.g. contact-submit') : t('Path, e.g. /thank-you or /booking/*')}
          value={value}
          onChange={e => setValue(e.target.value)}
          required
        />
        <input placeholder={t('Name (optional)')} value={name} onChange={e => setName(e.target.value)} />
        <button className="button primary" type="submit">
          {t('Add')}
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
        {rich(
          t(
            'Use {star} in paths as a wildcard. Clicks on phone or e-mail links can be goals too: add {attr} to the {link} link and use {call} as the event.',
          ),
          {
            star: <code>*</code>,
            attr: <code>data-umami-event="call"</code>,
            link: <code>&lt;a href="tel:…"&gt;</code>,
            call: <code>call</code>,
          },
        )}
      </p>
    </div>
  );
}

const WEBSITE_TABS = [
  ['details', 'Details'],
  ['code', 'Tracking code'],
  ['goals', 'Goals'],
  ['monitoring', 'Monitoring'],
  ['users', 'Users'],
  ['data', 'Data'],
];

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
      navigate('/websites');
    }
  };

  return (
    <div>
      <div className="page-header">
        <h1>{t('Site settings')}</h1>
      </div>
      <div className="tabs">
        {WEBSITE_TABS.map(([id, label]) => (
          <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setParams({ tab: id })}>
            {t(label)}
          </button>
        ))}
      </div>

      {tab === 'details' && (
        <>
          <label className="form">
            {t('Website ID')}
            <CopyField value={website.id} />
          </label>
          <WebsiteForm initial={website} onSaved={() => reload()} />
        </>
      )}

      {tab === 'code' && (
        <div className="form">
          <p>
            {rich(
              t(
                'Add this snippet to the {head} of your website. It is compatible with the Umami tracker, so existing {data} options, {track} and {identify} work unchanged.',
              ),
              {
                head: <code>&lt;head&gt;</code>,
                data: <code>data-*</code>,
                track: <code>umami.track()</code>,
                identify: <code>umami.identify()</code>,
              },
            )}
          </p>
          <textarea className="code" readOnly rows={3} value={trackingCode(website.id)} onFocus={e => e.target.select()} />
          <h3>{t('Custom events')}</h3>
          <pre className="code">{`<button data-umami-event="signup" data-umami-event-plan="pro">Sign up</button>

<script>
  umami.track('download', { file: 'report.pdf' });
  umami.identify('user-123', { plan: 'pro' });
</script>`}</pre>
          <h3>{t('Useful options')}</h3>
          <ul className="muted">
            <li>
              <code>data-domains="example.com"</code> — {t('only track on these hostnames (client side)')}
            </li>
            <li>
              <code>data-exclude-search="true"</code> / <code>data-exclude-hash="true"</code>
            </li>
            <li>
              <code>data-do-not-track="true"</code> — {t("respect the browser's Do Not Track setting")}
            </li>
            <li>
              <code>data-tag="v2"</code> — {t('tag events, e.g. for A/B tests')}
            </li>
            <li>
              <code>data-auto-track="false"</code> — {t('disable automatic page views')}
            </li>
          </ul>
        </div>
      )}

      {tab === 'goals' && <GoalsSettings websiteId={websiteId} />}
      {tab === 'monitoring' && <MonitorSettings websiteId={websiteId} />}
      {tab === 'users' && <SiteUsersSettings websiteId={websiteId} />}

      {tab === 'data' && (
        <div className="danger-zone">
          <div className="danger-row">
            <div>
              <b>{t('Reset website')}</b>
              <div className="muted small">{t('Delete all collected data for this website. The website and its ID stay.')}</div>
            </div>
            <button className="button danger" onClick={() => setConfirm('reset')}>
              {t('Reset')}
            </button>
          </div>
          <div className="danger-row">
            <div>
              <b>{t('Delete website')}</b>
              <div className="muted small">{t('Delete the website and all of its data.')}</div>
            </div>
            <button className="button danger" onClick={() => setConfirm('delete')}>
              {t('Delete')}
            </button>
          </div>
        </div>
      )}

      {confirm && (
        <Modal onClose={() => setConfirm(null)}>
          <h2>{confirm === 'reset' ? t('Reset website') : t('Delete website')}</h2>
          <p>
            {rich(
              confirm === 'reset'
                ? t('This permanently deletes all data of {name} and cannot be undone. Type {name} to confirm.')
                : t('This permanently deletes {name} and cannot be undone. Type {name} to confirm.'),
              { name: <b>{website.name}</b> },
            )}
          </p>
          <input value={typed} onChange={e => setTyped(e.target.value)} autoFocus />
          <div className="row gap end" style={{ marginTop: 16 }}>
            <button className="button" onClick={() => setConfirm(null)}>
              {t('Cancel')}
            </button>
            <button className="button danger" disabled={typed !== website.name} onClick={doConfirm}>
              {confirm === 'reset' ? t('Reset') : t('Delete')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ThemeSwitch() {
  const [theme, set] = useState<Theme>(getTheme);
  return (
    <label>
      {t('Theme')}
      <select
        value={theme}
        onChange={e => {
          const v = e.target.value as Theme;
          set(v);
          setTheme(v);
        }}
      >
        <option value="dark">{t('Dark (default)')}</option>
        <option value="light">{t('Light')}</option>
      </select>
    </label>
  );
}

function LanguageSwitch() {
  return (
    <label>
      {t('Language')}
      <select value={getLang()} onChange={e => setLang(e.target.value as Lang)}>
        {LANGS.map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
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
      setMsg({ ok: false, text: t('Passwords do not match.') });
      return;
    }
    try {
      const res = await post('/me/password', { currentPassword: current, newPassword: next });
      setAuth(res.token, user);
      setMsg({ ok: true, text: t('Password changed.') });
      setCurrent('');
      setNext('');
      setConfirmPw('');
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
    }
  };

  return (
    <div>
      <div className="section-header">
        <h2>{t('Profile')}</h2>
      </div>
      <div className="form">
        <label>
          {t('Username')}
          <input value={user?.username ?? ''} readOnly />
        </label>
        <label>
          {t('Role')}
          <input value={roleLabel(user?.role)} readOnly />
        </label>
        <ThemeSwitch />
        <LanguageSwitch />
      </div>
      <h3>{t('Change password')}</h3>
      <form className="form" onSubmit={submit}>
        <label>
          {t('Current password')}
          <input type="password" value={current} onChange={e => setCurrent(e.target.value)} required autoComplete="current-password" />
        </label>
        <label>
          {t('New password')}
          <input type="password" value={next} onChange={e => setNext(e.target.value)} required minLength={8} autoComplete="new-password" />
        </label>
        <label>
          {t('Confirm new password')}
          <input type="password" value={confirmPw} onChange={e => setConfirmPw(e.target.value)} required minLength={8} autoComplete="new-password" />
        </label>
        {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}
        <button className="button primary">{t('Change password')}</button>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Monitoring (per website)
// ---------------------------------------------------------------------------

const UNITS = [
  { id: 's', label: 'seconds', mult: 1 },
  { id: 'm', label: 'minutes', mult: 60 },
  { id: 'h', label: 'hours', mult: 3600 },
  { id: 'd', label: 'days', mult: 86400 },
] as const;

const NICE_INTERVALS = [30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 259200, 604800];

function splitInterval(seconds: number) {
  const unit = [...UNITS].reverse().find(u => seconds % u.mult === 0) ?? UNITS[0];
  return { amount: seconds / unit.mult, unit: unit.id as string };
}

function formatInterval(seconds: number) {
  const { amount, unit } = splitInterval(seconds);
  if (amount === 1) {
    if (unit === 'm') return t('every minute');
    if (unit === 'h') return t('every hour');
    if (unit === 'd') return t('every day');
    return `${t('every')} 1 s`;
  }
  const label = UNITS.find(u => u.id === unit)!.label;
  return `${t('every')} ${amount} ${t(label)}`;
}

function strategyLabel(strategy: string) {
  if (strategy === 'desktop') return t('Desktop');
  if (strategy === 'both') return t('Mobile and desktop');
  return t('Mobile');
}

function IntervalInput({ value, onChange, min, max }: { value: number; onChange: (s: number) => void; min: number; max: number }) {
  const { amount, unit } = splitInterval(value);
  const set = (a: number, u: string) => {
    const m = UNITS.find(x => x.id === u)!.mult;
    onChange(Math.min(max, Math.max(min, Math.round(a * m))));
  };
  return (
    <span className="interval-input">
      <span className="muted">{t('every')}</span>
      <input type="number" min={1} value={amount} onChange={e => set(Number(e.target.value) || 1, unit)} />
      <select value={unit} onChange={e => set(amount, e.target.value)}>
        {UNITS.map(u => (
          <option key={u.id} value={u.id}>
            {t(u.label)}
          </option>
        ))}
      </select>
      <input
        type="range"
        min={Math.log(min)}
        max={Math.log(max)}
        step="any"
        value={Math.log(value)}
        onChange={e => {
          const s = Math.exp(Number(e.target.value));
          const options = NICE_INTERVALS.filter(n => n >= min && n <= max);
          onChange(options.reduce((a, b) => (Math.abs(Math.log(b / s)) < Math.abs(Math.log(a / s)) ? b : a)));
        }}
      />
    </span>
  );
}

type MonitorConfig = {
  url: string;
  uptimeOn: boolean;
  customUptime: boolean;
  uptimeInterval: number;
  speedOn: boolean;
  customSpeed: boolean;
  speedInterval: number;
  speedStrategy: string;
  defaultUptimeInterval: number;
  defaultSpeedInterval: number;
  defaultSpeedStrategy: string;
  speedError: string | null;
  pagespeedKeySet: boolean;
  alertsConfigured: boolean;
};

function MonitorSettings({ websiteId }: { websiteId: string }) {
  const { data, reload } = useApi<MonitorConfig>(`/websites/${websiteId}/monitor`);
  const [form, setForm] = useState<MonitorConfig | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (data) setForm(data);
  }, [data]);
  if (!form) return <Loading />;
  const set = (patch: Partial<MonitorConfig>) => setForm({ ...form, ...patch });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await post(`/websites/${websiteId}/monitor`, form);
      window.dispatchEvent(new Event('rt:website-changed'));
      setMsg({ ok: true, text: t('Saved.') });
      reload();
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
    }
  };
  const admin = !!getStoredUser()?.isAdmin;
  return (
    <form className="form monitor-form" onSubmit={save}>
      <p className="muted small">
        {t(
          'Both are off by default, so drafts and demo sites are never checked. When on, this website uses the platform-wide settings unless you optionally override them below.',
        )}
      </p>
      <label>
        {t('URL to check')}
        <input value={form.url} onChange={e => set({ url: e.target.value })} placeholder="https://example.com" required />
      </label>

      <div className="monitor-block">
        <label className="check">
          <input type="checkbox" checked={form.uptimeOn} onChange={e => set({ uptimeOn: e.target.checked })} />
          <b>{t('Uptime')}</b>
          <span className="muted">{t('Request the URL regularly, record response time and outages')}</span>
        </label>
        {form.uptimeOn && (
          <>
            {!form.customUptime && (
              <p className="muted small">
                {t('Uses platform-wide setting ({interval}).', { interval: formatInterval(form.defaultUptimeInterval) })}{' '}
                {admin && <Link to="/settings/monitoring">{t('Change default')}</Link>}
              </p>
            )}
            <label className="check small">
              <input
                type="checkbox"
                checked={form.customUptime}
                onChange={e =>
                  set({
                    customUptime: e.target.checked,
                    uptimeInterval: e.target.checked ? form.uptimeInterval || form.defaultUptimeInterval : form.defaultUptimeInterval,
                  })
                }
              />
              <span>{t('Custom interval for this website (optional)')}</span>
              {form.customUptime && (
                <span className="muted">
                  ({t('Platform default: {value}', { value: formatInterval(form.defaultUptimeInterval) })})
                </span>
              )}
            </label>
            {form.customUptime && (
              <div className="monitor-override">
                <IntervalInput value={form.uptimeInterval} onChange={v => set({ uptimeInterval: v })} min={30} max={86400} />
              </div>
            )}
            <p className="muted small">
              {form.alertsConfigured ? (
                t('Alerts are sent when the site fails two checks in a row, and again when it is back.')
              ) : (
                <>
                  {t('No alert channel set up yet.')}{' '}
                  {admin ? (
                    <Link to="/settings/alerts">{t('Add a webhook or e-mail')}</Link>
                  ) : (
                    t('Ask an admin to add a webhook or e-mail.')
                  )}
                </>
              )}
            </p>
          </>
        )}
      </div>

      <div className="monitor-block">
        <label className="check">
          <input type="checkbox" checked={form.speedOn} onChange={e => set({ speedOn: e.target.checked })} />
          <b>PageSpeed</b>
          <span className="muted">{t('Google PageSpeed Insights scores and load times')}</span>
        </label>
        {form.speedOn && (
          <>
            {!form.customSpeed && (
              <p className="muted small">
                {t('Uses platform-wide setting ({interval} · {device}).', {
                  interval: formatInterval(form.defaultSpeedInterval),
                  device: strategyLabel(form.defaultSpeedStrategy),
                })}{' '}
                {admin && <Link to="/settings/monitoring">{t('Change default')}</Link>}
              </p>
            )}
            <label className="check small">
              <input
                type="checkbox"
                checked={form.customSpeed}
                onChange={e =>
                  set({
                    customSpeed: e.target.checked,
                    speedInterval: e.target.checked ? form.speedInterval || form.defaultSpeedInterval : form.defaultSpeedInterval,
                    speedStrategy: e.target.checked ? form.speedStrategy || form.defaultSpeedStrategy : form.defaultSpeedStrategy,
                  })
                }
              />
              <span>{t('Custom settings for this website (optional)')}</span>
              {form.customSpeed && (
                <span className="muted">
                  ({t('Platform default: {value}', {
                    value: `${formatInterval(form.defaultSpeedInterval)} · ${strategyLabel(form.defaultSpeedStrategy)}`,
                  })})
                </span>
              )}
            </label>
            {form.customSpeed && (
              <div className="monitor-override">
                <IntervalInput value={form.speedInterval} onChange={v => set({ speedInterval: v })} min={30} max={604800} />
                <label className="inline">
                  {t('Device')}
                  <select value={form.speedStrategy} onChange={e => set({ speedStrategy: e.target.value })}>
                    <option value="mobile">{t('Mobile')}</option>
                    <option value="desktop">{t('Desktop')}</option>
                    <option value="both">{t('Mobile and desktop')}</option>
                  </select>
                </label>
              </div>
            )}
            {!form.pagespeedKeySet && (
              <p className="muted small">
                {t('PageSpeed needs a Google API key (free); without one, requests usually fail because the shared quota is used up.')}{' '}
                {admin ? (
                  <Link to="/settings/monitoring">{t('Add a PageSpeed API key')}</Link>
                ) : (
                  t('Ask an admin to add a PageSpeed API key.')
                )}
              </p>
            )}
            {form.speedError && <div className="error-message">{t('Last run failed: {error}', { error: t(form.speedError) })}</div>}
          </>
        )}
      </div>

      {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}
      <div>
        <button className="button primary" type="submit">
          {t('Save')}
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Monitoring, alerts and e-mail (admin)
// ---------------------------------------------------------------------------

type AlertSettings = {
  pagespeedKeySet: boolean;
  uptimeInterval: number;
  speedInterval: number;
  speedStrategy: string;
  webhook: string;
  emails: string;
  emailConfigured: boolean;
};

type Msg = { ok: boolean; text: string } | null;

export function BotFilterSettings() {
  const { data, reload } = useApi<{ defaultBotFilter: 'strict' | 'balanced' | 'off' }>('/settings');
  const [mode, setMode] = useState<'strict' | 'balanced' | 'off'>('strict');
  const [msg, setMsg] = useState<Msg>(null);
  useEffect(() => {
    if (data?.defaultBotFilter) setMode(data.defaultBotFilter);
  }, [data]);
  if (!data) return <Loading />;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await post('/settings', { defaultBotFilter: mode });
      window.dispatchEvent(new Event('rt:website-changed'));
      reload();
      setMsg({ ok: true, text: t('Saved.') });
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
    }
  };
  const options: { id: 'strict' | 'balanced' | 'off'; title: string; desc: string }[] = [
    {
      id: 'strict',
      title: 'Strict (recommended)',
      desc: 'Shows only real visitors — hides automated traffic and brief visits without any interaction.',
    },
    {
      id: 'balanced',
      title: 'Balanced',
      desc: 'Hides clearly recognizable bots and automated mass requests.',
    },
    {
      id: 'off',
      title: 'Off (raw data)',
      desc: 'Shows all unfiltered visits including bots and automated checks.',
    },
  ];
  return (
    <form className="form monitor-form" onSubmit={save}>
      <p className="muted small">
        {rich(
          t(
            'Applies by default to all websites and public share links (unless a website sets its own override under {where}). Stored data is never deleted — you or your clients can switch modes anytime in the top-right bar.',
          ),
          { where: <b>{t('Site settings → Details')}</b> },
        )}
      </p>
      {options.map(o => (
        <label key={o.id} className="monitor-block" style={{ cursor: 'pointer' }}>
          <span className="row gap">
            <input type="radio" name="defaultBotFilter" checked={mode === o.id} onChange={() => setMode(o.id)} />
            <b>{t(o.title)}</b>
          </span>
          <p className="muted small">{t(o.desc)}</p>
        </label>
      ))}
      {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}
      <div>
        <button className="button primary" type="submit">
          {t('Save')}
        </button>
      </div>
    </form>
  );
}

export function MonitoringSettings() {
  const { data, reload } = useApi<AlertSettings>('/settings/monitoring');
  const [uptimeInterval, setUptimeInterval] = useState(60);
  const [speedInterval, setSpeedInterval] = useState(86400);
  const [speedStrategy, setSpeedStrategy] = useState('mobile');
  const [key, setKey] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  useEffect(() => {
    if (data) {
      setUptimeInterval(data.uptimeInterval);
      setSpeedInterval(data.speedInterval);
      setSpeedStrategy(data.speedStrategy);
    }
  }, [data]);
  if (!data) return <Loading />;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      const body: Record<string, unknown> = { uptimeInterval, speedInterval, speedStrategy };
      if (key.trim()) body.pagespeedKey = key.trim();
      await post('/settings/monitoring', body);
      setKey('');
      reload();
      setMsg({ ok: true, text: t('Saved.') });
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
    }
  };
  const removeKey = async () => {
    setMsg(null);
    try {
      await post('/settings/monitoring', { pagespeedKey: '' });
      setKey('');
      reload();
      setMsg({ ok: true, text: t('Key removed.') });
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
    }
  };
  return (
    <form className="form monitor-form" onSubmit={save}>
      <p className="muted small">
        {rich(
          t(
            'Uptime and PageSpeed are turned on per website under {where}. By default, all enabled websites use the intervals below (individual websites can optionally override them).',
          ),
          { where: <b>{t('Site settings → Monitoring')}</b> },
        )}
      </p>

      <h3>{t('Default intervals')}</h3>
      <div className="monitor-block">
        <div>
          <b>{t('Uptime')}</b>{' '}
          <span className="muted small">{t('Default check interval for websites without a custom override')}</span>
        </div>
        <IntervalInput value={uptimeInterval} onChange={setUptimeInterval} min={30} max={86400} />
      </div>

      <div className="monitor-block">
        <div>
          <b>PageSpeed</b>{' '}
          <span className="muted small">{t('Default measurement interval and device for websites without a custom override')}</span>
        </div>
        <IntervalInput value={speedInterval} onChange={setSpeedInterval} min={30} max={604800} />
        <label className="inline">
          {t('Device')}
          <select value={speedStrategy} onChange={e => setSpeedStrategy(e.target.value)}>
            <option value="mobile">{t('Mobile')}</option>
            <option value="desktop">{t('Desktop')}</option>
            <option value="both">{t('Mobile and desktop')}</option>
          </select>
        </label>
      </div>

      <h3>Google PageSpeed</h3>
      <label>
        {t('API key')}
        <input
          type="password"
          value={key}
          onChange={e => setKey(e.target.value)}
          placeholder={
            data.pagespeedKeySet
              ? t('•••••••• saved, type to replace')
              : t('From the Google Cloud console (PageSpeed Insights API)')
          }
          autoComplete="off"
        />
      </label>
      <p className="muted small">{t('Free. Without a key, requests share Google’s anonymous quota and usually fail.')}</p>
      {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}
      <div className="row gap">
        <button className="button primary" type="submit">
          {t('Save')}
        </button>
        {data.pagespeedKeySet && (
          <button type="button" className="button" onClick={removeKey}>
            {t('Remove key')}
          </button>
        )}
      </div>
    </form>
  );
}

export function AlertsSettings() {
  const { data, reload } = useApi<AlertSettings>('/settings/monitoring');
  const [form, setForm] = useState<AlertSettings | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  useEffect(() => {
    if (data) setForm(data);
  }, [data]);
  if (!form) return <Loading />;
  const set = (patch: Partial<AlertSettings>) => setForm({ ...form, ...patch });
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    setMsg(null);
    try {
      await post('/settings/monitoring', { webhook: form.webhook, emails: form.emails });
      reload();
      setMsg({ ok: true, text: t('Saved.') });
      return true;
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
      return false;
    }
  };
  const test = async () => {
    if (!(await save())) return;
    try {
      const r = await post<{ ok: boolean; errors: string[] }>('/settings/monitoring/test');
      setMsg(r.ok ? { ok: true, text: t('Test alert sent.') } : { ok: false, text: r.errors.map(x => t(x)).join(' · ') });
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
    }
  };
  return (
    <form className="form" onSubmit={save}>
      <p className="muted small">
        {t('Sent for every website with uptime monitoring when it fails two checks in a row, and again when it is back.')}
      </p>
      <label>
        {t('Webhook URL')}
        <input value={form.webhook} onChange={e => set({ webhook: e.target.value })} placeholder="Slack, Discord, ntfy, n8n, ..." />
      </label>
      <label>
        {t('E-mail recipients')}
        <input value={form.emails} onChange={e => set({ emails: e.target.value })} placeholder="ops@example.com, me@example.com" />
      </label>
      {form.emails.trim() !== '' && !form.emailConfigured && (
        <p className="muted small">
          {rich(t('E-mail sending is not set up yet: {link}'), {
            link: <Link to="/settings/email">{t('set up e-mail')}</Link>,
          })}
        </p>
      )}
      {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}
      <div className="row gap">
        <button className="button primary" type="submit">
          {t('Save')}
        </button>
        <button className="button" type="button" onClick={test}>
          {t('Send test alert')}
        </button>
      </div>
    </form>
  );
}

type EmailConfig = {
  host: string;
  port: number;
  user: string;
  passSet: boolean;
  from: string;
  security: string;
  configured: boolean;
};

export function EmailSettings() {
  const { data, reload } = useApi<EmailConfig>('/settings/email');
  const [form, setForm] = useState<EmailConfig | null>(null);
  const [pass, setPass] = useState('');
  const [to, setTo] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  useEffect(() => {
    if (data) setForm(data);
  }, [data]);
  if (!form) return <Loading />;
  const set = (patch: Partial<EmailConfig>) => setForm({ ...form, ...patch });
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    setMsg(null);
    try {
      await post('/settings/email', {
        host: form.host,
        port: form.port,
        user: form.user,
        from: form.from,
        security: form.security,
        ...(pass ? { pass } : {}),
      });
      setPass('');
      reload();
      setMsg({ ok: true, text: t('Saved.') });
      return true;
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
      return false;
    }
  };
  const test = async () => {
    if (!(await save())) return;
    try {
      const r = await post<{ ok: boolean; error?: string }>('/settings/email/test', { to });
      setMsg(
        r.ok
          ? { ok: true, text: t('Test e-mail sent to {to}.', { to }) }
          : { ok: false, text: r.error ? t(r.error) : t('Sending failed') },
      );
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
    }
  };
  const security = (v: string) => set({ security: v, port: v === 'tls' ? 465 : v === 'none' ? 25 : 587 });
  return (
    <form className="form" onSubmit={save}>
      <p className="muted small">{t('The SMTP server for every e-mail this instance sends, such as downtime alerts.')}</p>
      <div className="form-grid">
        <label>
          {t('SMTP server')}
          <input value={form.host} onChange={e => set({ host: e.target.value })} placeholder="smtp.example.com" />
        </label>
        <label>
          {t('Encryption')}
          <select value={form.security} onChange={e => security(e.target.value)}>
            <option value="starttls">STARTTLS</option>
            <option value="tls">TLS</option>
            <option value="none">{t('None')}</option>
          </select>
        </label>
        <label>
          {t('Port')}
          <input type="number" value={form.port} onChange={e => set({ port: Number(e.target.value) })} />
        </label>
        <label>
          {t('Username')}
          <input value={form.user} onChange={e => set({ user: e.target.value })} autoComplete="off" />
        </label>
        <label>
          {t('Password')}
          <input
            type="password"
            value={pass}
            onChange={e => setPass(e.target.value)}
            placeholder={form.passSet ? t('•••••••• saved') : ''}
            autoComplete="new-password"
          />
        </label>
        <label>
          {t('Sender')}
          <input value={form.from} onChange={e => set({ from: e.target.value })} placeholder="Analytics <noreply@example.com>" />
        </label>
      </div>
      {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}
      <div className="row gap">
        <button className="button primary" type="submit">
          {t('Save')}
        </button>
      </div>
      <h3>{t('Test')}</h3>
      <div className="row gap">
        <input value={to} onChange={e => setTo(e.target.value)} placeholder="you@example.com" type="email" style={{ maxWidth: 280 }} />
        <button className="button" type="button" onClick={test} disabled={!to.trim() || !form.host}>
          {t('Send test e-mail')}
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Branding / white label (admin)
// ---------------------------------------------------------------------------

/** Shown on the last page of client reports. */
function ContactSettings() {
  const { data, error } = useApi<{ contact: Contact }>('/settings');
  const [edited, setEdited] = useState<Contact | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const contact = edited ?? data?.contact;
  if (error) return <ErrorMessage error={error} />;
  if (!contact) return <Loading />;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await post('/settings', { contact });
      setMsg({ ok: true, text: t('Saved.') });
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
    }
  };
  const field = (key: keyof Contact) => ({
    value: contact[key],
    maxLength: 120,
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      setMsg(null);
      setEdited({ ...contact, [key]: e.target.value });
    },
  });
  return (
    <form className="form" onSubmit={save} style={{ marginTop: 32 }}>
      <h3>{t('Contact in reports')}</h3>
      <p className="muted">{t('Shown on the “Thank you” page of website reports. The e-mail address alone is enough. The company also stands on the cover and at the foot of every page if “My name and logo” is ticked in the report.')}</p>
      <label>
        {t('E-mail address')}
        <input type="email" placeholder="you@example.com" {...field('email')} />
      </label>
      <label>
        {t('Your name (optional)')}
        <input {...field('name')} />
      </label>
      <label>
        {t('Company (optional)')}
        <input {...field('company')} />
      </label>
      <label>
        {t('Website (optional)')}
        <input inputMode="url" autoCapitalize="none" placeholder="www.example.com" {...field('website')} />
      </label>
      {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}
      <div>
        <button className="button primary" type="submit">
          {t('Save')}
        </button>
      </div>
    </form>
  );
}

export function BrandingSettings() {
  return (
    <>
      <BrandForm />
      <ContactSettings />
    </>
  );
}

function BrandForm() {
  const brand = useBranding();
  const [name, setName] = useState<string | null>(null);
  const [logo, setLogo] = useState<string | null>(null);
  const [hideShared, setHideShared] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (brand && name === null) {
      setHideShared(!!brand.hideOnShared);
      setName(brand.name ?? '');
      setLogo(brand.logo ?? '');
    }
  }, [brand, name]);
  if (name === null || logo === null) return <Loading />;

  const pick = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 290_000) {
      setMsg({ ok: false, text: t('Please use an image under 300 KB (SVG or PNG work best).') });
      return;
    }
    const r = new FileReader();
    r.onload = () => setLogo(String(r.result));
    r.readAsDataURL(file);
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      // The installed app icon is rendered from the logo here, in the browser.
      const brandIcon = logo ? await makeAppIcon(logo).catch(() => undefined) : undefined;
      await post('/settings', { brandName: name, brandLogo: logo, brandIcon, brandHideShared: hideShared });
      refreshBranding();
      setMsg({ ok: true, text: t('Saved.') });
    } catch (err) {
      setMsg({ ok: false, text: t((err as Error).message) });
    }
  };
  return (
    <form className="form" onSubmit={save}>
      <p className="muted">
        {t(
          'Replace the name and logo in the sidebar, on the login page and on public share links. Leave both empty to use the default.',
        )}
      </p>
      <label>
        {t('Company name')}
        <input value={name} onChange={e => setName(e.target.value)} placeholder={t('e.g. Example Analytics')} maxLength={60} />
      </label>
      <div className="form-field">
        <span>{t('Logo')}</span>
        <div className="logo-picker">
          <div className="logo-preview">{logo ? <img src={logo} alt="" /> : <span className="muted small">{t('Default')}</span>}</div>
          <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif" onChange={e => pick(e.target.files?.[0])} />
          {logo && (
            <button type="button" className="button small" onClick={() => setLogo('')}>
              {t('Remove')}
            </button>
          )}
        </div>
      </div>
      <label className="inline-check">
        <input type="checkbox" checked={hideShared} onChange={e => setHideShared(e.target.checked)} />
        {t('Hide the brand on shared dashboards')}
      </label>
      <div className="brand-preview">
        <span className="muted small">{t('Preview')}</span>
        <div className="brand">
          {logo ? <img className="brand-logo" src={logo} alt="" style={{ height: 28 }} /> : null}
          {name ? (
            <span className="brand-name">{name}</span>
          ) : (
            !logo && (
              <span>
                <b>rusty</b>tracking
              </span>
            )
          )}
        </div>
      </div>
      {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}
      <div>
        <button className="button primary" type="submit">
          {t('Save')}
        </button>
      </div>
    </form>
  );
}
