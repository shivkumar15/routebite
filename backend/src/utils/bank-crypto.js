import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { AppError } from './app-error.js';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;

function resolveEncryptionKey() {
  if (env.payoutEncryptionKey) {
    const keyBuf = Buffer.from(env.payoutEncryptionKey, 'base64');
    if (keyBuf.length !== 32) {
      throw new AppError('PAYOUT_ENCRYPTION_KEY must decode to 32 bytes.', {
        statusCode: 500,
        code: 'INVALID_PAYOUT_ENCRYPTION_KEY',
      });
    }
    return keyBuf;
  }

  if (env.nodeEnv === 'production') {
    throw new AppError('PAYOUT_ENCRYPTION_KEY is required in production.', {
      statusCode: 500,
      code: 'MISSING_PAYOUT_ENCRYPTION_KEY',
    });
  }

  // Development/test fallback derived deterministically from JWT_SECRET
  return crypto.createHash('sha256').update(`routebite-payout:${env.jwtSecret}`).digest();
}

export function encryptAccountNumber(plainAccountNumber) {
  const digits = String(plainAccountNumber ?? '').trim();
  if (!/^\d{9,18}$/.test(digits)) {
    throw new AppError('Account number must be 9 to 18 digits.', {
      statusCode: 422,
      code: 'INVALID_ACCOUNT_NUMBER',
    });
  }

  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(digits, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptAccountNumber(encryptedPayload) {
  if (!encryptedPayload || typeof encryptedPayload !== 'string') {
    return null;
  }

  const parts = encryptedPayload.split(':');
  if (parts.length !== 3) {
    throw new AppError('Stored bank account payload is malformed.', {
      statusCode: 500,
      code: 'MALFORMED_ENCRYPTED_BANK_ACCOUNT',
    });
  }

  const [ivB64, tagB64, cipherB64] = parts;
  const key = resolveEncryptionKey();
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(cipherB64, 'base64')),
    decipher.final(),
  ]);

  return decrypted.toString('utf8');
}

export function maskAccountNumber(last4) {
  if (!last4) return null;
  return `XXXXXX${String(last4).slice(-4)}`;
}
