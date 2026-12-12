import { jest } from '@jest/globals';
import axios from 'axios';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';

const { env } = await import('../../src/config/env.js');
const {
  clearGoogleAccessTokenCache,
  sendEmailVerificationOtp,
  sendRegistrationWelcomeEmail,
} = await import('../../src/services/email.service.js');

describe('email.service (Google Cloud Gmail API)', () => {
  const originalNodeEnv = env.nodeEnv;
  const originalGmail = { ...env.gmail };

  afterEach(() => {
    clearGoogleAccessTokenCache();
    env.nodeEnv = originalNodeEnv;
    Object.assign(env.gmail, originalGmail);
    jest.restoreAllMocks();
  });

  test('falls back to console delivery in non-production when Gmail credentials are missing', async () => {
    env.nodeEnv = 'development';
    env.gmail.clientId = '';
    env.gmail.clientSecret = '';
    env.gmail.refreshToken = '';
    env.gmail.senderEmail = '';

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    const result = await sendEmailVerificationOtp({
      email: 'alice@example.com',
      otp: '123456',
    });

    expect(result).toEqual({ delivery: 'console' });
    expect(warnSpy).toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('123456'));
  });

  test('throws EMAIL_PROVIDER_NOT_CONFIGURED in production when Gmail credentials are missing', async () => {
    env.nodeEnv = 'production';
    env.gmail.clientId = '';
    env.gmail.clientSecret = '';
    env.gmail.refreshToken = '';
    env.gmail.senderEmail = '';

    await expect(
      sendEmailVerificationOtp({ email: 'alice@example.com', otp: '123456' }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'EMAIL_PROVIDER_NOT_CONFIGURED',
    });
  });

  test('exchanges refresh token and sends MIME message via Gmail API', async () => {
    env.nodeEnv = 'production';
    env.gmail.clientId = 'client-id';
    env.gmail.clientSecret = 'client-secret';
    env.gmail.refreshToken = 'refresh-token';
    env.gmail.senderEmail = 'routebite@gmail.com';
    env.gmail.fromName = 'RouteBite';

    const postSpy = jest
      .spyOn(axios, 'post')
      .mockResolvedValueOnce({ data: { access_token: 'access-token-123' } })
      .mockResolvedValueOnce({ data: { id: 'msg-1' } });

    const result = await sendEmailVerificationOtp({
      email: 'alice@example.com',
      otp: '654321',
    });

    expect(result).toEqual({ delivery: 'email' });
    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(postSpy.mock.calls[0][0]).toBe('https://oauth2.googleapis.com/token');
    expect(postSpy.mock.calls[1][0]).toBe(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    );

    const rawPayload = postSpy.mock.calls[1][1].raw;
    const decodedMime = Buffer.from(rawPayload, 'base64url').toString('utf8');
    expect(decodedMime).toContain('From: "RouteBite" <routebite@gmail.com>');
    expect(decodedMime).toContain('To: alice@example.com');
    expect(decodedMime).toContain('Subject: Your RouteBite verification code');
    expect(decodedMime).toContain('654321');
  });

  test('throws EMAIL_PROVIDER_FAILED in production when Gmail API fails', async () => {
    env.nodeEnv = 'production';
    env.gmail.clientId = 'client-id';
    env.gmail.clientSecret = 'client-secret';
    env.gmail.refreshToken = 'refresh-token';
    env.gmail.senderEmail = 'routebite@gmail.com';

    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(axios, 'post').mockRejectedValueOnce({
      response: {
        status: 400,
        data: { error_description: 'Token has been expired or revoked.' },
      },
    });

    await expect(
      sendEmailVerificationOtp({ email: 'alice@example.com', otp: '654321' }),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: 'EMAIL_PROVIDER_FAILED',
    });
  });

  test('falls back to console delivery in development when Gmail API fails', async () => {
    env.nodeEnv = 'development';
    env.gmail.clientId = 'client-id';
    env.gmail.clientSecret = 'client-secret';
    env.gmail.refreshToken = 'refresh-token';
    env.gmail.senderEmail = 'routebite@gmail.com';

    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(axios, 'post').mockRejectedValueOnce(new Error('Network error'));

    const result = await sendEmailVerificationOtp({
      email: 'alice@example.com',
      otp: '998877',
    });

    expect(result).toEqual({ delivery: 'console' });
  });

  test('sends distinct welcome email on new registration via Gmail API', async () => {
    env.nodeEnv = 'production';
    env.gmail.clientId = 'client-id';
    env.gmail.clientSecret = 'client-secret';
    env.gmail.refreshToken = 'refresh-token';
    env.gmail.senderEmail = 'routebite@gmail.com';
    env.gmail.fromName = 'RouteBite';

    const postSpy = jest
      .spyOn(axios, 'post')
      .mockResolvedValueOnce({ data: { access_token: 'access-token-123' } })
      .mockResolvedValueOnce({ data: { id: 'msg-welcome-1' } });

    const result = await sendRegistrationWelcomeEmail({
      email: 'newuser@example.com',
      name: 'Alice',
    });

    expect(result).toEqual({ delivery: 'email' });
    const rawPayload = postSpy.mock.calls[1][1].raw;
    const decodedMime = Buffer.from(rawPayload, 'base64url').toString('utf8');
    expect(decodedMime).toContain('To: newuser@example.com');
    expect(decodedMime).toContain('Subject: Welcome to RouteBite!');
    expect(decodedMime).toContain('Welcome to RouteBite, Alice!');
  });

  test('reuses cached Google OAuth access token across consecutive sends', async () => {
    env.nodeEnv = 'production';
    env.gmail.clientId = 'client-id';
    env.gmail.clientSecret = 'client-secret';
    env.gmail.refreshToken = 'refresh-token';
    env.gmail.senderEmail = 'routebite@gmail.com';

    const postSpy = jest
      .spyOn(axios, 'post')
      .mockResolvedValueOnce({ data: { access_token: 'cached-token-1', expires_in: 3600 } })
      .mockResolvedValueOnce({ data: { id: 'msg-1' } })
      .mockResolvedValueOnce({ data: { id: 'msg-2' } });

    await sendEmailVerificationOtp({ email: 'a@example.com', otp: '111111' });
    await sendEmailVerificationOtp({ email: 'b@example.com', otp: '222222' });

    expect(postSpy).toHaveBeenCalledTimes(3);
    expect(postSpy.mock.calls[0][0]).toBe('https://oauth2.googleapis.com/token');
    expect(postSpy.mock.calls[1][0]).toBe(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    );
    expect(postSpy.mock.calls[2][0]).toBe(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    );
  });
});
