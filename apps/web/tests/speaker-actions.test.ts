import { beforeEach, describe, expect, it, vi } from 'vitest';

const redirect = vi.fn();
const rpc = vi.fn(async () => ({ error: null }));
const expireEntries = vi.fn();

vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/lib/auth', () => ({ requireAdmin: async () => ({ email: 'admin@example.com' }) }));
vi.mock('@/features/entries/queries', () => ({ expireEntries }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ rpc }),
}));

const { mergeSpeakers } = await import('@/features/speakers/actions');

const FROM_ID = '10000000-0000-4000-8000-000000000001';
const INTO_ID = '10000000-0000-4000-8000-000000000002';

function mergeForm(from: string, into: string): FormData {
  const data = new FormData();
  data.set('speakerId', from);
  data.set('into', into);
  return data;
}

beforeEach(() => {
  redirect.mockClear();
  rpc.mockClear();
  expireEntries.mockClear();
});

describe('mergeSpeakers', () => {
  it('redirects with speaker-missing when speakerId is not a valid UUID', async () => {
    await mergeSpeakers(mergeForm('not-a-uuid', INTO_ID));

    expect(rpc).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith('/admin/speakers?message=speaker-missing');
  });

  it('redirects with merge-target-missing when into is invalid or matches speakerId', async () => {
    await mergeSpeakers(mergeForm(FROM_ID, 'not-a-uuid'));
    expect(redirect).toHaveBeenCalledWith('/admin/speakers?message=merge-target-missing');

    redirect.mockClear();
    await mergeSpeakers(mergeForm(FROM_ID, FROM_ID));
    expect(redirect).toHaveBeenCalledWith('/admin/speakers?message=merge-target-missing');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('merges two valid distinct speaker UUIDs', async () => {
    await mergeSpeakers(mergeForm(FROM_ID, INTO_ID));

    expect(rpc).toHaveBeenCalledWith('merge_speakers', { p_from: FROM_ID, p_into: INTO_ID });
    expect(expireEntries).toHaveBeenCalledTimes(1);
    expect(redirect).toHaveBeenCalledWith('/admin/speakers?message=speakers-merged');
  });
});
