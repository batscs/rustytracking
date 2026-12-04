import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, post, setAuth } from '../api';
import { Brand } from '../components/Brand';
import { t } from '../i18n';

export function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await post('/auth/login', { username, password });
      setAuth(res.token, res.user);
      navigate('/overview');
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 429
          ? t('Too many failed logins. Try again later.')
          : t('Incorrect username or password.'),
      );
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
        <label>
          {t('Username')}
          <input value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" autoFocus required />
        </label>
        <label>
          {t('Password')}
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        {error && <div className="error-message">{error}</div>}
        <button className="button primary block" disabled={busy}>
          {busy ? t('Logging in…') : t('Log in')}
        </button>
      </form>
    </div>
  );
}
