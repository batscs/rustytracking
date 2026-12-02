import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { post, setAuth } from '../api';
import { Logo } from '../components/Logo';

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
      navigate('/websites');
    } catch {
      setError('Incorrect username or password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="login-logo">
          <Logo size={72} />
          <h1>
            <b>rusty</b>tracking
          </h1>
        </div>
        <label>
          Username
          <input value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" autoFocus required />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        {error && <div className="error-message">{error}</div>}
        <button className="button primary block" disabled={busy}>
          {busy ? 'Logging in…' : 'Log in'}
        </button>
      </form>
    </div>
  );
}
