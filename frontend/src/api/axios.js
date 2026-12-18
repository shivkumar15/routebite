import axios from 'axios';
import { socket } from '../socket/socket.js';

const UNAUTHORIZED_CODES = new Set(['INVALID_SESSION', 'AUTH_REQUIRED']);
const SKIP_REDIRECT_PATHS = ['/auth/me', '/auth/login', '/auth/register', '/auth/logout'];

let unauthorizedHandler = null;
let redirectHandler = null;

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler;
}

export function setRedirectHandler(handler) {
  redirectHandler = handler;
}

const api = axios.create({
  baseURL: '/api/v1',
  withCredentials: true,
  timeout: 25000,
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const code = error?.response?.data?.error?.code;
    const requestUrl = String(error?.config?.url ?? '');
    const shouldSkip = SKIP_REDIRECT_PATHS.some((path) => requestUrl.includes(path));

    if (status === 401 && UNAUTHORIZED_CODES.has(code) && !shouldSkip) {
      socket.disconnect();
      unauthorizedHandler?.();
      if (typeof redirectHandler === 'function') {
        redirectHandler('/login');
      } else if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
        window.location.assign('/login');
      }
    }

    return Promise.reject(error);
  },
);

export default api;
