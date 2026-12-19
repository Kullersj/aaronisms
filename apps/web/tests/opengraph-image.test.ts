import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entry } from '@aaronisms/db/schemas';
import { makeEntry } from './factories';

const getEntryBySlug = vi.fn<(slug: string) => Promise<Entry | null>>();
const renderedCalls: Array<{
  element: unknown;
  options?: { width?: number; height?: number; headers?: Record<string, string> };
}> = [];

vi.mock('next/og', () => ({
  ImageResponse: class MockImageResponse extends Response {
    constructor(
      element: unknown,
      options?: { width?: number; height?: number; headers?: Record<string, string> },
    ) {
      renderedCalls.push({ element, options });
      super('fake-png-bytes', {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          ...options?.headers,
        },
      });
    }
  },
}));

vi.mock('@/features/entries/queries', () => ({
  getEntryBySlug,
}));

const { default: Image, size } = await import('@/app/(public)/a/[slug]/opengraph-image');

beforeEach(() => {
  getEntryBySlug.mockReset();
  renderedCalls.length = 0;
});

describe('entry opengraph-image route', () => {
  it('sets CDN Cache-Control on published quote cards', async () => {
    getEntryBySlug.mockResolvedValue(
      makeEntry({
        slug: '2026-10-12-1',
        saidOn: '2026-10-12',
        noPreview: false,
        lines: [
          {
            id: 'line-1',
            position: 1,
            kind: 'line',
            speaker: { id: 's-1', name: 'Aaron', slug: 'aaron' },
            speakerLabel: null,
            text: 'Cached card test.',
          },
        ],
      }),
    );

    const response = await Image({ params: Promise.resolve({ slug: '2026-10-12-1' }) });

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe(
      'public, s-maxage=3600, stale-while-revalidate=86400',
    );
    expect(renderedCalls).toHaveLength(1);
    expect(renderedCalls[0]?.options).toMatchObject(size);
  });

  it('sets CDN Cache-Control on published noPreview cards', async () => {
    getEntryBySlug.mockResolvedValue(
      makeEntry({
        slug: '2026-10-12-2',
        saidOn: '2026-10-12',
        noPreview: true,
      }),
    );

    const response = await Image({ params: Promise.resolve({ slug: '2026-10-12-2' }) });

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe(
      'public, s-maxage=3600, stale-while-revalidate=86400',
    );
    expect(renderedCalls).toHaveLength(1);
    expect(renderedCalls[0]?.options).toMatchObject(size);
  });

  it('leaves 404 responses uncached for missing or invalid slugs', async () => {
    getEntryBySlug.mockResolvedValue(null);

    const missing = await Image({ params: Promise.resolve({ slug: '2026-10-12-99' }) });
    expect(missing.status).toBe(404);
    expect(missing.headers.get('Cache-Control')).toBeNull();

    const invalid = await Image({ params: Promise.resolve({ slug: 'not a valid slug!' }) });
    expect(invalid.status).toBe(404);
    expect(invalid.headers.get('Cache-Control')).toBeNull();
    expect(getEntryBySlug).toHaveBeenCalledTimes(1);
    expect(renderedCalls).toHaveLength(0);
  });
});
