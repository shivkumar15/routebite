import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import PasswordInput from '../../components/common/PasswordInput.jsx';
import { useAuth } from '../../context/AuthContext.jsx';

export default function LoginPage() {
  const { user, loading, logout, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [form, setForm] = useState({ emailOrPhone: '', password: '' });
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState(false);

  const isFreshLogin = searchParams.get('fresh') === '1';
  const targetPath = location.state?.from ?? '/account';

  useEffect(() => {
    if (!loading && user && isFreshLogin) {
      setSwitchingAccount(true);
      logout()
        .catch(() => {})
        .finally(() => {
          setSwitchingAccount(false);
          const next = new URLSearchParams(searchParams);
          next.delete('fresh');
          setSearchParams(next, { replace: true });
        });
    }
  }, [isFreshLogin, loading, logout, searchParams, setSearchParams, user]);

  async function handleSwitchAccount() {
    setError('');
    setSwitchingAccount(true);
    try {
      await logout();
    } catch {
      setError('Could not sign out of the current session.');
    } finally {
      setSwitchingAccount(false);
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      await login(form);
      navigate(targetPath, { replace: true });
    } catch (requestError) {
      setError(requestError.response?.data?.error?.message ?? 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <Link className="brand-link" to="/">RouteBite</Link>
        <p className="eyebrow">Welcome back</p>
        <h1>Sign in</h1>

        {user && !isFreshLogin ? (
          <div className="account-section">
            <p className="form-intro">Signed in as <strong>{user.name}</strong>.</p>
            {error ? <p className="form-error">{error}</p> : null}
            <div className="account-action-row">
              <button
                className="primary-button"
                type="button"
                disabled={switchingAccount}
                onClick={() => navigate(targetPath, { replace: true })}
              >
                Continue
              </button>
              <button
                className="secondary-button"
                type="button"
                disabled={switchingAccount}
                onClick={handleSwitchAccount}
              >
                {switchingAccount ? 'Signing out…' : 'Sign in as someone else'}
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="form-intro">Order from the local food places you already know.</p>

            <form className="auth-form" onSubmit={handleSubmit}>
              <label>
                Email or phone
                <input
                  autoComplete="username"
                  value={form.emailOrPhone}
                  onChange={(event) => setForm({ ...form, emailOrPhone: event.target.value })}
                  placeholder="you@example.com or +919876543210"
                  required
                />
              </label>

              <label>
                Password
                <PasswordInput
                  autoComplete="current-password"
                  value={form.password}
                  onChange={(event) => setForm({ ...form, password: event.target.value })}
                  required
                />
              </label>

              {error ? <p className="form-error">{error}</p> : null}

              <button className="primary-button" disabled={submitting || switchingAccount} type="submit">
                {submitting ? 'Signing in…' : 'Sign in'}
              </button>
            </form>

            <p className="auth-switch">New to RouteBite? <Link to="/register">Create an account</Link></p>
          </>
        )}
      </section>
    </main>
  );
}
