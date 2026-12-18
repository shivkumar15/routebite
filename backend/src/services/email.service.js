import crypto from 'node:crypto';
import axios from 'axios';
import { env } from '../config/env.js';
import { AppError } from '../utils/app-error.js';

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_MESSAGE_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const REQUEST_TIMEOUT_MS = 10_000;
const TOKEN_EXPIRY_BUFFER_MS = 60_000;

let cachedAccessToken = null;

export function clearGoogleAccessTokenCache() {
  cachedAccessToken = null;
}

function maskEmail(email) {
  const [local, domain] = email.split('@');
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${'*'.repeat(Math.max(2, local.length - visible.length))}@${domain}`;
}

function sanitizeHeaderValue(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function verificationEmailHtml(otp) {
  return `
    <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px;color:#241f1d">
      <p style="margin:0 0 8px;font-size:13px;font-weight:700;letter-spacing:.08em;color:#e95a3d">ROUTEBITE</p>
      <h1 style="margin:0 0 16px;font-size:28px;color:#4b2030">Verify your email</h1>
      <p style="line-height:1.6;color:#746b65">Use this 6-digit code to verify your RouteBite account. It expires in 5 minutes.</p>
      <div style="margin:24px 0;padding:18px 22px;border-radius:12px;background:#fff7ef;font-size:32px;font-weight:800;letter-spacing:.22em;color:#4b2030;text-align:center">${otp}</div>
      <p style="font-size:13px;line-height:1.6;color:#746b65">If you did not request this code, you can ignore this email.</p>
    </div>
  `;
}

function welcomeEmailHtml(name) {
  const safeName = escapeHtml(name || 'there');
  return `
    <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px;color:#241f1d">
      <p style="margin:0 0 8px;font-size:13px;font-weight:700;letter-spacing:.08em;color:#e95a3d">ROUTEBITE</p>
      <h1 style="margin:0 0 16px;font-size:28px;color:#4b2030">Welcome to RouteBite, ${safeName}!</h1>
      <p style="line-height:1.6;color:#746b65">Your RouteBite account has been created successfully.</p>
      <p style="line-height:1.6;color:#746b65">To complete account verification, request a 6-digit verification code from your RouteBite Account page whenever you are ready.</p>
      <p style="font-size:13px;line-height:1.6;color:#746b65">If you did not create this account, please ignore this email.</p>
    </div>
  `;
}

function logDevelopmentOtp(email, otp, reason = null) {
  if (reason) {
    console.warn(`Gmail API unavailable in development: ${reason}`);
  }

  console.log(`RouteBite development email OTP for ${maskEmail(email)}: ${otp}`);
}

function hasGmailCredentials() {
  const { clientId, clientSecret, refreshToken, senderEmail } = env.gmail;
  return Boolean(clientId && clientSecret && refreshToken && senderEmail);
}

function buildRawMimeMessage({ fromName, senderEmail, to, subject, text, html }) {
  const boundary = `routebite_${crypto.randomBytes(12).toString('hex')}`;
  const safeFromName = sanitizeHeaderValue(fromName).replace(/"/g, '');
  const safeSender = sanitizeHeaderValue(senderEmail);
  const safeTo = sanitizeHeaderValue(to);
  const safeSubject = sanitizeHeaderValue(subject);

  const lines = [
    `From: "${safeFromName}" <${safeSender}>`,
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    text,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    '',
    html,
    '',
    `--${boundary}--`,
  ];

  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

async function getGoogleAccessToken() {
  const cacheKey = `${env.gmail.clientId}:${env.gmail.refreshToken}`;
  if (
    cachedAccessToken &&
    cachedAccessToken.cacheKey === cacheKey &&
    Date.now() < cachedAccessToken.expiresAt
  ) {
    return cachedAccessToken.token;
  }

  const params = new URLSearchParams({
    client_id: env.gmail.clientId,
    client_secret: env.gmail.clientSecret,
    refresh_token: env.gmail.refreshToken,
    grant_type: 'refresh_token',
  });

  const response = await axios.post(GOOGLE_OAUTH_TOKEN_URL, params.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: REQUEST_TIMEOUT_MS,
  });

  const accessToken = response.data?.access_token;
  if (!accessToken) {
    throw new Error('Google OAuth token response did not include an access_token');
  }

  const expiresInSeconds = Number(response.data?.expires_in ?? 3600);
  cachedAccessToken = {
    token: accessToken,
    cacheKey,
    expiresAt: Date.now() + Math.max(0, expiresInSeconds * 1000 - TOKEN_EXPIRY_BUFFER_MS),
  };

  return accessToken;
}

function extractProviderErrorMessage(error) {
  const data = error?.response?.data;
  if (typeof data?.error === 'string' && data?.error_description) {
    return `${data.error}: ${data.error_description}`;
  }
  return (
    data?.error_description ||
    data?.error?.message ||
    data?.error ||
    error?.message ||
    'Unknown Gmail API error'
  );
}

async function sendGmailMessage({ to, subject, text, html, onDevFallback, failureMessage }) {
  if (!hasGmailCredentials()) {
    if (env.nodeEnv === 'production') {
      throw new AppError('Email delivery is not configured.', {
        statusCode: 503,
        code: 'EMAIL_PROVIDER_NOT_CONFIGURED',
      });
    }

    onDevFallback?.('Google Gmail OAuth2 credentials are not configured');
    return { delivery: 'console' };
  }

  try {
    const accessToken = await getGoogleAccessToken();
    const raw = buildRawMimeMessage({
      fromName: env.gmail.fromName,
      senderEmail: env.gmail.senderEmail,
      to,
      subject,
      text,
      html,
    });

    await axios.post(
      GMAIL_SEND_MESSAGE_URL,
      { raw },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        timeout: REQUEST_TIMEOUT_MS,
      },
    );

    return { delivery: 'email' };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    const providerMessage = extractProviderErrorMessage(error);

    console.error('Gmail API email delivery failed', {
      status: error?.response?.status,
      message: providerMessage,
    });

    if (env.nodeEnv !== 'production') {
      onDevFallback?.(providerMessage);
      return { delivery: 'console' };
    }

    throw new AppError(failureMessage, {
      statusCode: 502,
      code: 'EMAIL_PROVIDER_FAILED',
    });
  }
}

export async function sendEmailVerificationOtp({ email, otp }) {
  return sendGmailMessage({
    to: email,
    subject: 'Your RouteBite verification code',
    text: `Your RouteBite verification code is ${otp}. It expires in 5 minutes.`,
    html: verificationEmailHtml(otp),
    onDevFallback: (reason) => logDevelopmentOtp(email, otp, reason),
    failureMessage: 'We could not send the verification email. Please try again.',
  });
}

export async function sendRegistrationWelcomeEmail({ email, name }) {
  return sendGmailMessage({
    to: email,
    subject: 'Welcome to RouteBite!',
    text: `Welcome to RouteBite, ${name || 'there'}! Your account has been created successfully. You can request a 6-digit verification code from your RouteBite Account page whenever you are ready.`,
    html: welcomeEmailHtml(name),
    onDevFallback: (reason) => {
      if (reason) {
        console.warn(`Gmail API unavailable in development: ${reason}`);
      }
      console.log(`RouteBite development welcome email for ${maskEmail(email)}`);
    },
    failureMessage: 'We could not send the welcome email.',
  });
}

export async function sendOrderRefundEmail({ email, orderId, amountPaise }) {
  const rupees = (Number(amountPaise ?? 0) / 100).toFixed(2);
  const shortOrderId = `#${String(orderId).slice(-6).toUpperCase()}`;
  const text = `Your payment of Rs ${rupees} for order ${shortOrderId} has been refunded; it can take 5 to 7 working days to show in your account.`;

  return sendGmailMessage({
    to: email,
    subject: `RouteBite refund processed for order ${shortOrderId}`,
    text,
    html: `
      <div style="font-family: Arial, sans-serif; color: #24191c; max-width: 480px; margin: 0 auto;">
        <h2 style="color: #5b2434; margin-bottom: 8px;">Refund processed</h2>
        <p style="line-height: 1.55;">${text}</p>
      </div>
    `,
    onDevFallback: (reason) => {
      if (reason) {
        console.warn(`Gmail API unavailable in development: ${reason}`);
      }
      console.log(`RouteBite development refund email for ${maskEmail(email)} (${shortOrderId})`);
    },
    failureMessage: 'We could not send the refund notification email.',
  });
}

export async function sendNotificationEmail({ email, subject, text }) {
  return sendGmailMessage({
    to: email,
    subject,
    text,
    html: `
      <div style="font-family: Arial, sans-serif; color: #24191c; max-width: 480px; margin: 0 auto;">
        <h2 style="color: #5b2434; margin-bottom: 8px;">${subject}</h2>
        <p style="line-height: 1.55;">${text}</p>
      </div>
    `,
    onDevFallback: (reason) => {
      if (reason) {
        console.warn(`Gmail API unavailable in development: ${reason}`);
      }
      console.log(`RouteBite development notification email for ${maskEmail(email)}: ${subject}`);
    },
    failureMessage: 'We could not send the notification email.',
  });
}
