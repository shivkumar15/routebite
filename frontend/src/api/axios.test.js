import { beforeEach, describe, expect, it, vi } from 'vitest';

const disconnectSpy = vi.fn();

vi.mock('../socket/socket.js', () => ({
  socket: {
    disconnect: disconnectSpy,
  },
}));

const { default: api, setRedirectHandler, setUnauthorizedHandler } = await import('./axios.js');

describe('axios 401 session interceptor', () => {
  beforeEach(() => {
    disconnectSpy.mockClear();
    setUnauthorizedHandler(null);
    setRedirectHandler(null);
  });

  it('clears auth, disconnects socket, and redirects to /login on INVALID_SESSION', async () => {
    const unauthorizedSpy = vi.fn();
    const redirectSpy = vi.fn();
    setUnauthorizedHandler(unauthorizedSpy);
    setRedirectHandler(redirectSpy);

    const rejectedHandler = api.interceptors.response.handlers[0].rejected;
    await expect(
      rejectedHandler({
        config: { url: '/orders' },
        response: { status: 401, data: { error: { code: 'INVALID_SESSION' } } },
      }),
    ).rejects.toBeDefined();

    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(unauthorizedSpy).toHaveBeenCalledTimes(1);
    expect(redirectSpy).toHaveBeenCalledWith('/login');
  });

  it('does not redirect when /auth/me returns 401 on initial session check', async () => {
    const unauthorizedSpy = vi.fn();
    const redirectSpy = vi.fn();
    setUnauthorizedHandler(unauthorizedSpy);
    setRedirectHandler(redirectSpy);

    const rejectedHandler = api.interceptors.response.handlers[0].rejected;
    await expect(
      rejectedHandler({
        config: { url: '/auth/me' },
        response: { status: 401, data: { error: { code: 'AUTH_REQUIRED' } } },
      }),
    ).rejects.toBeDefined();

    expect(disconnectSpy).not.toHaveBeenCalled();
    expect(unauthorizedSpy).not.toHaveBeenCalled();
    expect(redirectSpy).not.toHaveBeenCalled();
  });
});
