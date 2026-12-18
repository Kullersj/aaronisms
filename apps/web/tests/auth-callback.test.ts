import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = {
  rateLimitAllowed: true,
  exchangeResult: {
    data: { user: { email: 'first@example.com' } },
    error: null as { message: string } | null,
  },
  isMagicLink: true,
};

const checkRateLimit = vi.fn(async () => state.rateLimitAllowed);
const exchangeCodeForSession = vi.fn(async () => state.exchangeResult);
const signOut = vi.fn(async () => ({ error: null }));
const createSessionClient = vi.fn(async () => ({
  auth: { exchangeCodeForSession, signOut },
}));
const isMagicLinkSession = vi.fn(async () => state.isMagicLink);

const AUTH_CONFIRM_POLICY = { name: 'auth-confirm', limit: 20, windowSeconds: 10 * 60 };

vi.mock('@/lib/rate-limit', () => ({
  RATE_LIMITS: { authConfirm: AUTH_CONFIRM_POLICY },
  getClientIp: (headers: Headers) => headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
  checkRateLimit,
}));
vi.mock('@/lib/supabase/session', () => ({ createSessionClient }));
vi.mock('@/lib/auth', () => ({ isMagicLinkSession }));

const { GET } = await import('@/app/auth/callback/route');

function makeRequest(url: string, ip = '203.0.113.10') {
  return new NextRequest(url, { headers: { 'x-forwarded-for': ip } });
}

beforeEach(() => {
  state.rateLimitAllowed = true;
  state.exchangeResult = {
    data: { user: { email: 'first@example.com' } },
    error: null,
  };
  state.isMagicLink = true;
  checkRateLimit.mockClear();
  exchangeCodeForSession.mockClear();
  signOut.mockClear();
  createSessionClient.mockClear();
  isMagicLinkSession.mockClear();
});

describe('GET /auth/callback', () => {
  it('rate-limits requests before contacting Supabase', async () => {
    state.rateLimitAllowed = false;

    const response = await GET(
      makeRequest('https://evil.example/auth/callback?code=valid-code-123', '198.51.100.7'),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost:3000/admin/login?error=link');
    expect(checkRateLimit).toHaveBeenCalledWith(AUTH_CONFIRM_POLICY, '198.51.100.7');
    expect(createSessionClient).not.toHaveBeenCalled();
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it('rejects missing, empty, oversized, or non-printable codes before calling Supabase', async () => {
    const badUrls = [
      'http://localhost:3000/auth/callback',
      'http://localhost:3000/auth/callback?code=',
      `http://localhost:3000/auth/callback?code=${'a'.repeat(257)}`,
      'http://localhost:3000/auth/callback?code=has%20space',
      'http://localhost:3000/auth/callback?code=line%0Abreak',
      'http://localhost:3000/auth/callback?code=non-ascii-%C3%A9',
    ];

    for (const url of badUrls) {
      const response = await GET(makeRequest(url));
      expect(response.status).toBe(307);
      expect(response.headers.get('location')).toBe('http://localhost:3000/admin/login?error=link');
    }

    expect(createSessionClient).not.toHaveBeenCalled();
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it('constructs redirects from SITE_URL rather than the incoming request host', async () => {
    const code = 'a'.repeat(256);
    const response = await GET(makeRequest(`https://attacker.invalid/auth/callback?code=${code}`));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost:3000/admin');
    expect(exchangeCodeForSession).toHaveBeenCalledWith(code);
  });

  it('redirects to login?error=link when code exchange fails', async () => {
    state.exchangeResult = {
      data: { user: null as unknown as { email: string } },
      error: { message: 'invalid code' },
    };

    const response = await GET(makeRequest('https://attacker.invalid/auth/callback?code=bad-code'));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost:3000/admin/login?error=link');
  });

  it('signs out and redirects to login?error=forbidden for non-moderators or non-magic-link sessions', async () => {
    state.exchangeResult = {
      data: { user: { email: 'outsider@example.com' } },
      error: null,
    };

    const nonMod = await GET(makeRequest('https://attacker.invalid/auth/callback?code=ok-code'));
    expect(nonMod.status).toBe(307);
    expect(nonMod.headers.get('location')).toBe(
      'http://localhost:3000/admin/login?error=forbidden',
    );
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });

    signOut.mockClear();
    state.exchangeResult = {
      data: { user: { email: 'first@example.com' } },
      error: null,
    };
    state.isMagicLink = false;

    const nonMagic = await GET(makeRequest('https://attacker.invalid/auth/callback?code=ok-code'));
    expect(nonMagic.status).toBe(307);
    expect(nonMagic.headers.get('location')).toBe(
      'http://localhost:3000/admin/login?error=forbidden',
    );
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});
