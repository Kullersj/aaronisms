import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntryRow } from '@/features/entries/mappers';

const cacheStore = new Map<string, unknown>();
const registeredKeyParts: string[][] = [];
const dbCalls: Array<{ table: string; op: string; args?: Record<string, unknown> }> = [];

vi.mock('next/cache', () => ({
  revalidateTag: vi.fn(),
  unstable_cache: <T extends (...args: never[]) => Promise<unknown>>(
    fn: T,
    keyParts?: string[],
  ) => {
    const prefix = keyParts ?? [];
    registeredKeyParts.push(prefix);
    return (async (...args: Parameters<T>) => {
      const key = JSON.stringify([prefix, args]);
      if (cacheStore.has(key)) return cacheStore.get(key);
      const result = await fn(...args);
      cacheStore.set(key, result);
      return result;
    }) as T;
  },
}));

const SPEAKER = {
  id: '10000000-0000-4000-8000-000000000001',
  name: 'Aaron',
  slug: 'aaron',
};

const HIDDEN_SPEAKER = {
  id: '10000000-0000-4000-8000-000000000002',
  name: 'Pending Person',
  slug: 'pending-person',
};

const MODERN_ENTRY: EntryRow = {
  id: '20000000-0000-4000-8000-000000000001',
  slug: '2026-10-12-1',
  said_on: '2026-10-12',
  era: 'modern',
  status: 'published',
  image_path: null,
  image_alt: null,
  no_preview: false,
  published_at: '2026-10-12T12:00:00Z',
  created_at: '2026-10-12T11:00:00Z',
  lines: [
    {
      id: '30000000-0000-4000-8000-000000000001',
      position: 1,
      kind: 'line',
      speaker_label: null,
      text: 'Modern quote',
      speaker: SPEAKER,
    },
  ],
};

const COLLEGE_ENTRY: EntryRow = {
  id: '20000000-0000-4000-8000-000000000002',
  slug: 'college-1',
  said_on: null,
  era: 'college',
  status: 'published',
  image_path: null,
  image_alt: null,
  no_preview: false,
  published_at: '2026-10-12T12:00:00Z',
  created_at: '2026-10-12T11:00:00Z',
  lines: [
    {
      id: '30000000-0000-4000-8000-000000000002',
      position: 1,
      kind: 'line',
      speaker_label: null,
      text: 'College quote',
      speaker: SPEAKER,
    },
  ],
};

const ALL_ENTRIES = [MODERN_ENTRY, COLLEGE_ENTRY];

vi.mock('@/lib/supabase/server', () => ({
  createAnonClient: () => ({
    from: (table: string) => ({
      select: (columns: string) => {
        const filters: Record<string, unknown> = {};
        const builder = {
          eq(column: string, value: unknown) {
            filters[column] = value;
            return builder;
          },
          order() {
            return builder;
          },
          range() {
            return builder;
          },
          async maybeSingle() {
            dbCalls.push({ table, op: 'maybeSingle', args: { ...filters } });
            if (table === 'speakers') {
              const found = [SPEAKER, HIDDEN_SPEAKER].find((s) => s.slug === filters.slug) ?? null;
              return { data: found, error: null };
            }
            const found = ALL_ENTRIES.find((e) => e.slug === filters.slug) ?? null;
            return { data: found, error: null };
          },
          then(resolve: (value: { data: unknown; error: null }) => void) {
            dbCalls.push({ table, op: 'select', args: { columns, ...filters } });
            if (table === 'entries') {
              let rows = ALL_ENTRIES;
              if (filters.era) rows = rows.filter((e) => e.era === filters.era);
              if (filters['mine.speaker_id']) {
                rows = rows.filter((e) =>
                  e.lines.some((l) => l.speaker?.id === filters['mine.speaker_id']),
                );
              }
              return Promise.resolve({ data: rows, error: null }).then(resolve);
            }
            if (table === 'speakers') {
              return Promise.resolve({
                data: [
                  { ...SPEAKER, lines: [{ count: 2 }] },
                  { ...HIDDEN_SPEAKER, lines: [{ count: 0 }] },
                ],
                error: null,
              }).then(resolve);
            }
            return Promise.resolve({ data: [], error: null }).then(resolve);
          },
        };
        return builder;
      },
    }),
    rpc: async (name: string) => {
      dbCalls.push({ table: 'rpc', op: name });
      if (name === 'speaker_points') {
        return {
          data: [
            {
              speaker_id: SPEAKER.id,
              entry_count: 2,
              line_count: 2,
              submitted_count: 0,
              points: 22,
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    },
  }),
}));

const { getEntryBySlug } = await import('@/features/entries/queries');
const { getSpeakerPage } = await import('@/features/speakers/queries');

beforeEach(() => {
  cacheStore.clear();
  dbCalls.length = 0;
});

describe('per-slug cache amplification hardening', () => {
  it('resolves known modern and college entries without registering a per-slug cache key', async () => {
    expect(registeredKeyParts).not.toContainEqual(['entries', 'by-slug']);

    const modern = await getEntryBySlug(MODERN_ENTRY.slug);
    expect(modern?.id).toBe(MODERN_ENTRY.id);
    // Modern slug only warmed the modern list cache.
    expect(cacheStore.size).toBe(1);

    const college = await getEntryBySlug(COLLEGE_ENTRY.slug);
    expect(college?.id).toBe(COLLEGE_ENTRY.id);
    expect(cacheStore.size).toBe(2);
  });

  it('returns null for arbitrary unknown entry slugs without growing the cache or querying per slug', async () => {
    for (let i = 0; i < 50; i++) {
      expect(await getEntryBySlug(`nonexistent-probe-${i}`)).toBeNull();
    }

    // Only the two fixed list caches (`published` and `college`) exist — zero per-slug entries.
    expect(cacheStore.size).toBe(2);
    expect(Array.from(cacheStore.keys())).toEqual([
      JSON.stringify([['entries', 'published'], []]),
      JSON.stringify([['entries', 'college'], []]),
    ]);
    // Only two DB selects total across all 50 probes (one per era list).
    expect(dbCalls).toHaveLength(2);
  });

  it('returns null for arbitrary unknown or unpublished speaker slugs without allocating per-slug cache entries', async () => {
    for (let i = 0; i < 50; i++) {
      expect(await getSpeakerPage(`nonexistent-speaker-${i}`)).toBeNull();
    }
    expect(await getSpeakerPage(HIDDEN_SPEAKER.slug)).toBeNull();

    // Only the single public speaker index cache exists — zero per-slug speaker page entries.
    expect(cacheStore.size).toBe(1);
    expect(Array.from(cacheStore.keys())).toEqual([JSON.stringify([['speakers', 'public'], []])]);
    // Only the two queries inside `fetchPublicSpeakers` (speakers + speaker_points) ran once.
    expect(dbCalls).toHaveLength(2);
  });

  it('still fetches and caches the speaker page for a known published speaker', async () => {
    const page = await getSpeakerPage(SPEAKER.slug);
    expect(page?.speaker).toEqual({ ...SPEAKER, lineCount: 2 });
    expect(page?.entries.map((e) => e.slug)).toEqual([MODERN_ENTRY.slug, COLLEGE_ENTRY.slug]);
    expect(cacheStore.has(JSON.stringify([['speakers', 'page'], [SPEAKER.slug]]))).toBe(true);
  });
});
