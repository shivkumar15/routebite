import { useEffect, useState } from 'react';
import api from '../../api/axios.js';
import { socket } from '../../socket/socket.js';

function formatMoney(paise) {
  return `₹${(Number(paise) / 100).toFixed(2)}`;
}

function rupeesToPaise(value) {
  const normalized = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(paise) ? paise : null;
}

export default function ActiveDeliveryCard({ order: initialOrder, onOrderChange, onCompleted }) {
  const [order, setOrder] = useState(initialOrder);
  const [actualPrice, setActualPrice] = useState('');
  const [receiptFile, setReceiptFile] = useState(null);
  const [amountPaidInput, setAmountPaidInput] = useState('');
  const [paymentProofFile, setPaymentProofFile] = useState(null);
  const [editingProof, setEditingProof] = useState(false);
  const [deliveryOtp, setDeliveryOtp] = useState('');
  const [refusalCode, setRefusalCode] = useState('VENDOR_CLOSED');
  const [refusalNote, setRefusalNote] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  function applyOrder(nextOrder) {
    setOrder(nextOrder);
    onOrderChange?.(nextOrder);
  }

  function finishOrder(completedOrder) {
    setOrder(null);
    onOrderChange?.(null);
    onCompleted?.(completedOrder);
  }

  useEffect(() => {
    setOrder(initialOrder);
  }, [initialOrder]);

  useEffect(() => {
    setActualPrice(
      order?.priceAdjustment?.actualFoodCostPaise != null
        ? (order.priceAdjustment.actualFoodCostPaise / 100).toFixed(2)
        : '',
    );
    const quoteOrActual =
      order?.priceAdjustment?.quotePaise ?? order?.priceAdjustment?.actualFoodCostPaise;
    setAmountPaidInput(
      quoteOrActual != null ? (quoteOrActual / 100).toFixed(2) : '',
    );
    setReceiptFile(null);
    setEditingProof(false);
  }, [order?.id, order?.priceAdjustment?.actualFoodCostPaise, order?.priceAdjustment?.quotePaise]);

  useEffect(() => {
    if (!order) return undefined;

    async function refreshActiveOrder(payload) {
      if (payload?.orderId !== order.id) return;
      try {
        const { data } = await api.get('/partner/active-order');
        if (!data.data.order) {
          finishOrder({ id: order.id, status: payload.status ?? 'COMPLETED' });
          return;
        }
        applyOrder(data.data.order);
        if (payload.status === 'PARTNER_TO_PICKUP') setMessage('Customer approved the higher food price.');
        if (payload.expiresAt) setMessage('Customer generated a delivery OTP. Ask them for the 6-digit code after handoff.');
      } catch {
        // REST remains authoritative; a later dashboard refresh can recover.
      }
    }

    socket.on('price:approved', refreshActiveOrder);
    socket.on('price:rejected', refreshActiveOrder);
    socket.on('price:timed-out', refreshActiveOrder);
    socket.on('delivery:otp-generated', refreshActiveOrder);
    socket.on('order:completed', refreshActiveOrder);
    socket.on('order:cancelled', refreshActiveOrder);

    return () => {
      socket.off('price:approved', refreshActiveOrder);
      socket.off('price:rejected', refreshActiveOrder);
      socket.off('price:timed-out', refreshActiveOrder);
      socket.off('delivery:otp-generated', refreshActiveOrder);
      socket.off('order:completed', refreshActiveOrder);
      socket.off('order:cancelled', refreshActiveOrder);
    };
  }, [order, onOrderChange, onCompleted]);

  useEffect(() => {
    if (order?.status !== 'DELIVERY_OTP_REQUIRED' || !navigator.geolocation) return undefined;
    let active = true;
    function pushLocation() {
      navigator.geolocation.getCurrentPosition(
        async (position) => {
          if (!active) return;
          try {
            await api.put('/partner/active-order/location', {
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
              accuracyMeters: position.coords.accuracy,
            });
          } catch {
            // Keep OTP confirmation usable; REST state stays authoritative.
          }
        },
        () => {},
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 3000 },
      );
    }
    pushLocation();
    const timer = window.setInterval(pushLocation, 12000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [order?.id, order?.status]);

  if (!order) return null;

  async function runAction(path, successMessage) {
    setBusy(path);
    setError('');
    setMessage('');
    try {
      const { data } = await api.post(path);
      applyOrder(data.data.order);
      setMessage(successMessage);
    } catch (requestError) {
      setError(requestError.response?.data?.error?.message ?? 'Could not update this delivery.');
    } finally {
      setBusy('');
    }
  }

  async function reportPrice(event) {
    event.preventDefault();
    const quotePaise = rupeesToPaise(actualPrice);
    if (quotePaise == null) {
      setError('Enter the quoted food amount in rupees with up to two decimal places.');
      return;
    }
    setBusy('price');
    setError('');
    setMessage('');
    try {
      const { data } = await api.post('/partner/active-order/price-increase-request', {
        quotedFoodCostPaise: quotePaise,
      });
      applyOrder(data.data.order);
      setAmountPaidInput((quotePaise / 100).toFixed(2));
      setMessage(
        data.data.order.status === 'PRICE_CONFIRMATION_REQUIRED'
          ? 'Waiting for customer approval. Do not pay the shop yet.'
          : 'No approval needed, you can pay now. Upload your payment screenshot after paying.',
      );
    } catch (requestError) {
      setError(requestError.response?.data?.error?.message ?? 'Could not submit the price quote.');
    } finally {
      setBusy('');
    }
  }

  async function submitPaymentProofForm(event) {
    event.preventDefault();
    const amountPaidPaise = rupeesToPaise(amountPaidInput || String(((order.priceAdjustment?.quotePaise ?? order.priceAdjustment?.actualFoodCostPaise ?? 0) / 100).toFixed(2)));
    if (amountPaidPaise == null) {
      setError('Enter the exact amount paid in rupees.');
      return;
    }
    if (!paymentProofFile) {
      setError('Upload a screenshot of your payment to the shop.');
      return;
    }
    setBusy('payment-proof');
    setError('');
    setMessage('');
    try {
      const formData = new FormData();
      formData.append('purpose', 'PAYMENT_PROOF');
      formData.append('file', paymentProofFile);
      const uploadResponse = await api.post('/uploads', formData);
      const paymentProofAssetId = uploadResponse.data.data.asset.id;

      const { data } = await api.post('/partner/active-order/payment-proof', {
        amountPaidPaise,
        paymentProofAssetId,
      });
      applyOrder(data.data.order);
      setEditingProof(false);
      setPaymentProofFile(null);
      setMessage(
        data.data.order.status === 'AWAITING_CUSTOMER_TOPUP'
          ? `Waiting for customer to pay ₹${((data.data.order.priceAdjustment?.differenceToPayPaise ?? 0) / 100).toFixed(2)}.`
          : 'Payment proof uploaded. You can now confirm pickup.',
      );
    } catch (requestError) {
      setError(requestError.response?.data?.error?.message ?? 'Could not upload payment proof.');
    } finally {
      setBusy('');
    }
  }

  async function verifyOtp(event) {
    event.preventDefault();
    if (!/^\d{6}$/.test(deliveryOtp)) {
      setError('Enter the 6-digit OTP shown to the customer.');
      return;
    }
    setBusy('delivery-otp');
    setError('');
    setMessage('');
    try {
      const { data } = await api.post('/partner/active-order/verify-delivery-otp', { otp: deliveryOtp });
      setDeliveryOtp('');
      finishOrder(data.data.completedOrder);
    } catch (requestError) {
      const details = requestError.response?.data?.error?.details;
      const suffix = Number.isInteger(details?.attemptsRemaining)
        ? ` ${details.attemptsRemaining} attempt${details.attemptsRemaining === 1 ? '' : 's'} remaining for this code.`
        : '';
      setError(`${requestError.response?.data?.error?.message ?? 'Could not verify the delivery OTP.'}${suffix}`);
    } finally {
      setBusy('');
    }
  }

  async function cannotComplete() {
    const afterPickup = ['PICKED_UP', 'OUT_FOR_DELIVERY', 'DELIVERY_OTP_REQUIRED'].includes(order.status);
    const confirmed = window.confirm(
      afterPickup
        ? 'Food has already been picked up. Reporting failure will release you and send this order to operations review. Continue?'
        : 'Report that you cannot complete this delivery? RouteBite will release you and try to rematch another partner.',
    );
    if (!confirmed) return;

    setBusy('recovery');
    setError('');
    try {
      const { data } = await api.post('/partner/active-order/cannot-complete', {
        reasonCode: refusalCode,
        reason: refusalNote.trim() || undefined,
      });
      const releasedOrder = data.data.order;
      finishOrder(releasedOrder);
      window.alert(
        data.data.rematching
          ? `You were released. The customer order is now ${releasedOrder.status}. RouteBite has started recovery/rematching.`
          : `You were released. The order is now ${releasedOrder.status} and requires operations review.`,
      );
    } catch (requestError) {
      setError(requestError.response?.data?.error?.message ?? 'Could not start delivery recovery.');
    } finally {
      setBusy('');
    }
  }

  const adjustment = order.priceAdjustment ?? {};
  const quoteSubmitted = Boolean(adjustment.quotedAt || adjustment.reportedAt || adjustment.actualFoodCostPaise != null);
  const paymentProofSubmitted = Boolean(adjustment.paymentProofSubmittedAt);
  const otpState = order.deliveryOtp ?? {};

  return (
    <section className="partner-section-card active-delivery-card">
      <div className="partner-section-heading">
        <div><p className="eyebrow">Active delivery</p><h2>You accepted this request</h2></div>
        <span className="order-status-chip">{order.status}</span>
      </div>

      <div className="active-delivery-summary">
        <div><span className="active-delivery-label">Food place</span><strong>{order.vendorDisplayName}</strong><p>{order.requestedItems}</p></div>
        <div className="active-delivery-route">
          <div><span className="active-delivery-label">Pickup</span><strong>{order.pickup.label}</strong><small>{order.pickup.latitude.toFixed(5)}, {order.pickup.longitude.toFixed(5)}</small></div>
          <span aria-hidden="true">→</span>
          <div><span className="active-delivery-label">Drop</span><strong>{order.drop.label}</strong><small>{order.drop.latitude.toFixed(5)}, {order.drop.longitude.toFixed(5)}</small></div>
        </div>
        {order.pickupInstructions ? <div><span className="active-delivery-label">Pickup instructions</span><p>{order.pickupInstructions}</p></div> : null}
        <div className="active-delivery-footer">
          <span>Expected earning <strong>{formatMoney(order.expectedEarningPaise)}</strong></span>
          <span>Food estimate <strong>{formatMoney(order.estimatedFoodCostPaise)}</strong></span>
          <span>Order #{order.id.slice(-6).toUpperCase()}</span>
        </div>
      </div>

      {message ? <p className="success-message active-delivery-flash">{message}</p> : null}
      {error ? <p className="form-error active-delivery-flash">{error}</p> : null}

      {order.status === 'ASSIGNED' ? (
        <div className="active-delivery-next-step"><strong>Ready to head to the food place?</strong><p>Start pickup only when you are beginning this accepted delivery. This is separate from your planned On My Way routes.</p><button className="primary-button" type="button" disabled={Boolean(busy)} onClick={() => runAction('/partner/active-order/start-pickup', 'Pickup journey started.')}>{busy ? 'Starting…' : 'Start pickup'}</button></div>
      ) : null}

      {order.status === 'PARTNER_TO_PICKUP' && !quoteSubmitted ? (
        <form className="active-delivery-price-form" onSubmit={reportPrice}>
          <div><strong>Step 1 · Check price at the shop</strong><p>Enter the quoted food price before paying. You will be paid back the amount on your payment screenshot.</p></div>
          <label>Quoted food price (₹)<input inputMode="decimal" value={actualPrice} onChange={(event) => setActualPrice(event.target.value)} placeholder={(order.estimatedFoodCostPaise / 100).toFixed(2)} required /></label>
          <button className="primary-button" type="submit" disabled={Boolean(busy)}>{busy === 'price' ? 'Sending quote…' : 'Send price to customer'}</button>
        </form>
      ) : null}

      {order.status === 'PRICE_CONFIRMATION_REQUIRED' ? (
        <div className="active-delivery-waiting">
          <strong>Waiting for customer approval. Do not pay the shop yet.</strong>
          <p>Quoted price is {formatMoney(adjustment.quotePaise ?? adjustment.actualFoodCostPaise)} — {formatMoney(adjustment.differencePaise)} above the estimate.</p>
          <small>Approval expires {new Date(adjustment.approvalExpiresAt).toLocaleString()}.</small>
          <div style={{ marginTop: '0.5rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="secondary-button" type="button" disabled title="Wait for customer approval first">Pay the shop & upload screenshot</button>
            <button className="secondary-button" type="button" disabled title="Wait for customer approval first">Confirm pickup</button>
          </div>
        </div>
      ) : null}

      {order.status === 'PARTNER_TO_PICKUP' && quoteSubmitted && (!paymentProofSubmitted || editingProof) ? (
        <form className="active-delivery-price-form" onSubmit={submitPaymentProofForm}>
          <div>
            <strong>{adjustment.status === 'APPROVED' ? 'Approved — pay the shop, then upload your payment screenshot' : editingProof ? 'Re-upload payment screenshot' : 'Pay the shop, then upload your payment screenshot'}</strong>
            <p>Approved quote: {formatMoney(adjustment.quotePaise ?? adjustment.actualFoodCostPaise)}. You will be paid back the amount on your payment screenshot.</p>
          </div>
          <label>Amount paid to shop (₹)<input inputMode="decimal" value={amountPaidInput} onChange={(event) => setAmountPaidInput(event.target.value)} required /></label>
          <label>Payment proof screenshot<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setPaymentProofFile(event.target.files?.[0] ?? null)} required /></label>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="primary-button" type="submit" disabled={Boolean(busy)}>{busy === 'payment-proof' ? 'Uploading proof…' : 'Upload payment screenshot'}</button>
            {editingProof ? (
              <button className="secondary-button" type="button" disabled={Boolean(busy)} onClick={() => setEditingProof(false)}>Cancel</button>
            ) : (
              <button className="secondary-button" type="button" disabled title="Upload payment proof first">Confirm pickup</button>
            )}
          </div>
        </form>
      ) : null}

      {order.status === 'AWAITING_CUSTOMER_TOPUP' ? (
        <div className="active-delivery-waiting">
          <strong>Waiting for customer to pay {formatMoney(adjustment.differenceToPayPaise ?? adjustment.differencePaise)}</strong>
          <p>Top-up status: <strong>{adjustment.topupStatus || 'PENDING'}</strong>. Do not leave with the food until payment is confirmed.</p>
          {adjustment.topupDueAt ? <small>Payment window ends {new Date(adjustment.topupDueAt).toLocaleTimeString()}.</small> : null}
          <div style={{ marginTop: '0.5rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="secondary-button" type="button" disabled title="Waiting for customer to pay extra amount">Confirm pickup</button>
            <button className="secondary-button" type="button" disabled={Boolean(busy)} onClick={() => setEditingProof(true)}>Re-upload payment screenshot</button>
          </div>
        </div>
      ) : null}

      {order.status === 'PARTNER_TO_PICKUP' && quoteSubmitted && paymentProofSubmitted && !editingProof ? (
        <div className="active-delivery-next-step">
          <strong style={{ color: '#15803d' }}>
            {adjustment.topupStatus === 'PAID'
              ? 'Customer has paid. You can pick up the food and start delivery.'
              : `Payment proof recorded (${formatMoney(adjustment.amountPaidPaise ?? adjustment.actualFoodCostPaise)})`}
          </strong>
          <p>Confirm pickup only after the food is physically with you.</p>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="primary-button" type="button" disabled={Boolean(busy)} onClick={() => runAction('/partner/active-order/confirm-pickup', 'Food pickup confirmed.')}>{busy ? 'Confirming…' : 'Confirm pickup'}</button>
            <button className="secondary-button" type="button" disabled={Boolean(busy)} onClick={() => setEditingProof(true)}>Re-upload payment screenshot</button>
          </div>
        </div>
      ) : null}

      {order.status === 'PICKED_UP' ? (
        <div className="active-delivery-next-step"><strong>Food picked up</strong><p>Start delivery when you are leaving the food place. Foreground GPS sharing begins only after this action.</p><button className="primary-button" type="button" disabled={Boolean(busy)} onClick={() => runAction('/partner/active-order/start-delivery', 'Live delivery started. Keep this page open for tracking.')}>{busy ? 'Starting delivery…' : 'Start delivery'}</button></div>
      ) : null}

      {order.status === 'OUT_FOR_DELIVERY' ? (
        <div className="active-delivery-next-step live-tracking-partner-panel"><strong>Live delivery tracking is active</strong><p>Keep this page open while travelling. When you are physically at the customer drop, request delivery confirmation.</p><button className="primary-button" type="button" disabled={Boolean(busy)} onClick={() => runAction('/partner/active-order/request-delivery-otp', 'Delivery confirmation requested. Ask the customer to generate their OTP.')}>{busy ? 'Requesting…' : 'I reached the customer · Request OTP'}</button></div>
      ) : null}

      {order.status === 'DELIVERY_OTP_REQUIRED' ? (
        <form className="active-delivery-price-form" onSubmit={verifyOtp}>
          <div><strong>Confirm handoff with the customer OTP</strong><p>{otpState.generated ? `A customer OTP is active until ${new Date(otpState.expiresAt).toLocaleTimeString()}. Ask for it only after the customer has the food.` : 'Waiting for the customer to generate a 6-digit delivery OTP on their order page.'}</p></div>
          <label>Customer delivery OTP<input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={deliveryOtp} onChange={(event) => setDeliveryOtp(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="6-digit OTP" disabled={!otpState.generated || Boolean(busy)} required /></label>
          <small>{otpState.attempts ?? 0} of {otpState.maxAttempts ?? 5} incorrect attempts used for the current code.</small>
          <button className="primary-button" type="submit" disabled={!otpState.generated || Boolean(busy) || deliveryOtp.length !== 6}>{busy === 'delivery-otp' ? 'Verifying…' : 'Verify OTP & complete delivery'}</button>
        </form>
      ) : null}

      <div className="active-delivery-waiting">
        <strong>Can’t complete this delivery?</strong>
        <p>Before food pickup, RouteBite releases you and asks the customer whether to find another rider. After pickup, the order is sent to operations review.</p>
        <label>
          Reason
          <select value={refusalCode} onChange={(event) => setRefusalCode(event.target.value)} disabled={Boolean(busy)}>
            <option value="VENDOR_CLOSED">Vendor is closed</option>
            <option value="TOO_FAR">Pickup is too far</option>
            <option value="VEHICLE_ISSUE">Vehicle issue</option>
            <option value="PRICE_TOO_HIGH">Price is too high</option>
            <option value="PERSONAL">Personal emergency</option>
            <option value="OTHER">Other</option>
          </select>
        </label>
        <label>
          Optional note (internal only)
          <input
            value={refusalNote}
            onChange={(event) => setRefusalNote(event.target.value)}
            placeholder="Optional details for operations"
            maxLength={300}
            disabled={Boolean(busy)}
          />
        </label>
        <button className="secondary-button" type="button" disabled={Boolean(busy)} onClick={cannotComplete}>
          {busy === 'recovery' ? 'Starting recovery…' : 'I can’t complete this delivery'}
        </button>
      </div>
    </section>
  );
}
