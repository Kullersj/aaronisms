import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntryEdit } from '@aaronisms/db/schemas';

const ENTRY_ID = '10000000-0000-4000-8000-000000000001';
const VALID_TOKEN = 'a'.repeat(43);
const PRIVATE_PHOTO = 'private/original.png';
const STAGED_PHOTO = 'entries/staged.png';

const state = {
  imagePath: PRIVATE_PHOTO as string | null,
  tokenState: { outcome: 'open', entry_id: ENTRY_ID },
  rpcResult: { data: { outcome: 'decided' }, error: null as { message: string } | null },
  rpcThrow: null as Error | null,
  resolveError: null as Error | null,
};

const copyPhoto = vi.fn(async () => STAGED_PHOTO);
const removePhoto = vi.fn(async () => {});
const swapPhoto = vi.fn(async () => true);
const expireEntries = vi.fn();
const resolveSpeakerIds = vi.fn(async () => {
  if (state.resolveError) throw state.resolveError;
  return new Map([['aaron', '20000000-0000-4000-8000-000000000001']]);
});
const rpc = vi.fn(async (name: string) => {
  if (name === 'moderation_token_state') {
    return { data: state.tokenState, error: null };
  }
  if (state.rpcThrow) throw state.rpcThrow;
  return state.rpcResult;
});

vi.mock('@/features/entries/queries', () => ({ expireEntries }));
vi.mock('@/features/submissions/speakers', () => ({ resolveSpeakerIds }));
vi.mock('@/lib/supabase/photos', () => ({ copyPhoto, removePhoto, swapPhoto }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { image_path: state.imagePath }, error: null }),
        }),
      }),
    }),
    rpc,
  }),
}));

const { decideAsAdmin, decideWithToken } = await import('@/features/moderation/decisions');

const EDIT: EntryEdit = {
  saidOn: '2026-01-05',
  lines: [{ kind: 'line', speaker: 'Aaron', text: 'A quote' }],
};

beforeEach(() => {
  state.imagePath = PRIVATE_PHOTO;
  state.tokenState = { outcome: 'open', entry_id: ENTRY_ID };
  state.rpcResult = { data: { outcome: 'decided' }, error: null };
  state.rpcThrow = null;
  state.resolveError = null;
  copyPhoto.mockClear();
  removePhoto.mockClear();
  swapPhoto.mockClear();
  expireEntries.mockClear();
  resolveSpeakerIds.mockClear();
  rpc.mockClear();
});

describe('moderation decisions photo staging cleanup', () => {
  it('decideWithToken resolves edit speakers before staging a public photo copy', async () => {
    state.resolveError = new Error('speaker resolution failed');

    await expect(decideWithToken(VALID_TOKEN, { kind: 'approve' }, EDIT)).rejects.toThrow(
      'speaker resolution failed',
    );
    expect(copyPhoto).not.toHaveBeenCalled();
    expect(removePhoto).not.toHaveBeenCalled();
  });

  it('decideAsAdmin resolves edit speakers before staging a public photo copy', async () => {
    state.resolveError = new Error('speaker resolution failed');

    await expect(
      decideAsAdmin(ENTRY_ID, 'first@example.com', { kind: 'approve' }, EDIT),
    ).rejects.toThrow('speaker resolution failed');
    expect(copyPhoto).not.toHaveBeenCalled();
    expect(removePhoto).not.toHaveBeenCalled();
  });

  it('decideWithToken cleans up the staged public copy when the RPC throws', async () => {
    state.rpcThrow = new Error('network reset');

    await expect(decideWithToken(VALID_TOKEN, { kind: 'approve' }, EDIT)).rejects.toThrow(
      'network reset',
    );
    expect(copyPhoto).toHaveBeenCalledWith(PRIVATE_PHOTO, 'public');
    expect(removePhoto).toHaveBeenCalledWith(STAGED_PHOTO);
    expect(swapPhoto).not.toHaveBeenCalled();
  });

  it('decideAsAdmin cleans up the staged public copy when the RPC throws', async () => {
    state.rpcThrow = new Error('network reset');

    await expect(
      decideAsAdmin(ENTRY_ID, 'first@example.com', { kind: 'approve' }, EDIT),
    ).rejects.toThrow('network reset');
    expect(copyPhoto).toHaveBeenCalledWith(PRIVATE_PHOTO, 'public');
    expect(removePhoto).toHaveBeenCalledWith(STAGED_PHOTO);
    expect(swapPhoto).not.toHaveBeenCalled();
  });

  it('cleans up the staged public copy when the RPC returns an error or non-decided outcome', async () => {
    state.rpcResult = { data: { outcome: 'decided' }, error: { message: 'db error' } };
    await expect(decideAsAdmin(ENTRY_ID, 'first@example.com', { kind: 'approve' })).rejects.toThrow(
      'Could not record the decision: db error',
    );
    expect(removePhoto).toHaveBeenCalledWith(STAGED_PHOTO);

    removePhoto.mockClear();
    state.rpcResult = { data: { outcome: 'already_decided' }, error: null };
    const outcome = await decideWithToken(VALID_TOKEN, { kind: 'approve' });
    expect(outcome).toBe('already_decided');
    expect(removePhoto).toHaveBeenCalledWith(STAGED_PHOTO);
    expect(swapPhoto).not.toHaveBeenCalled();
  });

  it('swaps the staged public copy into place when approved', async () => {
    const outcome = await decideAsAdmin(ENTRY_ID, 'first@example.com', { kind: 'approve' }, EDIT);
    expect(outcome).toBe('decided');
    expect(swapPhoto).toHaveBeenCalledWith(ENTRY_ID, PRIVATE_PHOTO, STAGED_PHOTO);
    expect(removePhoto).not.toHaveBeenCalled();
    expect(expireEntries).toHaveBeenCalledTimes(1);
  });
});
