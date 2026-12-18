import 'server-only';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5000;

/**
 * Cloudflare's documented test secret that always passes. Verification is skipped for it, so
 * local development and CI work without network access to Cloudflare.
 */
export const TURNSTILE_TEST_SECRET = '1x0000000000000000000000000000000AA';

export interface VerifyTurnstileOptions {
  /** Expected hostname returned by Cloudflare's siteverify response. */
  expectedHostname?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Checks a Turnstile token server-side. Returns false for a missing, invalid, mismatched-hostname
 * or failed check.
 */
export async function verifyTurnstile(
  token: string | null,
  secret: string,
  ip: string | null,
  options: VerifyTurnstileOptions = {},
): Promise<boolean> {
  if (secret === TURNSTILE_TEST_SECRET) return true;
  if (!token) return false;
  const { expectedHostname, fetchImpl = fetch } = options;
  const body = new URLSearchParams({ secret, response: token });
  if (ip) body.set('remoteip', ip);
  try {
    const response = await fetchImpl(VERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const result: { success?: boolean; hostname?: unknown } = await response.json();
    if (result.success !== true) return false;
    if (expectedHostname !== undefined) {
      if (typeof result.hostname !== 'string') return false;
      if (result.hostname.toLowerCase() !== expectedHostname.toLowerCase()) return false;
    }
    return true;
  } catch {
    return false;
  }
}
