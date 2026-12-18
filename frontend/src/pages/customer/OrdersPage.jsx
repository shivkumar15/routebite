import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/axios.js';
import { socket } from '../../socket/socket.js';

function formatMoney(paise) {
  return `₹${(Number(paise) / 100).toFixed(2)}`;
}

function formatDate(value) {
  return new Date(value).toLocaleString();
}

function postPaymentActionLabel(status) {
  if (status === 'DELIVERY_OTP_REQUIRED') return 'Confirm delivery';
  if (status === 'OUT_FOR_DELIVERY') return 'Track delivery';
  if (status === 'MATCHING') return 'Matching details';
  return 'View order';
}

function ledgerActionLabel(status) {
  if (['MATCHING_FAILED', 'CANCELLED'].includes(status)) return 'View refund';
  if (status === 'ADMIN_REVIEW_REQUIRED') return 'View review accounting';
  return 'View receipt';
}

export default function OrdersPage() {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyOrderId, setBusyOrderId] = useState('');
  const [error, setError] = useState('');

  const loadOrders = useCallback(async ({ quiet = false } = {}) => {
    try {
      const { data } = await api.get('/orders');
      setOrders(data.data.orders);
      if (!quiet) setError('');
    } catch (requestError) {
      if (!quiet) {
        setError(requestError.response?.data?.error?.message ?? 'Could not load your food requests.');
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOrders();
    socket.connect();

    const refresh = () => {
      loadOrders({ quiet: true });
    };

    const events = [
      'order:assigned',
      'order:pickup-started',
      'price:increase-requested',
      'price:resolved',
      'payment-proof:uploaded',
      'topup:paid',
      'order:picked-up',
      'order:delivery-started',
      'order:delivery-otp-required',
      'order:completed',
      'order:cancelled',
      'order:rematching',
      'order:partner-refused',
      'order:admin-review-required',
      'connect',
      'system:connected',
    ];
    for (const ev of events) socket.on(ev, refresh);

    const poll = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        loadOrders({ quiet: true });
      }
    }, 4000);

    return () => {
      window.clearInterval(poll);
      for (const ev of events) socket.off(ev, refresh);
    };
  }, [loadOrders]);

  async function cancelOrder(order) {
    const confirmed = window.confirm(
      'Cancel this RouteBite request? Automatic cancellation is only allowed before food pickup.',
    );
    if (!confirmed) return;

    setBusyOrderId(order.id);
    setError('');
    try {
      const { data } = await api.post(`/orders/${order.id}/cancel`, {
        reason: 'Customer cancelled from My Requests.',
      });
      setOrders((current) => current.map((item) => (
        item.id === order.id
          ? {
              ...item,
              status: data.data.order.status,
              cancellable: false,
              recovery: data.data.order.recovery,
            }
          : item
      )));
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ??
          'Could not cancel this request.',
      );
    } finally {
      setBusyOrderId('');
    }
  }

  async function requestSupport(order) {
    setBusyOrderId(order.id);
    setError('');
    try {
      const { data } = await api.post(`/orders/${order.id}/support-request`, {
        reason: 'Customer requested help after food purchase.',
      });
      setOrders((current) => current.map((item) => (
        item.id === order.id ? data.data.order : item
      )));
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ??
          'Could not submit support request.',
      );
    } finally {
      setBusyOrderId('');
    }
  }

  return (
    <main className="order-shell">
      <section className="orders-card">
        <div className="order-page-heading">
          <div>
            <p className="eyebrow">Your RouteBite requests</p>
            <h1>Food requests</h1>
            <p className="form-intro">Track your food requests from payment through delivery and rating.</p>
          </div>
          <div className="order-heading-actions">
            <Link className="secondary-link" to="/account">Account</Link>
            <Link className="primary-link" to="/orders/new">New request</Link>
          </div>
        </div>

        {loading ? <p>Loading requests…</p> : null}
        {error ? <p className="form-error">{error}</p> : null}

        {!loading && !error && orders.length === 0 ? (
          <div className="empty-order-state">
            <h2>No food requests yet</h2>
            <p>Start with the local place you actually want food from.</p>
            <Link className="primary-link" to="/orders/new">Create your first request</Link>
          </div>
        ) : null}

        <div className="order-list">
          {orders.map((order) => {
            const canPay = ['DRAFT', 'AWAITING_PAYMENT'].includes(order.status);
            const postPayment = !canPay;
            const needsImmediateAction = ['OUT_FOR_DELIVERY', 'DELIVERY_OTP_REQUIRED'].includes(order.status);
            const hasDemoLedger = ['COMPLETED', 'MATCHING_FAILED', 'CANCELLED', 'ADMIN_REVIEW_REQUIRED'].includes(order.status);
            const canCancel = Boolean(order.cancellable);
            const purchasedAfterCutoff =
              !canCancel &&
              Boolean(order.priceAdjustment?.paymentProofSubmittedAt) &&
              !['COMPLETED', 'CANCELLED', 'MATCHING_FAILED', 'ADMIN_REVIEW_REQUIRED'].includes(order.status);
            const hasRecovery = order.recovery?.event && order.recovery.event !== 'NONE';
            const canRate = order.status === 'COMPLETED';

            return (
              <article className="order-summary-card" key={order.id}>
                <div className="order-summary-topline">
                  <span className="order-status-chip">{order.status}</span>
                  <span>{formatDate(order.createdAt)}</span>
                </div>
                <h2>{order.vendorDisplayName}</h2>
                <p>{order.requestedItems}</p>
                <div className="order-route-summary">
                  <span><strong>Pickup</strong>{order.pickup.label}</span>
                  <span className="route-arrow">→</span>
                  <span><strong>Drop</strong>{order.drop.label}</span>
                </div>
                <div className="order-summary-footer">
                  <span>{order.deliveryType === 'ASAP' ? 'ASAP' : `Scheduled · ${formatDate(order.deliveryWindowStart)}`}</span>
                  <strong>{formatMoney(order.pricing?.estimatedCustomerTotalPaise ?? order.estimatedFoodCostPaise)} checkout est.</strong>
                </div>

                {hasRecovery ? (
                  <p className="partner-mode-note">
                    Recovery: {order.recovery.reason || order.recovery.event.replaceAll('_', ' ')}
                  </p>
                ) : null}

                {order.rating ? (
                  <div className="order-rating-note">
                    <span aria-hidden="true">★</span>
                    <span>Your partner rating: {order.rating.score}/5</span>
                  </div>
                ) : null}

                <div className="order-card-actions">
                  {order.status === 'DRAFT' ? (
                    <Link className="secondary-link" to={`/orders/${order.id}/edit`}>Edit draft</Link>
                  ) : null}
                  {canPay ? (
                    <Link className="primary-link" to={`/orders/${order.id}/checkout`}>
                      {order.status === 'DRAFT' ? 'Review & pay' : 'Continue payment'}
                    </Link>
                  ) : null}
                  {postPayment ? (
                    <Link
                      className={needsImmediateAction ? 'primary-link' : 'secondary-link'}
                      to={`/orders/${order.id}/checkout`}
                    >
                      {postPaymentActionLabel(order.status)}
                    </Link>
                  ) : null}
                  {canCancel ? (
                    <button
                      className="secondary-button"
                      type="button"
                      disabled={busyOrderId === order.id}
                      onClick={() => cancelOrder(order)}
                    >
                      {busyOrderId === order.id ? 'Cancelling…' : 'Cancel request'}
                    </button>
                  ) : null}
                  {purchasedAfterCutoff ? (
                    <span className="partner-mode-note">
                      Your rider has already bought your food. This order can no longer be cancelled.{' '}
                      <button
                        className="secondary-link"
                        type="button"
                        disabled={busyOrderId === order.id}
                        onClick={() => requestSupport(order)}
                      >
                        Need help?
                      </button>
                    </span>
                  ) : null}
                  {hasDemoLedger ? (
                    <Link className="primary-link" to={`/orders/${order.id}/ledger`}>
                      {ledgerActionLabel(order.status)}
                    </Link>
                  ) : null}
                  {canRate ? (
                    <Link className="secondary-link" to={`/orders/${order.id}/rating`}>
                      {order.rating ? 'View your rating' : 'Rate partner'}
                    </Link>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </main>
  );
}
