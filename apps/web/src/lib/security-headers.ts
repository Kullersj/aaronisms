export const LOCAL_SUPABASE_URL = 'http://127.0.0.1:54321';

export const ROBOTS_HEADER_VALUE = 'noindex, nofollow, noarchive, nosnippet, noimageindex';

export const HSTS_HEADER_VALUE = 'max-age=63072000; includeSubDomains';

export type SecurityHeader = {
  key: string;
  value: string;
};

export type HeaderRule = {
  source: string;
  headers: SecurityHeader[];
};

export type SecurityHeaderOptions = {
  supabaseUrl?: string;
  isProduction?: boolean;
};

/**
 * Extracts unique `http:`/`https:` origins for Supabase Storage and API access. Invalid or missing
 * values are ignored at build time (and reported at request time by `getPublicEnv()`). Local
 * development includes the local Supabase stack fallback.
 */
export function resolveSupabaseOrigins(options: SecurityHeaderOptions = {}): string[] {
  const isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
  const supabaseUrl =
    'supabaseUrl' in options ? options.supabaseUrl : process.env.NEXT_PUBLIC_SUPABASE_URL;

  const candidates = [supabaseUrl];
  if (!isProduction) candidates.push(LOCAL_SUPABASE_URL);

  const origins = new Set<string>();
  for (const value of candidates) {
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        origins.add(url.origin);
      }
    } catch {
      // An invalid URL is reported at request time by getPublicEnv().
    }
  }
  return [...origins];
}

/**
 * Builds the site-wide Content-Security-Policy header value.
 *
 * Allows Next.js App Router hydration scripts and the pre-paint `THEME_INIT_SCRIPT`, Cloudflare
 * Turnstile on `/submit`, Vercel Analytics & Speed Insights (`'self'` in production plus
 * `https://va.vercel-scripts.com` for debug/fallback loading), and direct Supabase Storage images
 * (used for unoptimized signed review photos on moderation and admin pages).
 */
export function buildContentSecurityPolicy(options: SecurityHeaderOptions = {}): string {
  const isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
  const supabaseOrigins = resolveSupabaseOrigins(options);

  const scriptSrc = [
    "'self'",
    // Next.js App Router emits inline RSC/hydration scripts alongside our pre-paint
    // THEME_INIT_SCRIPT. Adding a 'sha256-...' hash causes browsers to ignore 'unsafe-inline' and
    // block hydration unless per-request middleware nonces are used (which disables static/ISR
    // caching).
    "'unsafe-inline'",
    ...(isProduction ? [] : ["'unsafe-eval'"]),
    'https://challenges.cloudflare.com',
    'https://va.vercel-scripts.com',
  ];

  const imgSrc = ["'self'", 'data:', 'blob:', ...supabaseOrigins];
  const connectSrc = [
    "'self'",
    ...supabaseOrigins,
    'https://challenges.cloudflare.com',
    'https://va.vercel-scripts.com',
  ];

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imgSrc.join(' ')}`,
    "font-src 'self' data:",
    `connect-src ${connectSrc.join(' ')}`,
    'frame-src https://challenges.cloudflare.com',
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];

  return directives.join('; ');
}

/**
 * HTTP security header rules for `next.config.ts`.
 *
 * Rules are applied in order: later route-specific rules override `Referrer-Policy` to
 * `no-referrer` for token-bearing URLs so secrets cannot leak in `Referer` headers even before
 * HTML `<meta name="referrer">` is parsed.
 */
export function buildSecurityHeaders(options: SecurityHeaderOptions = {}): HeaderRule[] {
  const isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';

  return [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Robots-Tag', value: ROBOTS_HEADER_VALUE },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        {
          key: 'Permissions-Policy',
          value: 'camera=(), microphone=(), geolocation=()',
        },
        ...(isProduction ? [{ key: 'Strict-Transport-Security', value: HSTS_HEADER_VALUE }] : []),
        { key: 'Content-Security-Policy', value: buildContentSecurityPolicy(options) },
      ],
    },
    {
      source: '/moderate/:path*',
      headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
    },
    {
      source: '/auth/confirm',
      headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
    },
    {
      source: '/auth/callback',
      headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
    },
  ];
}
