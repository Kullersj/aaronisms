import { describe, expect, it } from 'vitest';
import {
  buildContentSecurityPolicy,
  buildSecurityHeaders,
  HSTS_HEADER_VALUE,
  LOCAL_SUPABASE_URL,
  resolveSupabaseOrigins,
  ROBOTS_HEADER_VALUE,
  type HeaderRule,
} from '@/lib/security-headers';

function headerMap(rules: HeaderRule[], source: string): Record<string, string> {
  const rule = rules.find((entry) => entry.source === source);
  expect(rule, `expected header rule for ${source}`).toBeDefined();
  return Object.fromEntries(rule!.headers.map((header) => [header.key, header.value]));
}

function parseCsp(csp: string): Record<string, string[]> {
  return Object.fromEntries(
    csp.split(';').map((directive) => {
      const [name = '', ...values] = directive.trim().split(/\s+/);
      return [name, values];
    }),
  );
}

describe('resolveSupabaseOrigins', () => {
  it('returns the configured Supabase origin in production without local fallback', () => {
    expect(
      resolveSupabaseOrigins({
        supabaseUrl: 'https://demo-project.supabase.co/storage/v1/object/public',
        isProduction: true,
      }),
    ).toEqual(['https://demo-project.supabase.co']);
  });

  it('includes the local Supabase origin outside production and deduplicates it', () => {
    expect(resolveSupabaseOrigins({ supabaseUrl: undefined, isProduction: false })).toEqual([
      LOCAL_SUPABASE_URL,
    ]);
    expect(
      resolveSupabaseOrigins({ supabaseUrl: LOCAL_SUPABASE_URL, isProduction: false }),
    ).toEqual([LOCAL_SUPABASE_URL]);
    expect(
      resolveSupabaseOrigins({
        supabaseUrl: 'https://demo-project.supabase.co',
        isProduction: false,
      }),
    ).toEqual(['https://demo-project.supabase.co', LOCAL_SUPABASE_URL]);
  });

  it('ignores invalid or non-HTTP(S) URLs', () => {
    expect(resolveSupabaseOrigins({ supabaseUrl: 'not-a-url', isProduction: true })).toEqual([]);
    expect(
      resolveSupabaseOrigins({ supabaseUrl: 'javascript:alert(1)', isProduction: true }),
    ).toEqual([]);
  });
});

describe('buildContentSecurityPolicy', () => {
  it('locks down framing, objects, base URI, and form actions', () => {
    const directives = parseCsp(
      buildContentSecurityPolicy({
        supabaseUrl: 'https://demo-project.supabase.co',
        isProduction: true,
      }),
    );

    expect(directives['default-src']).toEqual(["'self'"]);
    expect(directives['frame-ancestors']).toEqual(["'none'"]);
    expect(directives['object-src']).toEqual(["'none'"]);
    expect(directives['base-uri']).toEqual(["'self'"]);
    expect(directives['form-action']).toEqual(["'self'"]);
  });

  it('allows the configured Supabase host, Turnstile, and Vercel scripts', () => {
    const directives = parseCsp(
      buildContentSecurityPolicy({
        supabaseUrl: 'https://demo-project.supabase.co',
        isProduction: true,
      }),
    );

    expect(directives['img-src']).toContain('https://demo-project.supabase.co');
    expect(directives['img-src']).toEqual(expect.arrayContaining(["'self'", 'data:', 'blob:']));
    expect(directives['connect-src']).toEqual(
      expect.arrayContaining([
        "'self'",
        'https://demo-project.supabase.co',
        'https://challenges.cloudflare.com',
        'https://va.vercel-scripts.com',
      ]),
    );
    expect(directives['script-src']).toEqual(
      expect.arrayContaining([
        "'self'",
        "'unsafe-inline'",
        'https://challenges.cloudflare.com',
        'https://va.vercel-scripts.com',
      ]),
    );
    expect(directives['frame-src']).toEqual(['https://challenges.cloudflare.com']);
    expect(directives['style-src']).toEqual(["'self'", "'unsafe-inline'"]);
    expect(directives['font-src']).toEqual(["'self'", 'data:']);
  });

  it('omits unsafe-eval in production and includes it in development', () => {
    const prod = parseCsp(buildContentSecurityPolicy({ isProduction: true }));
    const dev = parseCsp(buildContentSecurityPolicy({ isProduction: false }));

    expect(prod['script-src']).not.toContain("'unsafe-eval'");
    expect(dev['script-src']).toContain("'unsafe-eval'");
  });

  it('does not combine script hashes with unsafe-inline (which would block Next.js hydration)', () => {
    const directives = parseCsp(buildContentSecurityPolicy({ isProduction: true }));
    expect(directives['script-src']?.some((src) => src.startsWith("'sha"))).toBe(false);
  });
});

describe('buildSecurityHeaders', () => {
  it('sets all baseline security headers globally while preserving X-Robots-Tag', () => {
    const rules = buildSecurityHeaders({
      supabaseUrl: 'https://demo-project.supabase.co',
      isProduction: true,
    });
    const globalHeaders = headerMap(rules, '/:path*');

    expect(globalHeaders['X-Robots-Tag']).toBe(ROBOTS_HEADER_VALUE);
    expect(globalHeaders['X-Frame-Options']).toBe('DENY');
    expect(globalHeaders['X-Content-Type-Options']).toBe('nosniff');
    expect(globalHeaders['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(globalHeaders['Permissions-Policy']).toBe('camera=(), microphone=(), geolocation=()');
    expect(globalHeaders['Strict-Transport-Security']).toBe(HSTS_HEADER_VALUE);
    expect(globalHeaders['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(globalHeaders['Content-Security-Policy']).toContain('https://demo-project.supabase.co');
  });

  it('emits Strict-Transport-Security only in production', () => {
    const prodHeaders = headerMap(buildSecurityHeaders({ isProduction: true }), '/:path*');
    const devHeaders = headerMap(buildSecurityHeaders({ isProduction: false }), '/:path*');

    expect(prodHeaders['Strict-Transport-Security']).toBe('max-age=63072000; includeSubDomains');
    expect(devHeaders['Strict-Transport-Security']).toBeUndefined();
  });

  it('overrides Referrer-Policy to no-referrer on token-bearing moderation and auth routes', () => {
    const rules = buildSecurityHeaders({ isProduction: true });
    const globalIndex = rules.findIndex((rule) => rule.source === '/:path*');

    for (const route of ['/moderate/:path*', '/auth/confirm', '/auth/callback']) {
      const routeIndex = rules.findIndex((rule) => rule.source === route);
      expect(routeIndex).toBeGreaterThan(globalIndex);
      expect(headerMap(rules, route)).toEqual({ 'Referrer-Policy': 'no-referrer' });
    }
  });
});
