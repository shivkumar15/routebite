import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/axios.js';

function formatMoney(paise) {
  return `₹${(Number(paise ?? 0) / 100).toFixed(2)}`;
}

function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

const PAYOUT_STATUS_META = {
  PENDING: {
    label: 'Pending',
    explanation: 'Queued for payout. Make sure your bank account is verified so it can be sent.',
  },
  PROCESSING: {
    label: 'Processing',
    explanation: 'Transfer has been initiated to your verified bank account.',
  },
  PAID: {
    label: 'Paid',
    explanation: 'Transferred to your bank account.',
  },
  ON_HOLD: {
    label: 'On hold',
    explanation: 'Held for operations review (for example, an order stop or top-up review). Operations will release or adjust it.',
  },
  FAILED: {
    label: 'Failed',
    explanation: 'Transfer failed. Check your bank details or contact support; operations can retry it.',
  },
};

export default function PartnerEarningsPage() {
  const [payoutSummary, setPayoutSummary] = useState(null);
  const [payouts, setPayouts] = useState([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [expandedOrderId, setExpandedOrderId] = useState('');
  const [disputeOrderId, setDisputeOrderId] = useState('');
  const [disputeMessage, setDisputeMessage] = useState('');
  const [disputeFeedback, setDisputeFeedback] = useState('');
  const [disputeBusy, setDisputeBusy] = useState(false);
  const [rating, setRating] = useState(null);
  const [bankDetails, setBankDetails] = useState(null);
  const [bankForm, setBankForm] = useState({
    accountHolderName: '',
    accountNumber: '',
    confirmAccountNumber: '',
    ifsc: '',
    bankName: '',
    password: '',
    otp: '',
  });
  const [changingBank, setChangingBank] = useState(false);
  const [bankBusy, setBankBusy] = useState(false);
  const [bankMessage, setBankMessage] = useState('');
  const [bankError, setBankError] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function loadPayouts(filters = {}) {
    const params = {};
    if (filters.status) params.status = filters.status;
    if (filters.from) params.from = filters.from;
    if (filters.to) params.to = filters.to;
    const response = await api.get('/partner/payouts', { params });
    setPayouts(response.data?.data?.payouts ?? []);
  }

  useEffect(() => {
    let active = true;

    Promise.all([
      api.get('/partner/payouts/summary'),
      api.get('/partner/payouts'),
      api.get('/partner/operational-state'),
      api.get('/partner/bank-details').catch(() => ({ data: { data: { bankDetails: null } } })),
    ])
      .then(([summaryResponse, payoutsResponse, partnerResponse, bankResponse]) => {
        if (!active) return;
        setPayoutSummary(summaryResponse.data?.data?.summary ?? summaryResponse.data?.data ?? null);
        setPayouts(payoutsResponse.data?.data?.payouts ?? []);
        setBankDetails(bankResponse.data?.data?.bankDetails ?? null);
        const partner = partnerResponse.data.data.partner;
        setRating({
          average: Number(partner.ratingAverage ?? 0),
          count: Number(partner.ratingCount ?? 0),
        });
      })
      .catch((requestError) => {
        if (active) {
          setError(
            requestError.response?.data?.error?.message ??
              'Could not load partner payouts.',
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, []);

  async function handleFilterSubmit(event) {
    event.preventDefault();
    setError('');
    try {
      await loadPayouts({ status: statusFilter, from: fromDate, to: toDate });
    } catch (err) {
      setError(err.response?.data?.error?.message ?? 'Could not filter payouts.');
    }
  }

  async function handleDownloadCsv() {
    setError('');
    try {
      const params = {};
      if (statusFilter) params.status = statusFilter;
      if (fromDate) params.from = fromDate;
      if (toDate) params.to = toDate;
      const response = await api.get('/partner/payouts/statement.csv', {
        params,
        responseType: 'blob',
      });
      const blob = new Blob([response.data], { type: 'text/csv;charset=utf-8;' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', 'routebite-partner-payouts.csv');
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.response?.data?.error?.message ?? 'Could not download statement CSV.');
    }
  }

  async function handleDisputeSubmit(event, orderId) {
    event.preventDefault();
    setDisputeBusy(true);
    setDisputeFeedback('');
    setError('');
    try {
      await api.post(`/partner/payouts/${orderId}/dispute`, { reason: disputeMessage });
      setDisputeFeedback('Dispute submitted to operations for review.');
      setDisputeOrderId('');
      setDisputeMessage('');
    } catch (err) {
      setError(err.response?.data?.error?.message ?? 'Could not submit payout dispute.');
    } finally {
      setDisputeBusy(false);
    }
  }

  async function handleRequestBankOtp() {
    setBankBusy(true);
    setBankError('');
    setBankMessage('');
    try {
      await api.post('/partner/bank-details/change-otp');
      setBankMessage('Email OTP sent to your registered email address.');
    } catch (err) {
      setBankError(err.response?.data?.error?.message ?? 'Could not send email OTP.');
    } finally {
      setBankBusy(false);
    }
  }

  async function handleSaveBankDetails(event) {
    event.preventDefault();
    setBankBusy(true);
    setBankError('');
    setBankMessage('');
    try {
      const payload = {
        accountHolderName: bankForm.accountHolderName,
        accountNumber: bankForm.accountNumber,
        confirmAccountNumber: bankForm.confirmAccountNumber,
        ifsc: bankForm.ifsc.trim().toUpperCase(),
        bankName: bankForm.bankName || undefined,
      };
      const response = bankDetails?.hasBankDetails
        ? await api.put('/partner/bank-details', {
            ...payload,
            password: bankForm.password,
            otp: bankForm.otp,
          })
        : await api.post('/partner/bank-details', payload);

      setBankDetails(response.data.data.bankDetails);
      setChangingBank(false);
      // Clear sensitive account numbers from React state immediately after submit
      setBankForm({
        accountHolderName: '',
        accountNumber: '',
        confirmAccountNumber: '',
        ifsc: '',
        bankName: '',
        password: '',
        otp: '',
      });
      setBankMessage('Payout bank details saved.');
    } catch (err) {
      setBankError(
        err.response?.data?.error?.details?.[0]?.message ??
          err.response?.data?.error?.message ??
          'Could not save bank details.',
      );
    } finally {
      setBankBusy(false);
    }
  }

  if (loading) {
    return <main className="earnings-shell"><p>Loading earnings…</p></main>;
  }

  return (
    <main className="earnings-shell">
      <section className="earnings-card">
        <header className="earnings-header">
          <div>
            <p className="eyebrow">RouteBite partner</p>
            <h1>Earnings</h1>
            <p>One earning record is created only after a delivery completes successfully.</p>
          </div>
          <div className="earnings-header-actions">
            <Link className="secondary-link" to="/partner">Partner workspace</Link>
            <Link className="secondary-link" to="/partner/ratings">Customer reviews</Link>
            <Link className="secondary-link" to="/partner/offers">Delivery offers</Link>
          </div>
        </header>

        {error ? <p className="form-error">{error}</p> : null}

        <section className="account-section" style={{ marginBottom: '1rem' }}>
            {(!bankDetails?.hasBankDetails || bankDetails.verificationStatus !== 'VERIFIED') ? (
              <div className="demo-accounting-warning" style={{ marginBottom: '0.75rem' }}>
                <strong>Add your bank details to receive payouts</strong>
                <p>
                  {bankDetails?.hasBankDetails
                    ? `Current bank status: ${bankDetails.verificationStatus}${bankDetails.failureReason ? ` (${bankDetails.failureReason})` : ''}. Payouts wait until verified.`
                    : 'You can keep delivering, but payouts wait until your bank account is added and verified.'}
                </p>
              </div>
            ) : null}

            <h2>Payout bank account</h2>
            {bankDetails?.hasBankDetails && !changingBank ? (
              <div className="partner-status-row">
                <div>
                  <strong>{bankDetails.accountHolderName} · {bankDetails.maskedAccountNumber}</strong>
                  <div>
                    <small>
                      IFSC: {bankDetails.ifsc}
                      {bankDetails.bankName ? ` · ${bankDetails.bankName}` : ''}
                      {' · '}Status: {bankDetails.verificationStatus}
                    </small>
                  </div>
                </div>
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => {
                    setChangingBank(true);
                    setBankError('');
                    setBankMessage('');
                  }}
                >
                  Change bank account
                </button>
              </div>
            ) : (
              <form className="auth-form" onSubmit={handleSaveBankDetails}>
                <label>
                  Account holder name
                  <input
                    value={bankForm.accountHolderName}
                    onChange={(e) => setBankForm({ ...bankForm, accountHolderName: e.target.value })}
                    minLength={2}
                    maxLength={80}
                    required
                  />
                </label>
                <label>
                  Account number
                  <input
                    inputMode="numeric"
                    value={bankForm.accountNumber}
                    onChange={(e) => setBankForm({ ...bankForm, accountNumber: e.target.value.replace(/\D/g, '') })}
                    minLength={9}
                    maxLength={18}
                    required
                  />
                </label>
                <label>
                  Confirm account number
                  <input
                    inputMode="numeric"
                    value={bankForm.confirmAccountNumber}
                    onChange={(e) => setBankForm({ ...bankForm, confirmAccountNumber: e.target.value.replace(/\D/g, '') })}
                    minLength={9}
                    maxLength={18}
                    required
                  />
                </label>
                <label>
                  IFSC code
                  <input
                    value={bankForm.ifsc}
                    onChange={(e) => setBankForm({ ...bankForm, ifsc: e.target.value.toUpperCase() })}
                    maxLength={11}
                    placeholder="HDFC0001234"
                    required
                  />
                </label>
                <label>
                  Bank name (optional)
                  <input
                    value={bankForm.bankName}
                    onChange={(e) => setBankForm({ ...bankForm, bankName: e.target.value })}
                    maxLength={120}
                  />
                </label>
                {bankDetails?.hasBankDetails ? (
                  <>
                    <label>
                      Current password
                      <input
                        type="password"
                        value={bankForm.password}
                        onChange={(e) => setBankForm({ ...bankForm, password: e.target.value })}
                        required
                      />
                    </label>
                    <label>
                      Email OTP
                      <div style={{ display: 'flex', gap: '0.5rem' }}>
                        <input
                          inputMode="numeric"
                          value={bankForm.otp}
                          onChange={(e) => setBankForm({ ...bankForm, otp: e.target.value.replace(/\D/g, '').slice(0, 6) })}
                          placeholder="6-digit OTP"
                          required
                        />
                        <button
                          className="secondary-button"
                          type="button"
                          disabled={bankBusy}
                          onClick={handleRequestBankOtp}
                        >
                          Send OTP
                        </button>
                      </div>
                    </label>
                  </>
                ) : null}
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button className="primary-button" type="submit" disabled={bankBusy}>
                    {bankBusy ? 'Saving…' : bankDetails?.hasBankDetails ? 'Update bank account' : 'Save bank details'}
                  </button>
                  {changingBank ? (
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => setChangingBank(false)}
                    >
                      Cancel
                    </button>
                  ) : null}
                </div>
              </form>
            )}
            {bankMessage ? <p className="success-message">{bankMessage}</p> : null}
            {bankError ? <p className="form-error">{bankError}</p> : null}
          </section>

        {!error && rating ? (
          <Link className="rating-partner-summary partner-rating-summary partner-rating-link" to="/partner/ratings">
            <span>Customer rating · open reviews</span>
            <strong>
              {rating.count > 0
                ? `★ ${rating.average.toFixed(1)} / 5 · ${rating.count} rating${rating.count === 1 ? '' : 's'}`
                : 'No customer ratings yet'}
            </strong>
          </Link>
        ) : null}

        {!error && payoutSummary ? (
          <>
            <div className="earnings-summary-grid">
              <article className="earnings-total-card">
                <span>Total received</span>
                <strong>{formatMoney(payoutSummary.byStatus?.paidPaise)}</strong>
              </article>
              <article>
                <span>Pending</span>
                <strong>{formatMoney(payoutSummary.byStatus?.pendingPaise)}</strong>
              </article>
              <article>
                <span>On hold</span>
                <strong>{formatMoney(payoutSummary.byStatus?.onHoldPaise)}</strong>
              </article>
              <article>
                <span>Food money returned to you</span>
                <strong>{formatMoney(payoutSummary.allTime?.foodReimbursementPaise)}</strong>
              </article>
              <article>
                <span>Your earnings</span>
                <strong>{formatMoney(payoutSummary.allTime?.earningsTotalPaise)}</strong>
              </article>
            </div>

            {disputeFeedback ? <p className="success-message">{disputeFeedback}</p> : null}

            <section className="earnings-list">
              <div className="earnings-list-heading" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
                <div>
                  <p className="eyebrow">Itemised payouts</p>
                  <h2>Food reimbursement &amp; delivery earnings</h2>
                </div>
                <form
                  onSubmit={handleFilterSubmit}
                  style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}
                >
                  <select
                    aria-label="Filter payout status"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                  >
                    <option value="">All statuses</option>
                    <option value="PENDING">Pending</option>
                    <option value="PROCESSING">Processing</option>
                    <option value="PAID">Paid</option>
                    <option value="ON_HOLD">On hold</option>
                    <option value="FAILED">Failed</option>
                  </select>
                  <input
                    aria-label="From date"
                    type="date"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                  />
                  <input
                    aria-label="To date"
                    type="date"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                  />
                  <button className="secondary-button" type="submit">Apply</button>
                  <button className="secondary-button" type="button" onClick={handleDownloadCsv}>
                    Download statement (CSV)
                  </button>
                </form>
              </div>

              {payouts.length === 0 ? (
                <div className="earnings-empty-state">
                  <h2>No payouts match these filters</h2>
                  <p>Payouts appear once a delivery completes or when food money is held for review.</p>
                </div>
              ) : (
                payouts.map((payout) => {
                  const statusMeta = PAYOUT_STATUS_META[payout.status] ?? {
                    label: payout.status,
                    explanation: '',
                  };
                  const isExpanded = expandedOrderId === payout.orderId;
                  const lines = payout.lines ?? payout;
                  return (
                    <article className="earning-row" key={payout.id} style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
                        <div className="earning-order-copy">
                          <strong>{payout.vendorDisplayName}</strong>
                          <span>Order #{payout.orderId.slice(-6).toUpperCase()} · {statusMeta.label}</span>
                          <small>{formatDate(payout.date ?? payout.createdAt)}</small>
                        </div>
                        <div className="earning-breakdown">
                          <span>Food paid <strong>{formatMoney(lines.foodReimbursementPaise)}</strong></span>
                          <span>Earning <strong>{formatMoney(lines.deliveryEarningPaise)}</strong></span>
                          <span>Incentive <strong>{formatMoney(lines.incentivePaise)}</strong></span>
                          <span>Tip <strong>{formatMoney(lines.tipPaise)}</strong></span>
                          <span>Total <strong>{formatMoney(lines.totalPaise)}</strong></span>
                          <button
                            className="secondary-button"
                            type="button"
                            onClick={() => setExpandedOrderId(isExpanded ? '' : payout.orderId)}
                          >
                            {isExpanded ? 'Hide details' : 'Details'}
                          </button>
                        </div>
                      </div>

                      {isExpanded ? (
                        <div style={{ marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid rgba(255,255,255,0.08)' }}>
                          <p style={{ margin: '0 0 0.4rem' }}>
                            Food paid {formatMoney(lines.foodReimbursementPaise)} + Delivery earning {formatMoney(lines.deliveryEarningPaise)} + Incentive {formatMoney(lines.incentivePaise)} + Tip {formatMoney(lines.tipPaise)}
                            {lines.adjustmentPaise !== 0 ? ` + Adjustment ${formatMoney(lines.adjustmentPaise)} (${lines.adjustmentReason || 'Admin adjustment'})` : ''}
                            {' = '}
                            <strong>{formatMoney(lines.totalPaise)}</strong>
                            {payout.status === 'PAID' && payout.maskedBankAccount
                              ? ` paid to account ${payout.maskedBankAccount}${payout.payoutDate ? ` on ${formatDate(payout.payoutDate)}` : ''}${payout.utr ? `, UTR ${payout.utr}` : ''}`
                              : ''}
                          </p>
                          <p style={{ margin: '0 0 0.5rem', opacity: 0.85 }}>
                            <strong>{statusMeta.label}:</strong> {statusMeta.explanation}
                            {payout.failureReason ? ` (${payout.failureReason})` : ''}
                          </p>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'center' }}>
                            {payout.receiptUrl ? (
                              <a
                                className="secondary-link"
                                href={payout.receiptUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                View payment proof
                              </a>
                            ) : null}
                            <button
                              className="secondary-button"
                              type="button"
                              onClick={() => {
                                setDisputeOrderId(disputeOrderId === payout.orderId ? '' : payout.orderId);
                                setDisputeMessage('');
                              }}
                            >
                              Something looks wrong
                            </button>
                          </div>

                          {disputeOrderId === payout.orderId ? (
                            <form
                              onSubmit={(e) => handleDisputeSubmit(e, payout.orderId)}
                              style={{ marginTop: '0.65rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}
                            >
                              <input
                                type="text"
                                required
                                minLength={5}
                                placeholder="Describe what looks wrong with this payout…"
                                value={disputeMessage}
                                onChange={(e) => setDisputeMessage(e.target.value)}
                                style={{ flex: 1, minWidth: '220px' }}
                              />
                              <button className="primary-button" type="submit" disabled={disputeBusy}>
                                {disputeBusy ? 'Sending…' : 'Send to operations'}
                              </button>
                            </form>
                          ) : null}
                        </div>
                      ) : null}
                    </article>
                  );
                })
              )}
            </section>
          </>
        ) : null}
      </section>
    </main>
  );
}
