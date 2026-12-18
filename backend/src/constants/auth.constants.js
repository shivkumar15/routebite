export const USER_ROLES = Object.freeze({
  USER: 'USER',
  ADMIN: 'ADMIN',
});

export const AUTH_COOKIE_NAME = 'routebite_auth';
export const AUTH_TOKEN_TTL = '7d';
export const AUTH_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export const SESSION_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const PARTNER_SESSION_IDLE_TIMEOUT_MS = 12 * 60 * 60 * 1000;
export const ADMIN_SESSION_IDLE_TIMEOUT_MS = 4 * 60 * 60 * 1000;
export const SESSION_TOUCH_INTERVAL_MS = 60 * 1000;

export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_DURATION_MS = 15 * 60 * 1000;
