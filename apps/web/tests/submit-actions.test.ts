import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HONEYPOT_FIELD } from '@aaronisms/db/schemas';
import type { RateLimitPolicy } from '@/lib/rate-limit';

const SUBMIT_POLICY: RateLimitPolicy = { name: 'submit', limit: 5, windowSeconds: 60 * 60 };
const SUBMIT_ATTEMPT_POLICY: RateLimitPolicy = {
  name: 'submit-attempt',
  limit: 30,
  windowSeconds: 10 * 60,
};

const state = {
  submitAttemptAllowed: true,
  submitAllowed: true,
  turnstileValid: true,
};

const checkRateLimit = vi.fn(async (policy: RateLimitPolicy) => {
  if (policy.name === SUBMIT_ATTEMPT_POLICY.name) return state.submitAttemptAllowed;
  if (policy.name === SUBMIT_POLICY.name) return state.submitAllowed;
  return true;
});
const verifyTurnstile = vi.fn(async () => state.turnstileValid);
const rpc = vi.fn(async () => ({ data: 'new-slug', error: null }));
const resolveSpeakerIds = vi.fn(async () => new Map([['aaron', 'speaker-1']]));
const storePhoto = vi.fn(async () => 'private/photo.jpg');
const removePhoto = vi.fn(async () => undefined);
const after = vi.fn();

vi.mock('next/server', () => ({ after }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.42' }),
}));
vi.mock('@/lib/rate-limit', () => ({
  RATE_LIMITS: {
    submit: SUBMIT_POLICY,
    submitAttempt: SUBMIT_ATTEMPT_POLICY,
  },
  getClientIp: (h: Headers) => h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
  checkRateLimit,
}));
vi.mock('@/lib/turnstile', () => ({ verifyTurnstile }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ rpc }),
}));
vi.mock('@/lib/supabase/photos', () => ({ storePhoto, removePhoto }));
vi.mock('@/features/submissions/speakers', () => ({ resolveSpeakerIds }));
vi.mock('@/features/moderation/queries', () => ({ getEntryForReview: vi.fn() }));
vi.mock('@/features/moderation/notify', () => ({
  alertDefaultModerator: vi.fn(),
  notifyModerators: vi.fn(),
}));

const { submitEntry } = await import('@/features/submissions/actions');

function validFormData(overrides: { honeypot?: string; payload?: string; token?: string } = {}) {
  const data = new FormData();
  data.set(
    'payload',
    overrides.payload ??
      JSON.stringify({
        saidOn: '2026-04-01',
        context: '',
        lines: [{ kind: 'line', speaker: 'Aaron', text: 'A memorable quote.' }],
        submittedBy: '',
      }),
  );
  if (overrides.honeypot !== undefined) data.set(HONEYPOT_FIELD, overrides.honeypot);
  data.set('turnstileToken', overrides.token ?? 'valid-token');
  return data;
}

beforeEach(() => {
  state.submitAttemptAllowed = true;
  state.submitAllowed = true;
  state.turnstileValid = true;
  checkRateLimit.mockClear();
  verifyTurnstile.mockClear();
  rpc.mockClear();
  resolveSpeakerIds.mockClear();
  storePhoto.mockClear();
  removePhoto.mockClear();
  after.mockClear();
});

describe('submitEntry', () => {
  it('silently accepts honeypot submissions without rate-limiting or verifying Turnstile', async () => {
    const result = await submitEntry(validFormData({ honeypot: 'http://spam.example' }));

    expect(result).toEqual({ ok: true });
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(verifyTurnstile).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects floods with submitAttempt before parsing payload, verifyTurnstile, or saveSubmission', async () => {
    state.submitAttemptAllowed = false;

    const result = await submitEntry(
      validFormData({ payload: '{not-valid-json', token: 'invalid-token' }),
    );

    expect(result).toEqual({
      ok: false,
      message: 'Too many submissions from your network. Please try again later.',
    });
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
    expect(checkRateLimit).toHaveBeenCalledWith(SUBMIT_ATTEMPT_POLICY, '203.0.113.42');
    expect(verifyTurnstile).not.toHaveBeenCalled();
    expect(resolveSpeakerIds).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('still enforces the stricter verified submit rate limit after Turnstile succeeds', async () => {
    state.submitAllowed = false;

    const result = await submitEntry(validFormData());

    expect(result).toEqual({
      ok: false,
      message: 'Too many submissions from your network. Please try again later.',
    });
    expect(checkRateLimit).toHaveBeenNthCalledWith(1, SUBMIT_ATTEMPT_POLICY, '203.0.113.42');
    expect(verifyTurnstile).toHaveBeenCalledTimes(1);
    expect(checkRateLimit).toHaveBeenNthCalledWith(2, SUBMIT_POLICY, '203.0.113.42');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('stops after failed Turnstile without consuming the verified submit bucket or saving', async () => {
    state.turnstileValid = false;

    const result = await submitEntry(validFormData());

    expect(result).toEqual({
      ok: false,
      message: 'We could not verify you are human. Please try again.',
    });
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
    expect(checkRateLimit).toHaveBeenCalledWith(SUBMIT_ATTEMPT_POLICY, '203.0.113.42');
    expect(verifyTurnstile).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('saves the submission when both rate limits and Turnstile succeed', async () => {
    const result = await submitEntry(validFormData());

    expect(result).toEqual({ ok: true });
    expect(checkRateLimit).toHaveBeenNthCalledWith(1, SUBMIT_ATTEMPT_POLICY, '203.0.113.42');
    expect(verifyTurnstile).toHaveBeenCalledTimes(1);
    expect(checkRateLimit).toHaveBeenNthCalledWith(2, SUBMIT_POLICY, '203.0.113.42');
    expect(rpc).toHaveBeenCalledWith('create_submission', expect.any(Object));
    expect(after).toHaveBeenCalledTimes(1);
  });
});
