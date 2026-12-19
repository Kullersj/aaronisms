import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntryRow } from '@/features/entries/mappers';

const cacheStore = new Map<string, unknown>();

type QueryRecord = {
  era?: string;
  orders: Array<{ column: string; options?: Record<string, unknown> }>;
  range?: [number, number];
};

const queryLog: QueryRecord[] = [];
const datasets: Record<'modern' | 'college', EntryRow[]> = { modern: [], college: [] };
let failOnPageFrom: number | null = null;

vi.mock('next/cache', () => ({
  revalidateTag: vi.fn(),
  unstable_cache: <T extends (...args: never[]) => Promise<unknown>>(
    fn: T,
    keyParts?: string[],
  ) => {
    const prefix = keyParts ?? [];
    return (async (...args: Parameters<T>) => {
      const key = JSON.stringify([prefix, args]);
      if (cacheStore.has(key)) return cacheStore.get(key);
      const result = await fn(...args);
      cacheStore.set(key, result);
      return result;
    }) as T;
  },
}));

vi.mock('@/lib/supabase/server', () => ({
  createAnonClient: () => ({
    from: () => ({
      select: () => {
        const filters: Record<string, unknown> = {};
        const orders: Array<{ column: string; options?: Record<string, unknown> }> = [];
        let range: [number, number] | undefined;

        const builder = {
          eq(column: string, value: unknown) {
            filters[column] = value;
            return builder;
          },
          order(column: string, options?: Record<string, unknown>) {
            orders.push({ column, options });
            return builder;
          },
          range(from: number, to: number) {
            range = [from, to];
            return builder;
          },
          then(
            resolve: (value: {
              data: EntryRow[] | null;
              error: { message: string } | null;
            }) => void,
          ) {
            const era = filters.era as 'modern' | 'college';
            queryLog.push({ era, orders: [...orders], range });
            if (failOnPageFrom !== null && range?.[0] === failOnPageFrom) {
              return Promise.resolve({ data: null, error: { message: 'page failed' } }).then(
                resolve,
              );
            }
            const source = datasets[era] ?? [];
            const slice = range ? source.slice(range[0], range[1] + 1) : source;
            return Promise.resolve({ data: slice, error: null }).then(resolve);
          },
        };
        return builder;
      },
    }),
  }),
}));

const { getCollegeEntries, getEntryBySlug, getPublishedEntries } =
  await import('@/features/entries/queries');

function makeRow(index: number, era: 'modern' | 'college' = 'modern'): EntryRow {
  const padded = String(index).padStart(4, '0');
  return {
    id: `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    slug: era === 'college' ? `college-${index}` : `2026-01-01-${padded}`,
    said_on: era === 'college' ? null : '2026-01-01',
    era,
    status: 'published',
    image_path: null,
    image_alt: null,
    no_preview: false,
    published_at: '2026-01-01T12:00:00Z',
    created_at: '2026-01-01T11:00:00Z',
    lines: [
      {
        id: `30000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        position: 1,
        kind: 'line',
        speaker_label: null,
        text: `Quote ${index}`,
        speaker: {
          id: '10000000-0000-4000-8000-000000000001',
          name: 'Aaron',
          slug: 'aaron',
        },
      },
    ],
  };
}

beforeEach(() => {
  cacheStore.clear();
  queryLog.length = 0;
  datasets.modern = [];
  datasets.college = [];
  failOnPageFrom = null;
});

describe('fetchEntries paging', () => {
  it('pages across 1,000-row chunks with deterministic ordering and finds entries past row 1,000', async () => {
    datasets.modern = Array.from({ length: 2050 }, (_, i) => makeRow(i + 1, 'modern'));

    const entries = await getPublishedEntries();
    expect(entries).toHaveLength(2050);
    expect(queryLog.map((q) => q.range)).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
    for (const query of queryLog) {
      expect(query.orders).toEqual([
        { column: 'said_on', options: { ascending: false, nullsFirst: false } },
        { column: 'slug', options: { ascending: true } },
        { column: 'id', options: { ascending: true } },
      ]);
    }

    const lateEntry = await getEntryBySlug('2026-01-01-1750');
    expect(lateEntry?.slug).toBe('2026-01-01-1750');
  });

  it('handles an exact 1,000-row boundary cleanly', async () => {
    datasets.college = Array.from({ length: 1000 }, (_, i) => makeRow(i + 1, 'college'));

    const entries = await getCollegeEntries();
    expect(entries).toHaveLength(1000);
    expect(queryLog.map((q) => q.range)).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it('throws when a subsequent page fails', async () => {
    datasets.modern = Array.from({ length: 1200 }, (_, i) => makeRow(i + 1, 'modern'));
    failOnPageFrom = 1000;

    await expect(getPublishedEntries()).rejects.toThrow('Could not load entries: page failed');
  });
});
