import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../api/axios.js';
import { useAuth } from '../../context/AuthContext.jsx';

function formatDeviceLabel(userAgent = '') {
  const ua = String(userAgent);
  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  let os = '';
  if (/iPhone|iPad/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return os ? `${browser} on ${os}` : browser;
}

export default function AccountPage() {
  const { user, partner, logout, logoutAll, refreshSession } = useAuth();
  const navigate = useNavigate();
  const [otp, setOtp] = useState('');
  const [otpRequested, setOtpRequested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [sessions, setSessions] = useState([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [wallet, setWallet] = useState({ balancePaise: 0, transactions: [] });
  const [walletLoading, setWalletLoading] = useState(true);

  useEffect(() => {
    let active = true;
    api.get('/auth/sessions')
      .then(({ data }) => {
        if (active) setSessions(data.data?.sessions ?? []);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setSessionsLoading(false);
      });
    api.get('/wallet')
      .then(({ data }) => {
        if (active) {
          setWallet({
            balancePaise: data.balancePaise ?? 0,
            transactions: data.transactions ?? [],
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setWalletLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleLogout() {
    await logout();
    navigate('/', { replace: true });
  }

  async function handleLogoutAll() {
    setBusy(true);
    setError('');
    try {
      await logoutAll();
      navigate('/login', { replace: true });
    } catch {
      setError('Could not sign out of all devices.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeSession(sessionId, isCurrent) {
    setBusy(true);
    setError('');
    try {
      await api.delete(`/auth/sessions/${sessionId}`);
      if (isCurrent) {
        await logout();
        navigate('/login', { replace: true });
        return;
      }
      setSessions((current) => current.filter((item) => item.id !== sessionId));
    } catch {
      setError('Could not revoke device session.');
    } finally {
      setBusy(false);
    }
  }

  async function requestOtp() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { data } = await api.post('/auth/email-otp/request');
      setOtpRequested(true);
      setMessage(
        data.data.delivery === 'email'
          ? `Verification code sent to ${user.email}.`
          : 'Verification code generated.',
      );
    } catch (requestError) {
      setError(requestError.response?.data?.error?.message ?? 'Could not send a verification code.');
    } finally {
      setBusy(false);
    }
  }

  async function verifyOtp(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api.post('/auth/email-otp/verify', { otp });
      await refreshSession();
      setOtp('');
      setOtpRequested(false);
      setMessage('Email verified successfully.');
    } catch (requestError) {
      setError(requestError.response?.data?.error?.message ?? 'Could not verify the code.');
    } finally {
      setBusy(false);
    }
  }

  const isAdmin = user.role === 'ADMIN';
  const isApprovedPartner =
    !isAdmin && partner.exists && partner.verificationStatus === 'APPROVED';

  return (
    <main className="app-shell account-shell">
      <section className="account-card wide-account-card">
        <div className="account-heading">
          <div>
            <p className="eyebrow">Signed in</p>
            <h1>{user.name}</h1>
          </div>
          <Link className="secondary-link" to="/">Home</Link>
        </div>

        <dl className="account-details">
          <div><dt>Email</dt><dd>{user.email}</dd></div>
          <div><dt>Email verified</dt><dd>{user.emailVerified ? 'Yes' : 'Not yet'}</dd></div>
          <div><dt>Phone</dt><dd>{user.phone}</dd></div>
          <div><dt>Role</dt><dd>{user.role}</dd></div>
        </dl>

        {!user.emailVerified ? (
          <section className="account-section">
            <h2>Verify your email</h2>
            <p className="form-intro">
              RouteBite sends a 6-digit code to your account email. Email verification is required before a partner application can be approved.
            </p>
            {!otpRequested ? (
              <button className="primary-button" type="button" disabled={busy} onClick={requestOtp}>
                Send verification code
              </button>
            ) : (
              <form className="inline-form" onSubmit={verifyOtp}>
                <input
                  value={otp}
                  onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="6-digit OTP"
                  pattern="\d{6}"
                  required
                />
                <button className="primary-button" type="submit" disabled={busy}>Verify</button>
                <button className="secondary-button" type="button" disabled={busy} onClick={requestOtp}>Send again</button>
              </form>
            )}
          </section>
        ) : null}

        {!isAdmin ? (
          <section className="account-section">
            <h2>Get local food</h2>
            <p className="form-intro">Create a request for a local food place even when that seller is not registered on RouteBite.</p>
            <div className="account-action-row">
              <Link className="primary-link" to="/orders/new">Create food request</Link>
              <Link className="secondary-link" to="/orders">My requests</Link>
            </div>
          </section>
        ) : null}

        {!isAdmin ? (
          <section className="account-section">
            <h2>Delivery partner</h2>
            {!partner.exists ? (
              <>
                <p className="form-intro">Apply with a profile photo and campus ID. Vendor/customer screens will never receive your ID document.</p>
                <Link className="primary-link" to="/partner/apply">Apply to become a partner</Link>
              </>
            ) : (
              <>
                <div className="partner-status-row">
                  <span>Verification status</span>
                  <strong>{partner.verificationStatus}</strong>
                </div>
                {isApprovedPartner ? (
                  <div className="partner-account-action">
                    <p className="form-intro">You’re approved. Choose whether you’re available nearby or already heading somewhere.</p>
                    <div className="account-action-row">
                      <Link className="primary-link" to="/partner">Open partner workspace</Link>
                      <Link className="secondary-link" to="/partner/earnings">Earnings &amp; bank details</Link>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </section>
        ) : null}

        {isAdmin ? (
          <section className="account-section">
            <h2>Admin operations</h2>
            <p className="form-intro">Inspect order failures, payment and matching state, and partner verification without editing MongoDB directly.</p>
            <div className="account-action-row">
              <Link className="primary-link" to="/admin/orders">Open order operations</Link>
              <Link className="secondary-link" to="/admin/partners">Review partner applications</Link>
            </div>
          </section>
        ) : null}

        <section className="account-section">
          <h2>RouteBite Wallet</h2>
          {walletLoading ? (
            <p className="form-intro">Loading wallet…</p>
          ) : (
            <>
              <div className="partner-status-row">
                <span>Available balance</span>
                <strong>₹{(Number(wallet.balancePaise ?? 0) / 100).toFixed(2)}</strong>
              </div>
              {wallet.transactions.length > 0 ? (
                <div className="order-list" style={{ marginTop: '0.75rem' }}>
                  {wallet.transactions.map((tx) => (
                    <div className="partner-status-row" key={tx._id}>
                      <div>
                        <strong>{tx.type === 'CREDIT' ? '+' : '−'}₹{(Number(tx.amountPaise ?? 0) / 100).toFixed(2)}</strong>
                        <div><small>{tx.reason} · {new Date(tx.createdAt).toLocaleString()}</small></div>
                      </div>
                      <span>{tx.type}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="form-intro">No wallet transactions yet.</p>
              )}
            </>
          )}
        </section>

        <section className="account-section">
          <h2>Active devices</h2>
          {sessionsLoading ? (
            <p className="form-intro">Loading active sessions…</p>
          ) : sessions.length === 0 ? (
            <p className="form-intro">No active sessions found.</p>
          ) : (
            <div className="order-list">
              {sessions.map((session) => (
                <div className="partner-status-row" key={session.id}>
                  <div>
                    <strong>{session.isCurrent ? 'This device' : 'Other device'} · {formatDeviceLabel(session.userAgent)}</strong>
                    <div><small>Last active {new Date(session.lastSeenAt).toLocaleString()}</small></div>
                  </div>
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={busy}
                    onClick={() => handleRevokeSession(session.id, session.isCurrent)}
                  >
                    Revoke
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {message ? <p className="success-message">{message}</p> : null}
        {error ? <p className="form-error">{error}</p> : null}

        <div className="account-action-row">
          <button className="secondary-button" type="button" disabled={busy} onClick={handleLogout}>Sign out</button>
          <button className="secondary-button" type="button" disabled={busy} onClick={handleLogoutAll}>Sign out all devices</button>
        </div>
      </section>
    </main>
  );
}
