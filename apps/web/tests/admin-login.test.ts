import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  rateLimitAllowed: true,
  createUserError: null as { code?: string; message: string } | null,
  createUserThrow: null as Error | null,
  otpError: null as { code?: string; message: string } | null,
  otpThrow: null as Error | null,
};

const createUser = vi.fn(async () => {
  if (state.createUserThrow) throw state.createUserThrow;
  return { data: {}, error: state.createUserError };
});

const signInWithOtp = vi.fn(async () => {
  if (state.otpThrow) throw state.otpThrow;
  return { data: {}, error: state.otpError };
});

const checkRateLimit = vi.fn(async () => state.rateLimitAllowed);

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.10' }),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/features/entries/queries', () => ({ expireEntries: vi.fn() }));
vi.mock('@/features/moderation/decisions', () => ({ decideAsAdmin: vi.fn() }));
vi.mock('@/features/moderation/queries', () => ({ getEntryForReview: vi.fn() }));
vi.mock('@/features/submissions/speakers', () => ({ resolveSpeakerIds: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  isMagicLinkSession: vi.fn(),
  requireAdmin: vi.fn(),
}));
vi.mock('@/lib/rate-limit', () => ({
  RATE_LIMITS: { login: { name: 'login', limit: 10, windowSeconds: 3600 } },
  getClientIp: () => '203.0.113.10',
  checkRateLimit,
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    auth: { admin: { createUser } },
  }),
}));
vi.mock('@/lib/supabase/session', () => ({
  createSessionClient: async () => ({
    auth: { signInWithOtp },
  }),
}));

const { requestMagicLink } = await import('@/features/admin/actions');

const GENERIC_CONFIRMATION = {
  message: 'If that address can sign in, a link is on its way. Check your email.',
};

function loginForm(email: string): FormData {
  const data = new FormData();
  data.set('email', email);
  return data;
}

async function submitLogin(email: string) {
  const pending = requestMagicLink(null, loginForm(email));
  await vi.advanceTimersByTimeAsync(350);
  return pending;
}

beforeEach(() => {
  vi.useFakeTimers();
  state.rateLimitAllowed = true;
  state.createUserError = null;
  state.createUserThrow = null;
  state.otpError = null;
  state.otpThrow = null;
  createUser.mockClear();
  signInWithOtp.mockClear();
  checkRateLimit.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('requestMagicLink', () => {
  it('enforces the per-IP rate limit identically for moderators and non-moderators', async () => {
    state.rateLimitAllowed = false;

    const modResult = await requestMagicLink(null, loginForm('first@example.com'));
    const outsiderResult = await requestMagicLink(null, loginForm('outsider@example.com'));

    expect(modResult).toEqual({ message: 'Too many attempts. Please try again later.' });
    expect(outsiderResult).toEqual(modResult);
    expect(createUser).not.toHaveBeenCalled();
    expect(signInWithOtp).not.toHaveBeenCalled();
  });

  it('returns the exact same generic confirmation for moderator success, errors, rate limits, and non-moderators', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // 1. Non-moderator submission
    const nonModerator = await submitLogin('outsider@example.com');
    expect(createUser).not.toHaveBeenCalled();
    expect(signInWithOtp).not.toHaveBeenCalled();

    // 2. Moderator success (new account)
    const moderatorSuccess = await submitLogin('First@Example.com');
    expect(createUser).toHaveBeenCalledWith({ email: 'first@example.com', email_confirm: true });
    expect(signInWithOtp).toHaveBeenCalledWith({
      email: 'first@example.com',
      options: { emailRedirectTo: 'http://localhost:3000/auth/callback', shouldCreateUser: false },
    });

    // 3. Moderator success (existing account)
    state.createUserError = { code: 'email_exists', message: 'Already registered' };
    const moderatorExisting = await submitLogin('first@example.com');

    // 4. Moderator hitting Supabase email rate limit
    state.otpError = {
      code: 'over_email_send_rate_limit',
      message: 'For security purposes, you can only request this after 42 seconds.',
    };
    const moderatorRateLimited = await submitLogin('first@example.com');
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // 5. Moderator hitting a generic OTP error
    state.otpError = { code: 'unexpected_failure', message: 'SMTP unavailable' };
    const moderatorOtpError = await submitLogin('first@example.com');

    // 6. Moderator hitting a createUser error
    state.createUserError = { code: 'unexpected_failure', message: 'DB error' };
    state.otpError = null;
    const moderatorCreateError = await submitLogin('first@example.com');

    // 7. Moderator hitting a thrown network exception
    state.createUserError = null;
    state.createUserThrow = new Error('network down');
    const moderatorThrownError = await submitLogin('first@example.com');

    expect(errorSpy).toHaveBeenCalledTimes(3);

    for (const response of [
      nonModerator,
      moderatorSuccess,
      moderatorExisting,
      moderatorRateLimited,
      moderatorOtpError,
      moderatorCreateError,
      moderatorThrownError,
    ]) {
      expect(response).toEqual(GENERIC_CONFIRMATION);
    }
  });

  it('enforces the minimum response duration floor on fast non-moderator requests', async () => {
    let settled = false;
    const pending = requestMagicLink(null, loginForm('outsider@example.com')).then((result) => {
      settled = true;
      return result;
    });

    await vi.advanceTimersByTimeAsync(299);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await pending).toEqual(GENERIC_CONFIRMATION);
  });
});
