import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import api from '../../api/axios.js';
import LiveTrackingCard from '../../components/customer/LiveTrackingCard.jsx';
import OrderChatWidget from '../../components/chat/OrderChatWidget.jsx';
import TermsDialogTrigger from '../../components/legal/TermsDialogTrigger.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { socket } from '../../socket/socket.js';

const RAZORPAY_CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';
const CANCELLABLE_STATUSES = new Set([
  'DRAFT',
  'AWAITING_PAYMENT',
  'MATCHING',
  'ASSIGNED',
  'PARTNER_TO_PICKUP',
  'PRICE_CONFIRMATION_REQUIRED',
]);
const TRACKABLE_DELIVERY_STATUSES = new Set([
  'OUT_FOR_DELIVERY',
  'DELIVERY_OTP_REQUIRED',
]);

function formatMoney(paise) {
  return `₹${(Number(paise) / 100).toFixed(2)}`;
}

function formatDate(value) {
  return value ? new Date(value).toLocaleString() : '';
}

function loadRazorpayCheckout() {
  if (window.Razorpay) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${RAZORPAY_CHECKOUT_SRC}"]`);
    if (existing) {
      existing.addEventListener('load', resolve, { once: true });
      existing.addEventListener('error', () => reject(new Error('Could not load Razorpay Checkout.')), {
        once: true,
      });
      return;
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_CHECKOUT_SRC;
    script.async = true;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Could not load Razorpay Checkout.'));
    document.body.appendChild(script);
  });
}

function newIdempotencyKey() {
  if (window.crypto?.randomUUID) return `pay_${window.crypto.randomUUID()}`;
  return `pay_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

export default function CheckoutPage() {
  const { orderId } = useParams();
  const { user } = useAuth();
  const [order, setOrder] = useState(null);
  const [payment, setPayment] = useState(null);
  const [matching, setMatching] = useState(null);
  const [tracking, setTracking] = useState(null);
  const [revealedOtp, setRevealedOtp] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [topupStatus, setTopupStatus] = useState('idle');
  const [walletBalancePaise, setWalletBalancePaise] = useState(0);
  const [useWalletBalance, setUseWalletBalance] = useState(false);
  const [showDisputeBox, setShowDisputeBox] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [showProblemBox, setShowProblemBox] = useState(false);
  const [problemMessage, setProblemMessage] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const loadState = useCallback(async () => {
    const [orderResponse, paymentResponse, matchingResponse, trackingResponse, walletResponse] = await Promise.all([
      api.get(`/orders/${orderId}`),
      api.get(`/orders/${orderId}/payment`),
      api.get(`/orders/${orderId}/matching`),
      api.get(`/orders/${orderId}/tracking`),
      api.get('/wallet').catch(() => ({ data: { balancePaise: 0 } })),
    ]);

    setOrder(orderResponse.data.data.order);
    setPayment(paymentResponse.data.data.payment);
    setMatching(matchingResponse.data.data.matching);
    setTracking(trackingResponse.data.data.tracking);
    setWalletBalancePaise(walletResponse?.data?.balancePaise ?? 0);
  }, [orderId]);

  useEffect(() => {
    let active = true;

    async function load() {
      try {
        const [orderResponse, paymentResponse, matchingResponse, trackingResponse] = await Promise.all([
          api.get(`/orders/${orderId}`),
          api.get(`/orders/${orderId}/payment`),
          api.get(`/orders/${orderId}/matching`),
          api.get(`/orders/${orderId}/tracking`),
        ]);
        if (!active) return;
        setOrder(orderResponse.data.data.order);
        setPayment(paymentResponse.data.data.payment);
        setMatching(matchingResponse.data.data.matching);
        setTracking(trackingResponse.data.data.tracking);
      } catch (requestError) {
        if (active) {
          setError(requestError.response?.data?.error?.message ?? 'Could not load checkout.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    load();
    return () => { active = false; };
  }, [orderId]);

  useEffect(() => {
    async function refreshForEvent(payload, nextMessage) {
      if (payload?.orderId !== orderId) return;
      try {
        await loadState();
        setMessage(nextMessage);
      } catch {
        // REST remains authoritative; a later refresh will recover canonical state.
      }
    }

    const onOffersDispatched = (payload) =>
      refreshForEvent(payload, `Offer round ${payload.round} sent to ${payload.offerCount} partner${payload.offerCount === 1 ? '' : 's'}.`);
    const onAssigned = (payload) =>
      refreshForEvent(payload, 'A delivery partner accepted your request.');
    const onMatchingFailed = (payload) =>
      refreshForEvent(payload, 'No partner accepted or remained eligible for this request.');
    const onPickupStarted = (payload) =>
      refreshForEvent(payload, 'Your partner started heading to the food place.');
    const onPriceApprovalRequired = (payload) =>
      refreshForEvent(payload, 'The vendor price is higher than estimated. Please approve or reject it.');
    const onPriceResolved = (payload) =>
      refreshForEvent(payload, 'The actual food price has been recorded.');
    const onPickedUp = (payload) =>
      refreshForEvent(payload, 'Your partner confirmed that the food has been picked up.');
    const onDeliveryStarted = (payload) =>
      refreshForEvent(payload, 'Your partner started the delivery. Live location is now active.');
    const onOtpRequired = (payload) => {
      setRevealedOtp(null);
      return refreshForEvent(payload, 'Your partner reached the drop. Generate a delivery OTP after you are ready to receive the food.');
    };
    const onCompleted = (payload) => {
      setRevealedOtp(null);
      return refreshForEvent(payload, 'Delivery confirmed. This RouteBite request is complete.');
    };
    const onPriceTimedOut = (payload) =>
      refreshForEvent(payload, 'Price approval timed out and this order needs review.');
    const onPartnerRefused = (payload) =>
      refreshForEvent(payload, 'Your rider could not deliver this order. Your payment is safe. Choose whether to find another rider or cancel and refund.');
    const onOrderRematching = (payload) =>
      refreshForEvent(payload, 'Finding another rider for your order.');
    const onOrderCancelled = (payload) =>
      refreshForEvent(payload, 'Your order was cancelled.');
    const onAdminReviewRequired = (payload) =>
      refreshForEvent(payload, 'Your order is under operations review.');
    const onRematchExpired = (payload) =>
      refreshForEvent(payload, 'Your rematch decision window expired and a refund was initiated.');
    const onRefundInitiated = (payload) =>
      refreshForEvent(payload, `Refund of ${formatMoney(payload.amountPaise)} initiated.`);
    const onRefunded = (payload) =>
      refreshForEvent(
        payload,
        `Refund of ${formatMoney(payload.amountPaise)} completed. It can take 5 to 7 working days to show in your account.`,
      );
    const onDeliveryLocation = (payload) => {
      if (payload?.orderId !== orderId) return;
      setTracking((current) => ({
        ...(current ?? {}),
        orderId,
        status: payload.status,
        active: true,
        location: payload.location,
      }));
    };
    const onConnected = async () => {
      try {
        await loadState();
      } catch {
        // A later user refresh can recover if reconnect-time REST also fails.
      }
    };
    const onLowerPriceReported = (payload) => {
      if (payload?.orderId === orderId) {
        loadState().catch(() => {});
        if (payload?.message) setMessage(payload.message);
      }
    };
    const onDifferenceRefundDue = (payload) => {
      if (payload?.orderId === orderId) {
        loadState().catch(() => {});
        if (payload?.message) setMessage(payload.message);
      }
    };
    const onWalletCredited = (payload) => {
      if (payload?.orderId === orderId) {
        loadState().catch(() => {});
        setMessage(`Rs ${(Number(payload.amountPaise ?? 0) / 100).toFixed(2)} credited to your RouteBite wallet.`);
      }
    };
    const onFoodPurchased = (payload) => {
      if (payload?.orderId === orderId) {
        loadState().catch(() => {});
        setMessage('Food bought! Your rider has paid the shop and uploaded payment proof.');
      }
    };
    const onPriceIncreaseRequested = (payload) => {
      if (payload?.orderId === orderId) {
        loadState().catch(() => {});
        setMessage('Rider sent a price increase request. Please approve or reject.');
      }
    };
    const onPaymentProofUploaded = (payload) => {
      if (payload?.orderId === orderId) {
        loadState().catch(() => {});
        if (Number(payload?.differenceToPayPaise ?? 0) > 0) {
          setMessage(`Rider uploaded payment proof. Please pay ${formatMoney(payload.differenceToPayPaise)} to complete pickup.`);
        }
      }
    };
    const onTopupReminder = (payload) => {
      if (payload?.orderId === orderId && payload?.message) {
        setMessage(payload.message);
      }
    };
    const onTopupPaid = (payload) => {
      if (payload?.orderId === orderId) {
        loadState().catch(() => {});
        setTopupStatus('paid');
        setMessage('Payment received. Your rider is collecting your food.');
      }
    };
    const onTopupExpired = (payload) => {
      if (payload?.orderId === orderId) {
        loadState().catch(() => {});
        setError('Top-up payment window expired. Order is under admin review.');
      }
    };

    socket.connect();
    socket.on('matching:offers-dispatched', onOffersDispatched);
    socket.on('order:assigned', onAssigned);
    socket.on('matching:failed', onMatchingFailed);
    socket.on('order:pickup-started', onPickupStarted);
    socket.on('price:increase-requested', onPriceIncreaseRequested);
    socket.on('price:approval-required', onPriceApprovalRequired);
    socket.on('price:resolved', onPriceResolved);
    socket.on('price:lower-reported', onLowerPriceReported);
    socket.on('order:difference-refund-due', onDifferenceRefundDue);
    socket.on('wallet:credited', onWalletCredited);
    socket.on('order:food-purchased', onFoodPurchased);
    socket.on('payment-proof:uploaded', onPaymentProofUploaded);
    socket.on('topup:reminder', onTopupReminder);
    socket.on('topup:paid', onTopupPaid);
    socket.on('topup:expired', onTopupExpired);
    socket.on('order:picked-up', onPickedUp);
    socket.on('order:delivery-started', onDeliveryStarted);
    socket.on('order:delivery-otp-required', onOtpRequired);
    socket.on('order:completed', onCompleted);
    socket.on('delivery:location', onDeliveryLocation);
    socket.on('price:timed-out', onPriceTimedOut);
    socket.on('order:partner-refused', onPartnerRefused);
    socket.on('order:rematching', onOrderRematching);
    socket.on('order:cancelled', onOrderCancelled);
    socket.on('order:admin-review-required', onAdminReviewRequired);
    socket.on('order:rematch-expired', onRematchExpired);
    socket.on('payment:refund-initiated', onRefundInitiated);
    socket.on('payment:refunded', onRefunded);
    socket.on('connect', onConnected);
    socket.on('system:connected', onConnected);

    const statePoll = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        loadState().catch(() => {});
      }
    }, 5000);

    return () => {
      window.clearInterval(statePoll);
      socket.off('matching:offers-dispatched', onOffersDispatched);
      socket.off('order:assigned', onAssigned);
      socket.off('matching:failed', onMatchingFailed);
      socket.off('order:pickup-started', onPickupStarted);
      socket.off('price:approval-required', onPriceApprovalRequired);
      socket.off('price:resolved', onPriceResolved);
      socket.off('price:lower-reported', onLowerPriceReported);
      socket.off('order:difference-refund-due', onDifferenceRefundDue);
      socket.off('wallet:credited', onWalletCredited);
      socket.off('order:food-purchased', onFoodPurchased);
      socket.off('price:increase-requested', onPriceIncreaseRequested);
      socket.off('payment-proof:uploaded', onPaymentProofUploaded);
      socket.off('topup:reminder', onTopupReminder);
      socket.off('topup:paid', onTopupPaid);
      socket.off('topup:expired', onTopupExpired);
      socket.off('order:picked-up', onPickedUp);
      socket.off('order:delivery-started', onDeliveryStarted);
      socket.off('order:delivery-otp-required', onOtpRequired);
      socket.off('order:completed', onCompleted);
      socket.off('delivery:location', onDeliveryLocation);
      socket.off('price:timed-out', onPriceTimedOut);
      socket.off('order:partner-refused', onPartnerRefused);
      socket.off('order:rematching', onOrderRematching);
      socket.off('order:cancelled', onOrderCancelled);
      socket.off('order:admin-review-required', onAdminReviewRequired);
      socket.off('order:rematch-expired', onRematchExpired);
      socket.off('payment:refund-initiated', onRefundInitiated);
      socket.off('payment:refunded', onRefunded);
      socket.off('connect', onConnected);
      socket.off('system:connected', onConnected);
      socket.disconnect();
    };
  }, [loadState, orderId]);

  useEffect(() => {
    if (!TRACKABLE_DELIVERY_STATUSES.has(order?.status)) return undefined;

    let active = true;

    async function refreshTrackingFallback() {
      try {
        const { data } = await api.get(`/orders/${orderId}/tracking`);
        if (!active) return;

        const latestTracking = data.data.tracking;
        setTracking(latestTracking);

        if (latestTracking?.status && latestTracking.status !== order.status) {
          await loadState();
        }
      } catch {
        // Socket.IO remains the fast path. A later fallback tick, reconnect,
        // focus event or manual refresh can still recover canonical REST state.
      }
    }

    const timer = window.setInterval(refreshTrackingFallback, 30000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [loadState, orderId, order?.status]);

  async function verifyCheckoutResponse(response) {
    const { data } = await api.post(`/orders/${orderId}/payment/verify`, {
      razorpayOrderId: response.razorpay_order_id,
      razorpayPaymentId: response.razorpay_payment_id,
      razorpaySignature: response.razorpay_signature,
    });

    setPayment(data.data.payment);
    setMatching(data.data.matching ?? null);
    await loadState();
    setMessage('Test payment confirmed by RouteBite. Matching and offer dispatch have started.');
  }

  async function handlePay() {
    setBusy(true);
    setError('');
    setMessage('');

    try {
      const { data } = await api.post(
        `/orders/${orderId}/payment`,
        { useWalletBalance },
        { headers: { 'Idempotency-Key': newIdempotencyKey() } },
      );

      setPayment(data.data.payment);

      if (data.data.walletPaidInFull || data.data.payment?.status === 'PAYMENT_CONFIRMED') {
        await loadState();
        setMessage(
          data.data.walletPaidInFull
            ? 'Paid in full using your RouteBite wallet. Matching and offer dispatch have started.'
            : 'This test payment is already confirmed.',
        );
        return;
      }

      if (!data.data.checkout) {
        throw new Error('Checkout information is unavailable for this payment attempt.');
      }

      await loadRazorpayCheckout();

      const options = {
        key: data.data.checkout.keyId,
        amount: data.data.checkout.amountPaise,
        currency: data.data.checkout.currency,
        order_id: data.data.checkout.providerOrderId,
        name: data.data.checkout.name,
        description: data.data.checkout.description,
        prefill: {
          name: user?.name ?? '',
          email: user?.email ?? '',
          contact: user?.phone ?? '',
        },
        theme: {
          color: '#E95A3D',
        },
        handler: async (response) => {
          setBusy(true);
          setError('');
          try {
            await verifyCheckoutResponse(response);
          } catch (verificationError) {
            setError(
              verificationError.response?.data?.error?.message ??
                'Checkout returned success, but RouteBite could not verify the payment.',
            );
          } finally {
            setBusy(false);
          }
        },
        modal: {
          ondismiss: () => {
            setMessage('Test checkout closed. You can retry this payment attempt safely.');
            setBusy(false);
          },
        },
      };

      const checkout = new window.Razorpay(options);
      checkout.on('payment.failed', (response) => {
        setError(
          response.error?.description ??
            'The Razorpay test payment did not complete. Your request has not been sent to partners.',
        );
        setBusy(false);
      });
      checkout.open();
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ??
          requestError.message ??
          'Could not start test checkout.',
      );
      setBusy(false);
    }
  }

  async function handleTopupPay() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { data } = await api.post(`/orders/${orderId}/topup/checkout`);
      const checkout = data.data.checkout;
      if (!checkout) {
        throw new Error('Top-up checkout details unavailable.');
      }
      setTopupStatus('pending');
      await loadRazorpayCheckout();

      const razorpay = new window.Razorpay({
        key: checkout.keyId,
        amount: checkout.amountPaise,
        currency: checkout.currency,
        name: checkout.name,
        description: 'RouteBite food price difference top-up',
        order_id: checkout.providerOrderId,
        handler: async (response) => {
          setBusy(true);
          setError('');
          try {
            await api.post(`/orders/${orderId}/topup/verify`, {
              razorpayOrderId: response.razorpay_order_id,
              razorpayPaymentId: response.razorpay_payment_id,
              razorpaySignature: response.razorpay_signature,
            });
            setTopupStatus('paid');
            await loadState();
            setMessage('Payment received. Your rider is collecting your food.');
          } catch (verifyError) {
            setTopupStatus('failed');
            setError(
              verifyError.response?.data?.error?.message ??
                'Top-up verification failed.',
            );
          } finally {
            setBusy(false);
          }
        },
        modal: {
          ondismiss: () => {
            setBusy(false);
          },
        },
      });
      razorpay.on('payment.failed', (failure) => {
        setTopupStatus('failed');
        setError(failure.error?.description ?? 'Top-up payment failed. You can retry within the window.');
        setBusy(false);
      });
      razorpay.open();
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ??
          requestError.message ??
          'Could not start top-up checkout.',
      );
      setBusy(false);
    }
  }

  async function handlePriceDecision(decision) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { data } = await api.post(
        `/orders/${orderId}/price-adjustment/${decision === 'APPROVE' ? 'approve' : 'reject'}`,
      );
      setOrder(data.data.order);

      if (decision === 'APPROVE' && data.data.checkout) {
        const checkout = data.data.checkout;
        setTopupStatus('pending');
        await loadRazorpayCheckout();

        const razorpay = new window.Razorpay({
          key: checkout.keyId,
          amount: checkout.amountPaise,
          currency: checkout.currency,
          name: checkout.name,
          description: 'RouteBite food price difference top-up',
          order_id: checkout.providerOrderId,
          handler: async (response) => {
            setBusy(true);
            setError('');
            try {
              await api.post(`/orders/${orderId}/payment/verify`, {
                razorpayOrderId: response.razorpay_order_id,
                razorpayPaymentId: response.razorpay_payment_id,
                razorpaySignature: response.razorpay_signature,
              });
              setTopupStatus('paid');
              await loadState();
              setMessage('Top-up paid and higher food price approved. Your partner can continue the pickup.');
            } catch (verifyError) {
              setTopupStatus('failed');
              setError(
                verifyError.response?.data?.error?.message ??
                  'Could not verify top-up payment.',
              );
            } finally {
              setBusy(false);
            }
          },
          modal: {
            ondismiss: () => {
              setMessage('Top-up payment was dismissed. Click Approve again to complete payment.');
            },
          },
        });

        razorpay.on('payment.failed', async (failure) => {
          setTopupStatus('failed');
          setError(failure.error?.description ?? 'Top-up payment failed.');
          try {
            await api.post(`/orders/${orderId}/price-adjustment/topup-failed`, {
              providerOrderId: checkout.providerOrderId,
              reason: failure.error?.description ?? 'Top-up payment failed.',
            });
            await loadState();
          } catch {
            // Keep visible failure message.
          }
        });

        razorpay.open();
        return;
      }

      setMessage(
        decision === 'APPROVE'
          ? 'Higher food price approved. Your partner can continue the pickup.'
          : 'Higher food price rejected. The request was cancelled before purchase.',
      );
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ??
          requestError.message ??
          'Could not save your price decision.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRematchDecision(decision) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { data } = await api.post(`/orders/${orderId}/rematch-decision`, { decision });
      setOrder(data.data.order);
      await loadState();
      setMessage(
        decision === 'REMATCH'
          ? 'Finding another rider for your order. The new rider will confirm the food price again.'
          : 'Order cancelled and refund initiated.',
      );
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ??
          'Could not save your rematch decision.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRematchOriginalPrice() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { data } = await api.post(`/orders/${orderId}/price-adjustment/rematch-original`);
      setOrder(data.data.order);
      await loadState();
      setMessage('Searching for another rider at your original estimated price.');
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ??
          'Could not start rematch at original price.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateDeliveryOtp() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { data } = await api.post(`/orders/${orderId}/delivery-otp`);
      setOrder(data.data.order);
      setRevealedOtp(data.data.deliveryOtp);
      setMessage('Fresh delivery OTP generated. Share it only after the food is physically with you.');
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ??
          'Could not generate a delivery OTP.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelOrder() {
    const confirmedCancel = window.confirm(
      'Cancel this RouteBite request? Automatic cancellation is only allowed before food pickup.',
    );
    if (!confirmedCancel) return;

    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { data } = await api.post(`/orders/${orderId}/cancel`, {
        reason: 'Customer cancelled from order details.',
      });
      setOrder(data.data.order);
      setMatching(null);
      setTracking(null);
      setRevealedOtp(null);
      setMessage('Request cancelled before food pickup. Demo refund accounting is now available.');
    } catch (requestError) {
      setError(
        requestError.response?.data?.error?.message ??
          'Could not cancel this request.',
      );
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return <main className="order-shell"><p>Loading checkout…</p></main>;
  }

  if (!order) {
    return (
      <main className="order-shell">
        <section className="orders-card">
          <p className="form-error">{error || 'Order not found.'}</p>
          <Link className="secondary-link" to="/orders">Back to requests</Link>
        </section>
      </main>
    );
  }

  const pricing = order.pricing;
  const adjustment = order.priceAdjustment ?? {};
  const otpState = order.deliveryOtp ?? {};
  const payable = ['DRAFT', 'AWAITING_PAYMENT'].includes(order.status);
  const confirmed = payment?.status === 'PAYMENT_CONFIRMED' || !payable;
  const canCancel = Boolean(order.cancellable);
  const purchasedAfterCutoff =
    !canCancel &&
    Boolean(adjustment.paymentProofSubmittedAt || adjustment.foodPurchaseCommitted) &&
    !['COMPLETED', 'CANCELLED', 'MATCHING_FAILED', 'ADMIN_REVIEW_REQUIRED'].includes(order.status);
  const matchingActive = order.status === 'MATCHING';
  const waitingForHorizon = matchingActive && matching?.status === 'WAITING_FOR_HORIZON';
  const candidatesReady = matchingActive && matching?.status === 'CANDIDATES_READY';
  const noCandidates = order.status === 'MATCHING_FAILED' || (matchingActive && matching?.status === 'NO_CANDIDATES');

  return (
    <main className="order-shell">
      <section className="checkout-card">
        <div className="order-page-heading checkout-heading">
          <div>
            <p className="eyebrow">Razorpay Test Mode</p>
            <h1>Confirm your request</h1>
            <p className="form-intro">
              Review the server-calculated estimate and follow the delivery state here.
            </p>
          </div>
          <Link className="secondary-link" to="/orders">My requests</Link>
        </div>

        <section className="checkout-request-summary">
          <span className="order-status-chip">{order.status}</span>
          <h2>{order.vendorDisplayName}</h2>
          <p>{order.requestedItems}</p>
          <div className="checkout-route-row">
            <span><strong>Pickup</strong>{order.pickup.label}</span>
            <span>→</span>
            <span><strong>Drop</strong>{order.drop.label}</span>
          </div>
        </section>

        <section className="checkout-breakdown">
          <div><span>Food estimate</span><strong>{formatMoney(pricing.estimatedFoodCostPaise)}</strong></div>
          {adjustment.actualFoodCostPaise != null ? (
            <div><span>Actual food price</span><strong>{formatMoney(adjustment.actualFoodCostPaise)}</strong></div>
          ) : null}
          <div><span>Delivery</span><strong>{formatMoney(pricing.customerDeliveryChargePaise)}</strong></div>
          <div><span>Platform fee</span><strong>{formatMoney(pricing.platformFeePaise)}</strong></div>
          <div className="checkout-total">
            <span>{pricing.finalCustomerTotalPaise != null ? 'Final total' : 'Estimated total'}</span>
            <strong>{formatMoney(pricing.finalCustomerTotalPaise ?? pricing.estimatedCustomerTotalPaise)}</strong>
          </div>
          {adjustment.waivedDifferencePaise > 0 ? (
            <div>
              <span>Rounding difference</span>
              <strong>{formatMoney(adjustment.waivedDifferencePaise)} rounding difference, not refunded</strong>
            </div>
          ) : null}
          {adjustment.refundedOrCreditedPaise > 0 ? (
            <div>
              <span>{adjustment.refundChoice === 'WALLET_CREDIT' ? 'Credited to wallet' : adjustment.refundChoice === 'TIP_PARTNER' ? 'Tipped to rider' : 'Refunded'}</span>
              <strong>{formatMoney(adjustment.refundedOrCreditedPaise)}</strong>
            </div>
          ) : null}
          {adjustment.receiptUrl ? (
            <div>
              <span>Vendor receipt</span>
              <a className="secondary-link" href={adjustment.receiptUrl} target="_blank" rel="noreferrer">View receipt</a>
            </div>
          ) : null}
        </section>

        {confirmed &&
        adjustment.status === 'AUTO_DECREASED' &&
        !['COMPLETED', 'CANCELLED', 'MATCHING_FAILED', 'ADMIN_REVIEW_REQUIRED'].includes(order.status) ? (
          <div className="checkout-success-panel">
            <strong>Lower food price reported</strong>
            <p>
              {pricing.estimatedFoodCostPaise - (adjustment.actualFoodCostPaise ?? pricing.estimatedFoodCostPaise) >= 1000
                ? `The food cost ${formatMoney(adjustment.actualFoodCostPaise)} instead of ${formatMoney(pricing.estimatedFoodCostPaise)}. ${formatMoney(pricing.estimatedFoodCostPaise - adjustment.actualFoodCostPaise)} will be returned after delivery.`
                : `The food cost ${formatMoney(adjustment.actualFoodCostPaise)} instead of ${formatMoney(pricing.estimatedFoodCostPaise)}. ${formatMoney(pricing.estimatedFoodCostPaise - adjustment.actualFoodCostPaise)} rounding difference, not refunded.`}
            </p>
          </div>
        ) : null}

        {payment ? (
          <div className="payment-status-row">
            <span>Payment status</span>
            <strong>{payment.status}</strong>
          </div>
        ) : null}

        {payment && ['REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED'].includes(payment.status) ? (
          <div className="checkout-success-panel">
            <strong>
              {payment.status === 'REFUNDED'
                ? `Refund processed (${formatMoney(payment.refundedAmountPaise || payment.amountPaise)})`
                : payment.status === 'REFUND_PENDING'
                  ? 'Refund initiated'
                  : 'Refund requires review'}
            </strong>
            <p>
              {payment.status === 'REFUNDED'
                ? 'Your payment has been refunded. It can take 5 to 7 working days to show in your account.'
                : payment.status === 'REFUND_PENDING'
                  ? 'Your refund has been initiated with Razorpay and is awaiting confirmation.'
                  : payment.refundFailureReason || 'Automatic refund could not be completed and has been flagged for admin review.'}
            </p>
            {payment.providerRefundId ? <small>Refund reference: {payment.providerRefundId}</small> : null}
          </div>
        ) : null}

        {confirmed && order.status === 'ASSIGNED' ? (
          <div className="checkout-success-panel">
            <strong>Partner accepted your request</strong>
            <p>Your partner has the job. The next step is to start heading to the food pickup.</p>
          </div>
        ) : null}

        {confirmed && order.status === 'PARTNER_TO_PICKUP' ? (
          <div className="checkout-success-panel">
            <strong>
              {adjustment.topupStatus === 'PAID'
                ? 'Payment received. Your rider is collecting your food.'
                : adjustment.paymentProofSubmittedAt
                  ? 'Food bought'
                  : adjustment.quotedAt
                    ? 'Rider is paying'
                    : 'Partner is handling the pickup'}
            </strong>
            <p>
              {adjustment.topupStatus === 'PAID'
                ? 'Extra payment confirmed. Your rider can now pick up the food and start delivery.'
                : adjustment.paymentProofSubmittedAt
                  ? 'Your rider has paid the shop and uploaded payment proof. Pickup confirmation is next.'
                  : adjustment.quotedAt
                    ? adjustment.status === 'AUTO_DECREASED'
                      ? `Rider at the shop, quote received (${formatMoney(adjustment.quotePaise ?? adjustment.actualFoodCostPaise)}). Rider is paying now.`
                      : adjustment.status === 'APPROVED'
                        ? 'Price increase approved. Your rider is paying the shop now.'
                        : 'Rider at the shop, quote received. Rider is paying the shop now.'
                    : 'Your partner is heading to the food place and will confirm the price before paying.'}
            </p>
            <div style={{ marginTop: '0.5rem', fontSize: '0.85rem', opacity: 0.85 }}>
              {[
                adjustment.quotedAt ? '✓ Rider at the shop' : '○ Rider at the shop',
                adjustment.approvedAt ? '✓ Price increase approved' : null,
                adjustment.paymentProofSubmittedAt ? '✓ Rider paid the shop' : null,
                adjustment.topupStatus === 'PAID' ? '✓ You paid the extra amount' : null,
                order.pickedUpAt ? '✓ Food picked up' : null,
              ]
                .filter(Boolean)
                .join(' → ')}
            </div>
          </div>
        ) : null}

        {confirmed && order.status === 'AWAITING_CUSTOMER_TOPUP' ? (
          <div className="price-approval-panel">
            <strong>Rider paid the shop — pay extra {formatMoney(adjustment.differenceToPayPaise ?? adjustment.differencePaise)}</strong>
            <p>You only pay what the shop&apos;s receipt shows.</p>
            <p>
              Original estimate: {formatMoney(pricing.estimatedFoodCostPaise)}<br />
              Amount on rider&apos;s receipt: {formatMoney(adjustment.amountPaidPaise ?? adjustment.actualFoodCostPaise)}<br />
              Extra amount to pay: <strong>{formatMoney(adjustment.differenceToPayPaise ?? adjustment.differencePaise)}</strong>
            </p>
            {adjustment.receiptUrl ? (
              <div className="price-approval-receipt">
                <span>Payment proof screenshot from your rider</span>
                <a href={adjustment.receiptUrl} target="_blank" rel="noreferrer">
                  <img
                    className="price-approval-receipt-image"
                    src={adjustment.receiptUrl}
                    alt="Rider payment proof"
                  />
                </a>
                <a className="secondary-link compact-button" href={adjustment.receiptUrl} target="_blank" rel="noreferrer">
                  Open full screenshot
                </a>
              </div>
            ) : null}
            {adjustment.topupDueAt ? (
              <small>Pay before {formatDate(adjustment.topupDueAt)} to avoid admin hold.</small>
            ) : null}
            <div className="price-approval-actions" style={{ marginTop: '0.75rem' }}>
              <button className="primary-button" type="button" disabled={busy} onClick={handleTopupPay}>
                {busy ? 'Opening checkout…' : `Pay ${formatMoney(adjustment.differenceToPayPaise ?? adjustment.differencePaise)}`}
              </button>
              <button
                className="secondary-button"
                type="button"
                disabled={busy}
                onClick={() => setShowProblemBox((v) => !v)}
              >
                Report a problem
              </button>
            </div>
            {showProblemBox ? (
              <div style={{ display: 'grid', gap: '0.5rem', marginTop: '0.75rem' }}>
                <input
                  type="text"
                  value={problemMessage}
                  onChange={(e) => setProblemMessage(e.target.value)}
                  placeholder="Describe what looks wrong with the screenshot"
                />
                <div className="price-approval-actions">
                  <button
                    className="primary-button"
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError('');
                      try {
                        await api.post(`/orders/${orderId}/report-problem`, {
                          message: problemMessage.trim() || 'Customer questioned the payment proof screenshot.',
                        });
                        setShowProblemBox(false);
                        await loadState();
                        setMessage('Problem reported. Timer paused while operations reviews the receipt.');
                      } catch (err) {
                        setError(err.response?.data?.error?.message ?? 'Could not report problem.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Submit problem report
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {confirmed && order.status === 'AWAITING_CUSTOMER_REMATCH_DECISION' ? (
          <div className="price-approval-panel">
            <strong>Your rider could not deliver this order</strong>
            <p>
              Your payment is safe. Do you want us to find another rider?
              {order.recovery?.reason ? (
                <>
                  <br />
                  Reason: {order.recovery.reason}
                </>
              ) : null}
            </p>
            <p>The new rider will confirm the food price again.</p>
            {order.recovery?.rematchDecisionExpiresAt ? (
              <small>Respond before {formatDate(order.recovery.rematchDecisionExpiresAt)} or the order will be cancelled and refunded automatically.</small>
            ) : null}
            <div className="price-approval-actions">
              <button
                className="primary-button"
                type="button"
                disabled={busy}
                onClick={() => handleRematchDecision('REMATCH')}
              >
                {busy ? 'Saving…' : 'Find another rider'}
              </button>
              <button
                className="secondary-button"
                type="button"
                disabled={busy}
                onClick={() => handleRematchDecision('CANCEL')}
              >
                Cancel and refund
              </button>
            </div>
          </div>
        ) : null}

        {confirmed && order.status === 'PRICE_CONFIRMATION_REQUIRED' ? (
          <div className="price-approval-panel">
            <strong>Vendor price increased — your approval is required</strong>
            <p>
              Old estimate: {formatMoney(pricing.estimatedFoodCostPaise)}<br />
              New quoted price: {formatMoney(adjustment.quotePaise ?? adjustment.actualFoodCostPaise)}<br />
              Difference: {formatMoney(adjustment.differencePaise)}
            </p>
            <p className="partner-mode-note">
              <strong>After you approve, you can no longer cancel this order.</strong>
            </p>
            {adjustment.receiptUrl ? (
              <div className="price-approval-receipt">
                <span>Payment / bill proof from your partner</span>
                <a href={adjustment.receiptUrl} target="_blank" rel="noreferrer">
                  <img
                    className="price-approval-receipt-image"
                    src={adjustment.receiptUrl}
                    alt="Partner payment or bill proof"
                  />
                </a>
                <a className="secondary-link compact-button" href={adjustment.receiptUrl} target="_blank" rel="noreferrer">
                  Open full screenshot
                </a>
              </div>
            ) : null}
            <small>Respond before {formatDate(adjustment.approvalExpiresAt)}. Your partner is told not to buy the food until you approve and pay the difference.</small>
            {topupStatus !== 'idle' ? (
              <p>
                Top-up status:{' '}
                <strong>
                  {topupStatus === 'pending'
                    ? 'Payment pending'
                    : topupStatus === 'paid'
                      ? 'Paid'
                      : 'Payment failed'}
                </strong>
              </p>
            ) : null}
            <div className="price-approval-actions">
              <button className="primary-button" type="button" disabled={busy} onClick={() => handlePriceDecision('APPROVE')}>
                {busy ? 'Saving…' : `Approve ${formatMoney(adjustment.actualFoodCostPaise)}`}
              </button>
              <button className="secondary-button" type="button" disabled={busy} onClick={handleRematchOriginalPrice}>
                Find another rider at original price
              </button>
              <button className="secondary-button" type="button" disabled={busy} onClick={() => handlePriceDecision('REJECT')}>
                Reject & cancel
              </button>
            </div>
          </div>
        ) : null}

        {confirmed && order.status === 'PICKED_UP' ? (
          <div className="checkout-success-panel">
            <strong>Food picked up</strong>
            <p>Your partner has the food. Live tracking will begin when they press Start delivery.</p>
          </div>
        ) : null}

        {confirmed && order.status === 'OUT_FOR_DELIVERY' ? (
          <>
            <div className="checkout-success-panel">
              <strong>Your food is on the way</strong>
              <p>The partner started delivery. Foreground location updates are shared while the active delivery page remains open.</p>
            </div>
            <LiveTrackingCard tracking={tracking} dropLabel={order.drop.label} />
          </>
        ) : null}

        {confirmed && order.status === 'DELIVERY_OTP_REQUIRED' ? (
          <>
            <div className="price-approval-panel delivery-otp-panel">
              <strong>Partner is at your drop — confirm only after handoff</strong>
              <p>
                Generate a 6-digit delivery OTP and tell it to the partner only after you have physically received the food. RouteBite stores only a hash of the code.
              </p>
              {revealedOtp ? (
                <div className="delivery-otp-code">
                  <span>Your delivery OTP</span>
                  <strong>{revealedOtp.otp}</strong>
                  <small>Expires {formatDate(revealedOtp.expiresAt)}</small>
                </div>
              ) : otpState.generated ? (
                <p>
                  An OTP is already active until {formatDate(otpState.expiresAt)}, but RouteBite cannot reveal it again after refresh. Generate a new code if you no longer have it.
                </p>
              ) : (
                <p>No OTP has been generated yet.</p>
              )}
              <button
                className="primary-button"
                type="button"
                disabled={busy}
                onClick={handleGenerateDeliveryOtp}
              >
                {busy ? 'Generating…' : otpState.generated ? 'Generate a new OTP' : 'Generate delivery OTP'}
              </button>
            </div>
            <LiveTrackingCard tracking={tracking} dropLabel={order.drop.label} />
          </>
        ) : null}

        {confirmed && order.status === 'COMPLETED' ? (
          <div className="checkout-success-panel">
            <strong>Delivery completed</strong>
            <p>The delivery OTP was verified, the partner was released from this order, and RouteBite recorded completion once.</p>
            {order.completedAt ? <small>Completed {formatDate(order.completedAt)}</small> : null}

            {adjustment.refundDuePaise > 0 && adjustment.refundChoice === 'NONE' ? (
              <div className="price-approval-panel" style={{ marginTop: '1rem' }}>
                <strong>Choose how to receive your {formatMoney(adjustment.refundDuePaise)} difference</strong>
                <p>
                  Good news. Your food cost {formatMoney(adjustment.actualFoodCostPaise)} instead of {formatMoney(pricing.estimatedFoodCostPaise)}. Choose how to get your {formatMoney(adjustment.refundDuePaise)} back.
                </p>
                <div className="price-approval-actions">
                  <button
                    className="primary-button"
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError('');
                      try {
                        await api.post(`/orders/${orderId}/difference-refund-choice`, { method: 'REFUND_TO_ORIGINAL' });
                        await loadState();
                        setMessage('Bank/card refund initiated (5 to 7 working days).');
                      } catch (err) {
                        setError(err.response?.data?.error?.message ?? 'Could not submit refund choice.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Refund to original method
                  </button>
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError('');
                      try {
                        await api.post(`/orders/${orderId}/difference-refund-choice`, { method: 'WALLET_CREDIT' });
                        await loadState();
                        setMessage(`${formatMoney(adjustment.refundDuePaise)} credited to your wallet.`);
                      } catch (err) {
                        setError(err.response?.data?.error?.message ?? 'Could not credit wallet.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Credit to Wallet (instant)
                  </button>
                  {adjustment.tipOptionEnabled ? (
                    <button
                      className="secondary-button"
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setError('');
                        try {
                          await api.post(`/orders/${orderId}/difference-refund-choice`, { method: 'TIP_PARTNER' });
                          await loadState();
                          setMessage('Tip sent to your delivery partner.');
                        } catch (err) {
                          setError(err.response?.data?.error?.message ?? 'Could not apply rider tip.');
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Tip the rider with this amount
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {adjustment.refundChoice && adjustment.refundChoice !== 'NONE' ? (
              <p style={{ marginTop: '0.75rem' }}>
                {adjustment.refundChoice === 'WALLET_CREDIT'
                  ? `${formatMoney(adjustment.refundedOrCreditedPaise || adjustment.refundDuePaise)} credited to your RouteBite wallet.`
                  : adjustment.refundChoice === 'TIP_PARTNER'
                    ? `You tipped your rider ${formatMoney(adjustment.refundedOrCreditedPaise || adjustment.refundDuePaise)}.`
                    : `Refund of ${formatMoney(adjustment.refundDuePaise)} to your original payment method is ${payment?.status === 'REFUNDED' ? 'completed' : 'processing'}.`}
              </p>
            ) : null}

            {!adjustment.disputedAt ? (
              <div style={{ marginTop: '0.75rem' }}>
                {!showDisputeBox ? (
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={busy}
                    onClick={() => setShowDisputeBox(true)}
                  >
                    Dispute this amount
                  </button>
                ) : (
                  <div style={{ display: 'grid', gap: '0.5rem', marginTop: '0.5rem' }}>
                    <input
                      type="text"
                      value={disputeReason}
                      placeholder="Describe the amount issue (optional)"
                      onChange={(e) => setDisputeReason(e.target.value)}
                    />
                    <div className="price-approval-actions">
                      <button
                        className="primary-button"
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          setError('');
                          try {
                            await api.post(`/orders/${orderId}/difference-dispute`, {
                              reason: disputeReason.trim() || 'Customer disputed reported food price',
                            });
                            setShowDisputeBox(false);
                            await loadState();
                            setMessage('Your dispute has been flagged for admin review.');
                          } catch (err) {
                            setError(
                              err.response?.data?.error?.details?.[0]?.message ??
                                err.response?.data?.error?.message ??
                                'Could not submit dispute.',
                            );
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        Submit dispute
                      </button>
                      <button
                        className="secondary-button"
                        type="button"
                        disabled={busy}
                        onClick={() => setShowDisputeBox(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p style={{ marginTop: '0.75rem' }}>Dispute submitted for admin review.</p>
            )}
          </div>
        ) : null}

        {confirmed && order.status === 'CANCELLED' && adjustment.status === 'REJECTED' ? (
          <div className="matching-failed-panel">
            <strong>Price change rejected</strong>
            <p>The request was cancelled before the partner purchased the food.</p>
          </div>
        ) : null}

        {order.status === 'CANCELLED' && adjustment.status !== 'REJECTED' ? (
          <div className="matching-failed-panel">
            <strong>Request cancelled</strong>
            <p>{order.recovery?.reason || 'This request was cancelled before food pickup.'}</p>
            {confirmed ? (
              <Link className="primary-link" to={`/orders/${orderId}/ledger`}>View demo refund</Link>
            ) : null}
          </div>
        ) : null}

        {confirmed && order.status === 'ADMIN_REVIEW_REQUIRED' ? (
          <div className="matching-failed-panel">
            <strong>Order needs review</strong>
            <p>{order.recovery?.reason || 'This order needs operations review before the prototype can resolve its financial outcome.'}</p>
          </div>
        ) : null}

        {confirmed && waitingForHorizon ? (
          <div className="checkout-success-panel">
            <strong>Payment confirmed — matching scheduled</strong>
            <p>
              This is a future delivery, so RouteBite will start live matching around {formatDate(matching.resumeAt)} instead of failing it hours too early.
            </p>
          </div>
        ) : null}

        {confirmed && candidatesReady ? (
          <div className="checkout-success-panel">
            <strong>Offers are live</strong>
            <p>
              RouteBite found {matching.eligibleCandidateCount} eligible candidate{matching.eligibleCandidateCount === 1 ? '' : 's'}. The highest-ranked available batch is being offered for 20 seconds before fallback advances.
            </p>
          </div>
        ) : null}

        {confirmed && matchingActive && !waitingForHorizon && !candidatesReady && !noCandidates ? (
          <div className="checkout-success-panel">
            <strong>Payment confirmed — finding a partner</strong>
            <p>RouteBite is evaluating verified nearby and on-my-way partners against this delivery window.</p>
          </div>
        ) : null}

        {confirmed && noCandidates ? (
          <div className="matching-failed-panel">
            <strong>No eligible partner right now</strong>
            <p>
              No partner is available to accept this request right now.
            </p>
          </div>
        ) : null}

        {message ? <p className="success-message">{message}</p> : null}
        {error ? <p className="form-error">{error}</p> : null}

        {!confirmed && payable ? (
          <>
            {walletBalancePaise > 0 ? (
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
                <input
                  type="checkbox"
                  checked={useWalletBalance}
                  onChange={(event) => setUseWalletBalance(event.target.checked)}
                />
                <span>Use wallet balance ({formatMoney(walletBalancePaise)} available)</span>
              </label>
            ) : null}
            <TermsDialogTrigger />
            <button className="primary-button checkout-pay-button" type="button" disabled={busy} onClick={handlePay}>
              {busy
                ? 'Preparing test checkout…'
                : useWalletBalance && walletBalancePaise >= pricing.estimatedCustomerTotalPaise
                  ? `Pay with Wallet · ${formatMoney(pricing.estimatedCustomerTotalPaise)}`
                  : `Pay & Find Partner · ${formatMoney(Math.max(0, pricing.estimatedCustomerTotalPaise - (useWalletBalance ? walletBalancePaise : 0)))}`}
            </button>
          </>
        ) : null}

        {canCancel ? (
          <button className="secondary-button checkout-pay-button" type="button" disabled={busy} onClick={handleCancelOrder}>
            {busy ? 'Working…' : 'Cancel request'}
          </button>
        ) : purchasedAfterCutoff ? (
          <div className="matching-failed-panel" style={{ marginTop: '0.75rem' }}>
            <p>
              {order.cancelBlockedReason || 'Your rider has already bought your food. This order can no longer be cancelled.'}
            </p>
            <button
              className="secondary-button"
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  await api.post(`/orders/${orderId}/support-request`, {
                    reason: 'Customer requested help after food purchase.',
                  });
                  await loadState();
                  setMessage('Support review requested. Our team will check this order.');
                } catch (err) {
                  setError(err.response?.data?.error?.message ?? 'Could not submit support request.');
                } finally {
                  setBusy(false);
                }
              }}
            >
              Need help?
            </button>
          </div>
        ) : null}

        {!confirmed && !payable ? (
          <p className="form-error">This order is not currently payable.</p>
        ) : null}
      </section>

      <OrderChatWidget
        orderId={orderId}
        orderStatus={order?.status}
        autoOpenOnReady
      />
    </main>
  );
}
