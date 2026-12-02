import { FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { post, setAuth, useApi } from '../api';
import { Brand } from '../components/Brand';
import { t } from '../i18n';

/** Landing page of an invitation (or password) link: the user sets their own password. */
export function Invite() {
  const { token = '' } = useParams();
  const { data, error } = useApi<{ username: string }>(`/invite/${encodeURIComponent(token)}`);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (password !== repeat) {
      setErr(t('The passwords do not match.'));
      return;
    }
    setBusy(true);
    try {
      const res = await post(`/invite/${encodeURIComponent(token)}`, { password });
      setAuth(res.token, res.user);
      navigate('/overview');
    } catch (e) {
      setErr(t((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="login-logo">
          <Brand size={72} large />
        </div>
        {error ? (
          <>
            <div className="error-message">{t('This link is invalid or has expired.')}</div>
            <p className="muted small">{t('Ask the person who invited you for a new link.')}</p>
            <Link className="button block" to="/login">
              {t('Go to login')}
            </Link>
          </>
        ) : (
          <>
            <h2 className="invite-title">{t('Set your password')}</h2>
            <label>
              {t('Username')}
              <input value={data?.username ?? ''} readOnly autoComplete="username" />
            </label>
            <label>
              {t('New password')}
              <input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                autoComplete="new-password"
                minLength={8}
                required
                autoFocus
              />
            </label>
            <label>
              {t('Confirm new password')}
              <input type="password" value={repeat} onChange={e => setRepeat(e.target.value)} autoComplete="new-password" minLength={8} required />
            </label>
            <p className="muted small">{t('At least 8 characters.')}</p>
            {err && <div className="error-message">{err}</div>}
            <button className="button primary block" disabled={busy || !data}>
              {t('Save and log in')}
            </button>
          </>
        )}
      </form>
    </div>
  );
}
