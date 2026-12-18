import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Call = {
  table: string;
  op: string;
  values?: Record<string, unknown>;
  args?: Record<string, unknown>;
};

const calls: Call[] = [];
const removed: string[][] = [];
const uploaded: string[] = [];
const copied: Array<{ from: string; to: string }> = [];
const redirect = vi.fn();
const decideAsAdmin = vi.fn(async () => state.decision);
const state = {
  entry: null as unknown,
  rpcData: 'saved' as string | null,
  rpcError: null as { message: string } | null,
  decision: 'decided',
};

vi.mock('@/lib/auth', () => ({ requireAdmin: async () => ({ email: 'admin@example.com' }) }));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn() }));
vi.mock('@/features/entries/queries', () => ({ expireEntries: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/features/moderation/queries', () => ({ getEntryForReview: async () => state.entry }));
vi.mock('@/features/moderation/decisions', () => ({ decideAsAdmin }));
vi.mock('@/features/submissions/speakers', () => ({ resolveSpeakerIds: async () => new Map() }));
vi.mock('@/lib/supabase/session', () => ({ createSessionClient: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      update: (values: Record<string, unknown>) => {
        calls.push({ table, op: 'update', values });
        const result = { error: null, data: [{ id: ID }] };
        const builder = {
          eq: () => builder,
          select: async () => result,
          then: (resolve: (value: typeof result) => void) => Promise.resolve(result).then(resolve),
        };
        return builder;
      },
    }),
    rpc: async (name: string, args?: Record<string, unknown>) => {
      calls.push({ table: 'rpc', op: name, args });
      return { data: state.rpcData, error: state.rpcError };
    },
    storage: {
      from: () => ({
        upload: async (path: string) => {
          uploaded.push(path);
          return { error: null };
        },
        copy: async (from: string, to: string) => {
          copied.push({ from, to });
          return { error: null };
        },
        remove: async (paths: string[]) => {
          removed.push(paths);
          return { error: null };
        },
      }),
    },
  }),
}));

const { approveEntryAsAdmin, rejectEntryAsAdmin, saveEntry } =
  await import('@/features/admin/actions');

const ID = '10000000-0000-4000-8000-000000000001';
const PNG = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } })
  .png()
  .toBuffer();
const OLD_PHOTO = { image_path: 'entries/old.png', image_alt: 'old alt', submitted_by: 'Pat' };

function entry(status: string) {
  return {
    id: ID,
    status,
    imagePath: 'entries/old.png',
    imageAlt: 'old alt',
    submittedBy: 'Pat',
    publishedAt: null,
  };
}

function form(overrides: Record<string, unknown> = {}, withPhoto = false) {
  const data = new FormData();
  data.set(
    'payload',
    JSON.stringify({
      edit: { saidOn: '2026-01-05', lines: [{ kind: 'line', speaker: 'Pat', text: 'Hi' }] },
      status: 'pending',
      expectedStatus: 'pending',
      imageAlt: 'new alt',
      submittedBy: 'Pat Example',
      removeImage: false,
      intent: 'save',
      ...overrides,
    }),
  );
  if (withPhoto) data.set('image', new File([PNG], 'p.png', { type: 'image/png' }));
  return data;
}

beforeEach(() => {
  calls.length = 0;
  removed.length = 0;
  uploaded.length = 0;
  copied.length = 0;
  redirect.mockClear();
  decideAsAdmin.mockClear();
  state.entry = entry('pending');
  state.rpcData = 'saved';
  state.rpcError = null;
  state.decision = 'decided';
});

describe('saveEntry', () => {
  it('refuses a non-UUID entryId without touching the database', async () => {
    const result = await saveEntry('not-a-uuid', form());
    expect(result).toEqual({ ok: false, message: 'That entry no longer exists.' });
    expect(calls).toEqual([]);
  });

  it('refuses a stale form without touching the entry or the photo', async () => {
    state.entry = entry('published');
    const result = await saveEntry(ID, form({}, true));
    expect(result).toEqual({
      ok: false,
      message: 'This entry was changed by someone else; reload and try again.',
    });
    expect(calls).toEqual([]);
    expect(removed).toEqual([]);
  });

  it('saves non-approve edits atomically through save_entry_as_admin without direct table updates', async () => {
    state.entry = entry('published');
    const result = await saveEntry(ID, form({ status: 'published', expectedStatus: 'published' }));
    expect(result).toEqual({ ok: true });
    expect(calls).toEqual([
      {
        table: 'rpc',
        op: 'save_entry_as_admin',
        args: expect.objectContaining({
          p_entry_id: ID,
          p_expected_status: 'published',
          p_admin_email: 'admin@example.com',
          p_status: 'published',
          p_image_path: 'entries/old.png',
          p_image_alt: 'new alt',
          p_submitted_by: 'Pat Example',
          p_said_on: '2026-01-05',
        }),
      },
    ]);
    expect(copied).toEqual([]);
  });

  it('moves the photo to private when a published entry is changed to rejected', async () => {
    state.entry = entry('published');
    const result = await saveEntry(ID, form({ status: 'rejected', expectedStatus: 'published' }));
    expect(result).toEqual({ ok: true });
    expect(calls).toContainEqual({
      table: 'rpc',
      op: 'save_entry_as_admin',
      args: expect.objectContaining({
        p_expected_status: 'published',
        p_status: 'rejected',
      }),
    });
    expect(copied).toHaveLength(1);
    expect(copied[0]?.from).toBe('entries/old.png');
    expect(copied[0]?.to).toMatch(/^private\/[0-9a-f-]{36}\.png$/);
  });

  it('deletes the new file without writing to the database when save_entry_as_admin fails', async () => {
    state.rpcError = { message: 'boom' };
    await expect(saveEntry(ID, form({}, true))).rejects.toThrow('Could not save the entry');
    expect(calls.filter((c) => c.op === 'update')).toEqual([]);
    expect(removed).toHaveLength(1);
    // A pending entry's new photo goes to the private bucket, under a random name.
    expect(removed[0]?.[0]).toMatch(/^private\/[0-9a-f-]{36}\.png$/);
    expect(removed[0]).toEqual(uploaded);
  });

  it('deletes the uploaded photo and returns stale when save_entry_as_admin detects a concurrent change', async () => {
    state.rpcData = 'stale';
    const result = await saveEntry(ID, form({}, true));
    expect(result).toEqual({
      ok: false,
      message: 'This entry was changed by someone else; reload and try again.',
    });
    expect(removed).toEqual([uploaded]);
  });

  it('deletes the uploaded photo and returns not-found when save_entry_as_admin reports not_found', async () => {
    state.rpcData = 'not_found';
    const result = await saveEntry(ID, form({}, true));
    expect(result).toEqual({ ok: false, message: 'That entry no longer exists.' });
    expect(removed).toEqual([uploaded]);
  });

  it('puts the photo back when someone else decided the entry first on approve', async () => {
    state.decision = 'already_decided';
    const result = await saveEntry(ID, form({ intent: 'approve' }, true));
    expect(result).toMatchObject({ ok: false });
    expect(removed).toHaveLength(1);
    expect(calls.filter((c) => c.op === 'update').at(-1)?.values).toEqual(OLD_PHOTO);
  });

  it('deletes the old photo once a replacement is saved; a published entry keeps it public', async () => {
    state.entry = entry('published');
    const result = await saveEntry(
      ID,
      form({ status: 'published', expectedStatus: 'published' }, true),
    );
    expect(result).toEqual({ ok: true });
    expect(uploaded[0]).toMatch(/^entries\/[0-9a-f-]{36}\.png$/);
    expect(removed).toEqual([['entries/old.png']]);
  });

  it('deletes the photo from storage when the admin removes it', async () => {
    state.entry = entry('published');
    const result = await saveEntry(
      ID,
      form({ status: 'published', expectedStatus: 'published', removeImage: true }),
    );
    expect(result).toEqual({ ok: true });
    expect(calls).toContainEqual({
      table: 'rpc',
      op: 'save_entry_as_admin',
      args: expect.objectContaining({
        p_image_path: '',
        p_image_alt: 'new alt',
        p_submitted_by: 'Pat Example',
      }),
    });
    expect(removed).toEqual([['entries/old.png']]);
  });

  it('clears the submitter when the admin blanks it', async () => {
    const result = await saveEntry(ID, form({ submittedBy: '  ' }));
    expect(result).toEqual({ ok: true });
    expect(calls).toContainEqual({
      table: 'rpc',
      op: 'save_entry_as_admin',
      args: expect.objectContaining({ p_submitted_by: '' }),
    });
  });

  it('keeps the old photo when the save fails', async () => {
    state.entry = entry('published');
    state.rpcError = { message: 'boom' };
    await expect(
      saveEntry(ID, form({ status: 'published', expectedStatus: 'published', removeImage: true })),
    ).rejects.toThrow('Could not save the entry');
    expect(removed).toEqual([]);
  });
});

describe('approveEntryAsAdmin and rejectEntryAsAdmin', () => {
  it('refuses invalid UUIDs without calling decideAsAdmin', async () => {
    const data = new FormData();
    data.set('entryId', 'not-a-uuid');

    await approveEntryAsAdmin(data);
    await rejectEntryAsAdmin(data);

    expect(decideAsAdmin).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledTimes(2);
    expect(redirect).toHaveBeenNthCalledWith(1, '/admin?message=already-decided');
    expect(redirect).toHaveBeenNthCalledWith(2, '/admin?message=already-decided');
  });
});
