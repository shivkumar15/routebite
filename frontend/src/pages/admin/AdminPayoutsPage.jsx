import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/axios.js';

const STATUS_FILTERS = [
  ['', 'All'],
  ['ON_HOLD', 'On hold'],
  ['PENDING', 'Pending'],
  ['PROCESSING', 'Processing'],
  ['PAID', 'Paid'],
  ['FAILED', 'Failed'],
];

function money(paise) {
  return `₹${(Number(paise ?? 0) / 100).toFixed(2)}`;
}

function when(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

export default function AdminPayoutsPage() {
  const [status, setStatus] = useState('');
  const [payload, setPayload] = useState({ payouts: [], totals: null });
  const [loading, setLoading] = useState(true);
  const [busyOrderId, setBusyOrderId] = useState('');
  const [reasonByOrder, setReasonByOrder] = useState({});
  const [adjustByOrder, setAdjustByOrder] = useState({});
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  const loadPayouts = useCallback(async (selectedStatus = status) => {
    setLoading(true);
    setError('');
    try {
      const params = selectedStatus ? { status: selectedStatus } : {};
      const { data } = await api.get('/admin/payouts', { params });
      setPayload(data.data);
    } catch (requestError) {
      setError(requestError.response?.data?.error?.message ?? 'Could not load admin payouts.');
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    loadPayouts(status);
  }, [status, loadPayouts]);

  async function handleAction(orderId, action) {
    const reason = (reasonByOrder[orderId] ?? '').trim();
    if (!reason) {
      setError('Please enter a reason before modifying a payout.');
      return;
    }
    setBusyOrderId(orderId);
    setError('');
    setFeedback('');
    try {
      if (action === 'release') {
        await api.post(`/admin/payouts/${orderId}/release`, { reason });
        setFeedback(`Released payout for order #${orderId.slice(-6).toUpperCase()}.`);
      } else if (action === 'retry') {
        await api.post(`/admin/payouts/${orderId}/retry`, { reason });
        setFeedback(`Retried payout for order #${orderId.slice(-6).toUpperCase()}.`);
      } else if (action === 'adjust') {
        const adjustmentPaise = Number.parseInt(adjustByOrder[orderId] ?? '0', 10);
        if (!Number.isSafeInteger(adjustmentPaise)) {
          setError('Adjustment must be an integer in paise (e.g. 500 or -500).');
          setBusyOrderId('');
          return;
        }
        await api.post(`/admin/payouts/${orderId}/adjust`, { adjustmentPaise, reason });
        setFeedback(`Adjusted payout for order #${orderId.slice(-6).toUpperCase()}.`);
      }
      await loadPayouts(status);
    } catch (requestError) {
      setError(requestError.response?.data?.error?.message ?? 'Could not update payout.');
    } finally {
      setBusyOrderId('');
    }
  }

  const totals = payload.totals;
  const payouts = payload.payouts ?? [];

  return (
    <main className="admin-ops-shell">
      <section className="admin-ops-hero">
        <div>
          <p className="eyebrow">RouteBite operations</p>
          <h1>Partner payouts ledger</h1>
          <p className="admin-ops-intro">
            Review food reimbursement and delivery earnings separately. Bank account numbers are masked.
          </p>
        </div>
        <div className="admin-ops-nav">
          <Link className="secondary-link" to="/admin/orders">Order operations</Link>
          <Link className="secondary-link" to="/admin/partners">Partner reviews</Link>
          <Link className="secondary-link" to="/account">Account</Link>
        </div>
      </section>

      {totals ? (
        <section className="admin-metric-grid" aria-label="Payout totals">
          <article className="admin-metric-card">
            <span>Total payouts</span>
            <strong>{money(totals.totalPaise)}</strong>
            <small>{totals.count} orders</small>
          </article>
          <article className="admin-metric-card">
            <span>Food reimbursed</span>
            <strong>{money(totals.foodReimbursementPaise)}</strong>
            <small>Shop purchase reimbursement</small>
          </article>
          <article className="admin-metric-card">
            <span>Partner earnings</span>
            <strong>{money(totals.earningsPaise)}</strong>
            <small>Delivery + incentives + tips</small>
          </article>
          <article className="admin-metric-card danger-metric">
            <span>On hold</span>
            <strong>{money(totals.byStatus?.ON_HOLD?.totalPaise)}</strong>
            <small>{totals.byStatus?.ON_HOLD?.count ?? 0} payouts</small>
          </article>
        </section>
      ) : null}

      <div className="admin-filter-row" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem' }}>
        {STATUS_FILTERS.map(([value, label]) => (
          <button
            key={value || 'ALL'}
            type="button"
            className={status === value ? 'primary-button' : 'secondary-button'}
            onClick={() => setStatus(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {feedback ? <p className="success-message">{feedback}</p> : null}
      {error ? <p className="form-error">{error}</p> : null}
      {loading ? <p>Loading payouts…</p> : null}

      {!loading && payouts.length === 0 ? (
        <div className="earnings-empty-state">
          <h2>No payouts in this filter</h2>
          <p>Try switching the status filter above.</p>
        </div>
      ) : null}

      <section className="earnings-list">
        {payouts.map((payout) => {
          const lines = payout.lines ?? payout;
          return (
          <article className="earning-row" key={payout.id} style={{ flexDirection: 'column', alignItems: 'stretch', gap: '0.6rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div>
                <strong>{payout.vendorDisplayName} · Order #{payout.orderId.slice(-6).toUpperCase()}</strong>
                <div>
                  <small>
                    Partner: {payout.partner?.fullName ?? 'Unknown'}
                    {payout.partner?.maskedAccountNumber ? ` · ${payout.partner.maskedAccountNumber} (${payout.partner.ifsc})` : ' · No bank details'}
                    {payout.partner?.bankVerificationStatus ? ` · Bank ${payout.partner.bankVerificationStatus}` : ''}
                  </small>
                </div>
                <small>Status: <strong>{payout.status}</strong> · Created {when(payout.date ?? payout.createdAt)}</small>
                {payout.utr ? <div><small>UTR: {payout.utr}</small></div> : null}
                {payout.failureReason ? <div className="form-error"><small>{payout.failureReason}</small></div> : null}
              </div>
              <div className="earning-breakdown">
                <span>Food <strong>{money(lines.foodReimbursementPaise)}</strong></span>
                <span>Earning <strong>{money(lines.deliveryEarningPaise)}</strong></span>
                <span>Incentive <strong>{money(lines.incentivePaise)}</strong></span>
                <span>Tip <strong>{money(lines.tipPaise)}</strong></span>
                <span>Adj <strong>{money(lines.adjustmentPaise)}</strong></span>
                <span>Total <strong>{money(lines.totalPaise)}</strong></span>
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
              <input
                type="text"
                placeholder="Required reason for action…"
                value={reasonByOrder[payout.orderId] ?? ''}
                onChange={(e) => setReasonByOrder((prev) => ({ ...prev, [payout.orderId]: e.target.value }))}
                style={{ flex: 1, minWidth: '200px' }}
              />
              {payout.status !== 'PAID' ? (
                <>
                  <input
                    type="number"
                    placeholder="Adjust paise (e.g. 500)"
                    value={adjustByOrder[payout.orderId] ?? ''}
                    onChange={(e) => setAdjustByOrder((prev) => ({ ...prev, [payout.orderId]: e.target.value }))}
                    style={{ width: '160px' }}
                  />
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busyOrderId === payout.orderId}
                    onClick={() => handleAction(payout.orderId, 'adjust')}
                  >
                    Adjust payout
                  </button>
                </>
              ) : null}
              {payout.status === 'ON_HOLD' ? (
                <button
                  type="button"
                  className="primary-button"
                  disabled={busyOrderId === payout.orderId}
                  onClick={() => handleAction(payout.orderId, 'release')}
                >
                  Release payout
                </button>
              ) : null}
              {payout.status === 'FAILED' ? (
                <button
                  type="button"
                  className="primary-button"
                  disabled={busyOrderId === payout.orderId}
                  onClick={() => handleAction(payout.orderId, 'retry')}
                >
                  Retry payout
                </button>
              ) : null}
              <Link className="secondary-link" to={`/admin/orders/${payout.orderId}`}>
                Order detail
              </Link>
            </div>
          </article>
          );
        })}
      </section>
    </main>
  );
}
