import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  rateLimitAllowed: true,
  createUserError: null as { code?: string; message: string } | null,
  createUserThrow: null as Error | null,
  otpError: null as { code?: string; message: string } | null,
  otpThrow: null as Error | null,
  verifyOtpResult: {
    data: { user: { email: 'first@example.com' } as { email?: string } | null },
    error: null as { message: string } | null,
  },
  isMagicLink: true,
};

const createUser = vi.fn(async () => {
  if (state.createUserThrow) throw state.createUserThrow;
  return { data: {}, error: state.createUserError };
});

const signInWithOtp = vi.fn(async () => {
  if (state.otpThrow) throw state.otpThrow;
  return { data: {}, error: state.otpError };
});

const verifyOtp = vi.fn(async () => state.verifyOtpResult);
const signOutLocal = vi.fn(async () => ({ error: null }));
const redirect = vi.fn();
const checkRateLimit = vi.fn(async () => state.rateLimitAllowed);

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.10' }),
}));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/features/entries/queries', () => ({ expireEntries: vi.fn() }));
vi.mock('@/features/moderation/decisions', () => ({ decideAsAdmin: vi.fn() }));
vi.mock('@/features/moderation/queries', () => ({ getEntryForReview: vi.fn() }));
vi.mock('@/features/submissions/speakers', () => ({ resolveSpeakerIds: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  isMagicLinkSession: vi.fn(async () => state.isMagicLink),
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
    auth: { signInWithOtp, verifyOtp, signOut: signOutLocal },
  }),
}));

const { confirmSignIn, requestMagicLink } = await import('@/features/admin/actions');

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
  state.verifyOtpResult = {
    data: { user: { email: 'first@example.com' } },
    error: null,
  };
  state.isMagicLink = true;
  createUser.mockClear();
  signInWithOtp.mockClear();
  verifyOtp.mockClear();
  signOutLocal.mockClear();
  redirect.mockClear();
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

function confirmForm(tokenHash: string, type = 'magiclink'): FormData {
  const data = new FormData();
  data.set('token_hash', tokenHash);
  data.set('type', type);
  return data;
}

describe('confirmSignIn', () => {
  it('enforces the per-IP rate limit before verifying the token', async () => {
    state.rateLimitAllowed = false;

    await confirmSignIn(confirmForm('pkce_valid_token_hash_123'));

    expect(checkRateLimit).toHaveBeenCalledWith(
      { name: 'auth-confirm', limit: 20, windowSeconds: 600 },
      '203.0.113.10',
    );
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith('/admin/login?error=link');
  });

  it('rejects missing, overlong, or non-printable token hashes without calling verifyOtp', async () => {
    const invalidInputs = [
      confirmForm(''),
      confirmForm('a'.repeat(257)),
      confirmForm('token with spaces'),
      confirmForm('token\nwith\nnewlines'),
      confirmForm('token-with-unicode-é'),
      confirmForm('valid_token', 'recovery'),
    ];

    for (const data of invalidInputs) {
      redirect.mockClear();
      await confirmSignIn(data);
      expect(redirect).toHaveBeenCalledWith('/admin/login?error=link');
    }
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it('verifies a well-formed token and signs in an allowed moderator', async () => {
    await confirmSignIn(confirmForm('pkce_valid_token_hash_123', 'email'));

    expect(verifyOtp).toHaveBeenCalledWith({
      token_hash: 'pkce_valid_token_hash_123',
      type: 'email',
    });
    expect(redirect).toHaveBeenCalledWith('/admin');
  });

  it('signs out and redirects non-moderators to forbidden', async () => {
    state.verifyOtpResult = {
      data: { user: { email: 'outsider@example.com' } },
      error: null,
    };

    await confirmSignIn(confirmForm('pkce_valid_token_hash_123'));

    expect(signOutLocal).toHaveBeenCalledWith({ scope: 'local' });
    expect(redirect).toHaveBeenCalledWith('/admin/login?error=forbidden');
  });
});
