import { NextResponse, type NextRequest } from 'next/server';
import { isMagicLinkSession } from '@/lib/auth';
import { getServerEnv } from '@/lib/env';
import { checkRateLimit, getClientIp, RATE_LIMITS } from '@/lib/rate-limit';
import { createSessionClient } from '@/lib/supabase/session';

/** Printable ASCII without whitespace, matching Supabase PKCE authorization codes. */
const VALID_AUTH_CODE = /^[\x21-\x7e]+$/;
const MAX_AUTH_CODE_LENGTH = 256;

function isValidAuthCode(code: string | null): code is string {
  return (
    code !== null &&
    code.length > 0 &&
    code.length <= MAX_AUTH_CODE_LENGTH &&
    VALID_AUTH_CODE.test(code)
  );
}

/**
 * Finishes a PKCE magic-link sign-in: trades the one-time code for a session cookie. The code only
 * works in the browser that asked for the link. Links from the sign-in email template go to
 * /auth/confirm instead; this route serves Supabase's default template. Only a moderator may stay
 * signed in; anyone else is signed straight back out.
 */
export async function GET(request: NextRequest) {
  const env = getServerEnv();
  const redirectTo = (path: string) => NextResponse.redirect(new URL(path, env.siteUrl));
  const login = (error: string) => redirectTo(`/admin/login?error=${error}`);

  if (!(await checkRateLimit(RATE_LIMITS.authConfirm, getClientIp(request.headers)))) {
    return login('link');
  }

  const code = request.nextUrl.searchParams.get('code');
  if (!isValidAuthCode(code)) return login('link');

  const supabase = await createSessionClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) return login('link');

  if (!env.isModerator(data.user.email ?? '') || !(await isMagicLinkSession(supabase))) {
    await supabase.auth.signOut({ scope: 'local' });
    return login('forbidden');
  }
  return redirectTo('/admin');
}
