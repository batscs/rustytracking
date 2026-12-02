import { FormEvent, useMemo, useState } from 'react';
import { del, getStoredUser, post, useApi } from '../api';
import { CopyField, ErrorMessage, Loading, Modal } from '../components/ui';
import { getLang, locale, t } from '../i18n';
import type { Website } from './Websites';

export type ManagedUser = {
  id: string;
  username: string;
  role: string;
  createdAt: string;
  email: string | null;
  websites: string[];
};

type InviteResult = { inviteUrl?: string; inviteSent?: boolean; inviteError?: string };

const roleLabel = (role: string) => (role === 'admin' ? t('Admin') : t('User'));

export function UsersSettings() {
  const { data, error, reload } = useApi<{ data: ManagedUser[] }>('/users');
  const { data: sites } = useApi<{ data: Website[] }>('/websites', { pageSize: 1000 });
  const [editing, setEditing] = useState<ManagedUser | 'new' | null>(null);
  const me = getStoredUser();
  const names = useMemo(() => new Map((sites?.data ?? []).map(w => [w.id, w.name])), [sites]);

  return (
    <div>
      <div className="section-header">
        <h2>{t('Users')}</h2>
        <button className="button primary" onClick={() => setEditing('new')}>
          {t('+ Add user')}
        </button>
      </div>
      <p className="muted">
        {t('Admins see and change everything. Users only see the websites assigned to them, read-only: no settings, sharing or monitoring setup.')}
      </p>
      <ErrorMessage error={error} />
      {!data && <Loading />}
      {data && (
        <table className="table users-table">
          <thead>
            <tr>
              <th>{t('Username')}</th>
              <th>{t('Role')}</th>
              <th>{t('Websites')}</th>
              <th>{t('Created')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.data.map(u => (
              <tr key={u.id}>
                <td>
                  <b>{u.username}</b>
                  {u.email && <div className="muted small">{u.email}</div>}
                </td>
                <td>{roleLabel(u.role)}</td>
                <td className="user-sites">
                  {u.role === 'admin' ? (
                    <span className="muted">{t('All')}</span>
                  ) : u.websites.length === 0 ? (
                    <span className="muted">{t('None yet')}</span>
                  ) : (
                    u.websites.map(id => names.get(id) ?? id).join(', ')
                  )}
                </td>
                <td className="muted nowrap">{new Date(u.createdAt).toLocaleDateString(locale())}</td>
                <td className="right nowrap">
                  <button className="button small" onClick={() => setEditing(u)}>
                    {t('Edit')}
                  </button>{' '}
                  {u.id !== me?.id && (
                    <button
                      className="button small danger"
                      onClick={async () => {
                        if (confirm(t('Delete user {username}? Their websites are transferred to you.', { username: u.username }))) {
                          await del(`/users/${u.id}`);
                          reload();
                        }
                      }}
                    >
                      {t('Delete')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing && (
        <Modal onClose={() => setEditing(null)} wide>
          <UserForm
            user={editing === 'new' ? null : editing}
            websites={sites?.data ?? []}
            onSaved={reload}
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

function UserForm({
  user,
  websites,
  onSaved,
  onDone,
}: {
  user: ManagedUser | null;
  websites: Website[];
  onSaved: () => void;
  onDone: () => void;
}) {
  const [username, setUsername] = useState(user?.username ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState(user?.role ?? 'user');
  const [selected, setSelected] = useState<Set<string>>(new Set(user?.websites ?? []));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<InviteResult | null>(null);

  const body = (extra: Record<string, unknown> = {}) => ({
    username,
    email,
    role,
    websites: [...selected],
    origin: location.origin,
    lang: getLang(),
    ...extra,
  });

  const run = async (fn: () => Promise<InviteResult | void>) => {
    setError('');
    setBusy(true);
    try {
      const res = await fn();
      if (res && (res.inviteUrl || res.inviteSent)) {
        setInvite(res);
        onSaved();
      } else onDone();
    } catch (err) {
      setError(t((err as Error).message));
    } finally {
      setBusy(false);
    }
  };

  /** Save; a new user without password gets an invitation link (sent by e-mail if asked). */
  const save = (sendInvite = false) =>
    run(async () => {
      if (user) {
        await post(`/users/${user.id}`, body({ password: password || undefined }));
        return;
      }
      return post<InviteResult>('/users', body({ password: sendInvite ? undefined : password || undefined, sendInvite }));
    });
  const reinvite = (sendInvite: boolean) =>
    run(async () => {
      await post(`/users/${user!.id}`, body({ password: undefined }));
      return post<InviteResult>(`/users/${user!.id}/invite`, { origin: location.origin, lang: getLang(), sendInvite });
    });

  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };

  if (invite) {
    return (
      <div className="form">
        <h2>{invite.inviteSent ? t('Invitation sent') : t('Invitation link')}</h2>
        {invite.inviteSent ? (
          <p>{t('{email} received an e-mail with a link to set a password.', { email })}</p>
        ) : (
          <>
            {invite.inviteError && <div className="error-message">{t(invite.inviteError)}</div>}
            <p className="muted">{t('Send this link to {username}; it lets them set their own password.', { username })}</p>
          </>
        )}
        {invite.inviteUrl && <CopyField value={invite.inviteUrl} />}
        <p className="muted small">{t('The link is valid for 7 days and works once.')}</p>
        <div>
          <button className="button primary" onClick={onDone}>
            {t('Done')}
          </button>
        </div>
      </div>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save(false);
  };
  const emailOk = /\S+@\S+/.test(email);

  return (
    <form className="form user-form" onSubmit={submit}>
      <h2>{user ? t('Edit user') : t('Add user')}</h2>
      <div className="form-grid">
        <label>
          {t('Username')}
          <input value={username} onChange={e => setUsername(e.target.value)} required autoFocus={!user} />
        </label>
        <label>
          {t('E-mail')}
          <input type="email" value={email} placeholder={t('optional, for invitations')} onChange={e => setEmail(e.target.value)} />
        </label>
      </div>
      <label>
        {t('Role')}
        <select value={role} onChange={e => setRole(e.target.value)}>
          <option value="user">{t('User — read-only access to the websites below')}</option>
          <option value="admin">{t('Admin — sees and changes everything')}</option>
        </select>
      </label>

      {role === 'user' && (
        <div className="form-field">
          <span>{t('Websites this user can see')}</span>
          {websites.length === 0 ? (
            <span className="muted small">{t('No websites yet.')}</span>
          ) : (
            <div className="user-site-picker">
              {websites.map(w => (
                <label key={w.id} className="check">
                  <input type="checkbox" checked={selected.has(w.id)} onChange={e => toggle(w.id, e.target.checked)} />
                  <span>
                    {w.name} <span className="muted small">{w.domain}</span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      <label>
        {t('Password')}{' '}
        <span className="muted small">{user ? t('(leave empty to keep)') : t('(or leave empty and send an invitation)')}</span>
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} minLength={8} autoComplete="new-password" />
      </label>

      <ErrorMessage error={error ? new Error(error) : null} />
      <div className="row gap wrap">
        {user ? (
          <>
            <button className="button primary" disabled={busy}>
              {t('Save')}
            </button>
            <span className="grow" />
            <button type="button" className="button" disabled={busy} onClick={() => reinvite(false)}>
              {t('Create password link')}
            </button>
            <button type="button" className="button" disabled={busy || !emailOk} onClick={() => reinvite(true)} title={emailOk ? undefined : t('Enter an e-mail address first')}>
              {t('Send invitation email')}
            </button>
          </>
        ) : (
          <>
            <button className="button primary" disabled={busy || !username.trim() || password.length < 8}>
              {t('Create user')}
            </button>
            <span className="muted small">{t('or')}</span>
            <button type="button" className="button" disabled={busy || !username.trim() || !emailOk} onClick={() => save(true)} title={emailOk ? undefined : t('Enter an e-mail address first')}>
              {t('Send invitation email')}
            </button>
            <button type="button" className="button" disabled={busy || !username.trim()} onClick={() => run(() => post<InviteResult>('/users', body({ password: undefined })))}>
              {t('Create invitation link')}
            </button>
          </>
        )}
      </div>
    </form>
  );
}
