import crypto from 'crypto';
import axios from 'axios';
import { env } from '../config/env.js';
import { PAYMENT_CURRENCY } from '../constants/payment.constants.js';
import { AppError } from '../utils/app-error.js';

const RAZORPAY_API_BASE_URL = 'https://api.razorpay.com/v1';

function requireRazorpayKeys() {
  if (!env.razorpay.keyId || !env.razorpay.keySecret) {
    throw new AppError('Razorpay Test Mode is not configured on the server.', {
      statusCode: 503,
      code: 'RAZORPAY_NOT_CONFIGURED',
    });
  }
}

export async function createRazorpayOrder({ amountPaise, receipt, orderId }) {
  requireRazorpayKeys();

  try {
    const { data } = await axios.post(
      `${RAZORPAY_API_BASE_URL}/orders`,
      {
        amount: amountPaise,
        currency: PAYMENT_CURRENCY,
        receipt,
        notes: {
          routebiteOrderId: orderId,
          mode: 'TEST',
        },
      },
      {
        auth: {
          username: env.razorpay.keyId,
          password: env.razorpay.keySecret,
        },
        timeout: 10000,
      },
    );

    return {
      id: data.id,
      amountPaise: data.amount,
      currency: data.currency,
      status: data.status,
      receipt: data.receipt,
    };
  } catch (error) {
    const providerMessage =
      error.response?.data?.error?.description ??
      error.response?.data?.error?.reason ??
      'Razorpay could not create a test order.';

    throw new AppError(providerMessage, {
      statusCode: 502,
      code: 'RAZORPAY_ORDER_CREATE_FAILED',
    });
  }
}

export function verifyRazorpayPaymentSignature({
  providerOrderId,
  providerPaymentId,
  providerSignature,
}) {
  requireRazorpayKeys();

  const expected = crypto
    .createHmac('sha256', env.razorpay.keySecret)
    .update(`${providerOrderId}|${providerPaymentId}`)
    .digest('hex');

  if (!/^[a-f0-9]{64}$/i.test(providerSignature)) return false;

  const expectedBuffer = Buffer.from(expected, 'hex');
  const receivedBuffer = Buffer.from(providerSignature, 'hex');

  return (
    expectedBuffer.length === receivedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, receivedBuffer)
  );
}

export function getRazorpayCheckoutKeyId() {
  requireRazorpayKeys();
  return env.razorpay.keyId;
}

export async function createRazorpayRefund({
  providerPaymentId,
  amountPaise,
  orderId,
  reason = 'Order refunded',
}) {
  requireRazorpayKeys();

  const idempotencyKey = `refund_${providerPaymentId}`;

  try {
    const { data } = await axios.post(
      `${RAZORPAY_API_BASE_URL}/payments/${encodeURIComponent(providerPaymentId)}/refund`,
      {
        amount: amountPaise,
        speed: 'normal',
        notes: {
          routebiteOrderId: String(orderId),
          reason: String(reason).slice(0, 200),
          idempotencyKey,
        },
      },
      {
        auth: {
          username: env.razorpay.keyId,
          password: env.razorpay.keySecret,
        },
        headers: {
          'X-Razorpay-Idempotency': idempotencyKey,
        },
        timeout: 10000,
      },
    );

    return {
      id: data.id,
      amountPaise: Number(data.amount ?? amountPaise),
      currency: data.currency ?? PAYMENT_CURRENCY,
      status: data.status ?? 'processed',
      idempotencyKey,
    };
  } catch (error) {
    const providerMessage =
      error.response?.data?.error?.description ??
      error.response?.data?.error?.reason ??
      error.message ??
      'Razorpay refund failed.';

    throw new AppError(providerMessage, {
      statusCode: 502,
      code: 'RAZORPAY_REFUND_FAILED',
    });
  }
}

export async function fetchRazorpayRefund(providerRefundId) {
  requireRazorpayKeys();

  const { data } = await axios.get(
    `${RAZORPAY_API_BASE_URL}/refunds/${encodeURIComponent(providerRefundId)}`,
    {
      auth: {
        username: env.razorpay.keyId,
        password: env.razorpay.keySecret,
      },
      timeout: 10000,
    },
  );

  return {
    id: data.id,
    amountPaise: Number(data.amount ?? 0),
    status: data.status,
    failureReason: data.error_description ?? data.failure_reason ?? null,
  };
}

export function verifyRazorpayWebhookSignature({ rawBody, signature }) {
  if (!env.razorpay.webhookSecret) {
    throw new AppError('Razorpay webhook verification is not configured.', {
      statusCode: 503,
      code: 'RAZORPAY_WEBHOOK_NOT_CONFIGURED',
    });
  }

  const expected = crypto
    .createHmac('sha256', env.razorpay.webhookSecret)
    .update(rawBody)
    .digest('hex');

  if (!/^[a-f0-9]{64}$/i.test(signature ?? '')) return false;

  const expectedBuffer = Buffer.from(expected, 'hex');
  const receivedBuffer = Buffer.from(signature, 'hex');

  return (
    expectedBuffer.length === receivedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, receivedBuffer)
  );
}
