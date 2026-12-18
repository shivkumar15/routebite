import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/axios.js';

export default function PartnerReviewPage() {
  const [partners, setPartners] = useState([]);
  const [partnerStats, setPartnerStats] = useState([]);
  const [reasons, setReasons] = useState({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  async function loadPending() {
    setError('');
    try {
      const [pendingRes, statsRes] = await Promise.all([
        api.get('/admin/partners/pending'),
        api.get('/admin/partners/stats'),
      ]);
      setPartners(pendingRes.data.data.partners);
      setPartnerStats(statsRes.data.data?.partners ?? []);
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ??
          'Could not load pending partner applications.',
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadPending();
  }, []);

  async function handleApprove(partnerId) {
    setBusyId(partnerId);
    setError('');
    try {
      await api.post(`/admin/partners/${partnerId}/approve`);
      setPartners((current) => current.filter((partner) => partner.id !== partnerId));
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ?? 'Could not approve this partner.',
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(partnerId) {
    const reason = reasons[partnerId]?.trim();
    if (!reason || reason.length < 3) {
      setError('Enter a short rejection reason first.');
      return;
    }

    setBusyId(partnerId);
    setError('');
    try {
      await api.post(`/admin/partners/${partnerId}/reject`, { reason });
      setPartners((current) => current.filter((partner) => partner.id !== partnerId));
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ?? 'Could not reject this partner.',
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleClearLocationFlag(partnerId) {
    setBusyId(partnerId);
    setError('');
    try {
      await api.post(`/admin/partners/${partnerId}/clear-location-flag`);
      setPartnerStats((current) =>
        current.map((p) =>
          p.id === partnerId ? { ...p, locationFlagged: false, locationFlagReason: null } : p,
        ),
      );
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ?? 'Could not clear location flag.',
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleBankVerify(partnerId, status) {
    const reason = reasons[partnerId]?.trim() || '';
    if (status === 'FAILED' && !reason) {
      setError('Enter a reason before marking bank details as FAILED.');
      return;
    }
    setBusyId(partnerId);
    setError('');
    try {
      const { data } = await api.post(`/admin/partners/${partnerId}/bank-details/verify`, {
        status,
        reason,
      });
      setPartnerStats((current) =>
        current.map((p) =>
          p.id === partnerId ? { ...p, bankDetails: data.data.bankDetails } : p,
        ),
      );
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ?? 'Could not update bank verification.',
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <main className="admin-shell">
      <section className="admin-panel">
        <div className="admin-header">
          <div>
            <p className="eyebrow">RouteBite admin</p>
            <h1>Partner verification queue</h1>
            <p>Review campus identity before allowing a partner to receive delivery offers.</p>
          </div>
          <div className="admin-ops-nav">
            <Link className="secondary-link" to="/admin/orders">Order operations</Link>
            <Link className="secondary-link" to="/admin/payouts">Partner payouts</Link>
            <Link className="secondary-link" to="/account">Account</Link>
          </div>
        </div>

        {error ? <p className="form-error">{error}</p> : null}
        {loading ? <p>Loading applications…</p> : null}
        {!loading && partners.length === 0 ? (
          <div className="empty-state">No partner applications are waiting for review.</div>
        ) : null}

        <div className="review-list">
          {partners.map((partner) => (
            <article className="review-card" key={partner.id}>
              <div className="review-grid">
                <div>
                  <h2>{partner.applicant.name}</h2>
                  <p>{partner.applicant.email}</p>
                  <p className={partner.applicant.emailVerified ? 'status-good' : 'status-warning'}>
                    {partner.applicant.emailVerified ? 'Email verified' : 'Email not verified'}
                  </p>
                  <p>{partner.applicant.phone}</p>
                  <dl className="account-details compact-details">
                    <div><dt>College</dt><dd>{partner.collegeName}</dd></div>
                    <div><dt>Enrollment</dt><dd>{partner.enrollmentNumber}</dd></div>
                  </dl>
                </div>

                <div className="review-images">
                  <figure>
                    <figcaption>Profile photo</figcaption>
                    {partner.reviewAssets.profilePhotoUrl ? (
                      <img src={partner.reviewAssets.profilePhotoUrl} alt="Applicant profile" />
                    ) : <span>Unavailable</span>}
                  </figure>
                  <figure>
                    <figcaption>College ID</figcaption>
                    {partner.reviewAssets.collegeIdUrl ? (
                      <img src={partner.reviewAssets.collegeIdUrl} alt="Applicant college ID" />
                    ) : <span>Unavailable</span>}
                  </figure>
                </div>
              </div>

              <div className="review-actions">
                <button
                  className="primary-button"
                  type="button"
                  disabled={busyId === partner.id || !partner.applicant.emailVerified}
                  onClick={() => handleApprove(partner.id)}
                >
                  Approve
                </button>
                <input
                  placeholder="Reason if rejecting"
                  value={reasons[partner.id] ?? ''}
                  onChange={(event) => setReasons({ ...reasons, [partner.id]: event.target.value })}
                />
                <button
                  className="secondary-button danger-button"
                  type="button"
                  disabled={busyId === partner.id}
                  onClick={() => handleReject(partner.id)}
                >
                  Reject
                </button>
              </div>
            </article>
          ))}
        </div>

        <section className="account-section">
          <h2>Approved partner reliability &amp; location flags</h2>
          {partnerStats.length === 0 ? (
            <p className="form-intro">No approved partners yet.</p>
          ) : (
            <div className="order-list">
              {partnerStats.map((stat) => (
                <article className="review-card" key={stat.id}>
                  <div className="admin-fact-grid">
                    <strong>{stat.name}</strong>
                    <span>Completed: {stat.completedOrderCount}</span>
                    <span>Refusals: {stat.refusalCount} ({Math.round((stat.refusalRate ?? 0) * 100)}%)</span>
                    <span>Status: {stat.availabilityStatus}</span>
                    {stat.refusalCooldownUntil ? (
                      <span>Cooldown until: {new Date(stat.refusalCooldownUntil).toLocaleString()}</span>
                    ) : null}
                    {stat.locationFlagged ? (
                      <span className="status-warning">Location flagged: {stat.locationFlagReason}</span>
                    ) : null}
                    {stat.bankDetails?.hasBankDetails ? (
                      <span>
                        Bank: {stat.bankDetails.maskedAccountNumber} · {stat.bankDetails.ifsc} ({stat.bankDetails.verificationStatus})
                        {stat.bankDetails.nameMismatchFlag ? ' · Name mismatch flagged' : ''}
                      </span>
                    ) : (
                      <span>Bank: Not added</span>
                    )}
                  </div>
                  <div className="review-actions" style={{ marginTop: '0.5rem' }}>
                    {stat.locationFlagged ? (
                      <button
                        className="secondary-button"
                        type="button"
                        disabled={busyId === stat.id}
                        onClick={() => handleClearLocationFlag(stat.id)}
                      >
                        Clear location flag
                      </button>
                    ) : null}
                    {stat.bankDetails?.hasBankDetails && stat.bankDetails.verificationStatus !== 'VERIFIED' ? (
                      <>
                        <button
                          className="primary-button"
                          type="button"
                          disabled={busyId === stat.id}
                          onClick={() => handleBankVerify(stat.id, 'VERIFIED')}
                        >
                          Verify bank
                        </button>
                        <button
                          className="secondary-button danger-button"
                          type="button"
                          disabled={busyId === stat.id}
                          onClick={() => handleBankVerify(stat.id, 'FAILED')}
                        >
                          Fail bank
                        </button>
                      </>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </section>
    </main>
  );
}
