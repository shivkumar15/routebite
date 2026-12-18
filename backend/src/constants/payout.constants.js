export const PAYOUT_STATUS = Object.freeze({
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  PAID: 'PAID',
  FAILED: 'FAILED',
  ON_HOLD: 'ON_HOLD',
});

export const PAYOUT_SCHEDULE = Object.freeze({
  DELAY_MS: Number(process.env.PAYOUT_DELAY_MS ?? 0),
  SCAN_INTERVAL_MS: 60 * 1000,
  MAX_RETRIES: 3,
});
