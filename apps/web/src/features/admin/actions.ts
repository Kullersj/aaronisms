'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { expireEntries } from '@/features/entries/queries';
import { decideAsAdmin, type DecisionOutcome } from '@/features/moderation/decisions';
import { getEntryForReview } from '@/features/moderation/queries';
import { buildLinePayload } from '@/features/submissions/lines';
import { resolveSpeakerIds } from '@/features/submissions/speakers';
import { isMagicLinkSession, requireAdmin } from '@/lib/auth';
import { getServerEnv } from '@/lib/env';
import { field, jsonField, noteField } from '@/lib/form';
import { checkRateLimit, getClientIp, RATE_LIMITS, type RateLimitPolicy } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { movePhoto, removePhoto, storePhoto } from '@/lib/supabase/photos';
import { createSessionClient } from '@/lib/supabase/session';
import { withMinimumDuration } from '@/lib/timing';
import { adminMessageUrl } from './messages';
import { adminEntrySchema } from './schema';

export type LoginState = { message: string } | null;
export type SaveResult = { ok: true } | { ok: false; message: string };

const STALE_MESSAGE = 'This entry was changed by someone else; reload and try again.';
const MAGIC_LINK_SENT_MESSAGE =
  'If that address can sign in, a link is on its way. Check your email.';
const MIN_LOGIN_DURATION_MS = 300;
const AUTH_CONFIRM_RATE_LIMIT: RateLimitPolicy = {
  name: 'auth-confirm',
  limit: 20,
  windowSeconds: 10 * 60,
};
const MAX_TOKEN_HASH_LENGTH = 256;
const TOKEN_HASH_PATTERN = /^[\x21-\x7e]+$/;

/**
 * Emails a magic link, but only to a moderator (an address in MODERATOR_EMAILS). After the
 * per-IP rate limit, every address gets the same confirmation and waits at least a minimum
 * duration so neither the message nor response timing reveals who the moderators are.
 */
export async function requestMagicLink(
  _previous: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const email = field(formData, 'email').trim().toLowerCase();
  const env = getServerEnv();
  if (!(await checkRateLimit(RATE_LIMITS.login, getClientIp(await headers())))) {
    return { message: 'Too many attempts. Please try again later.' };
  }
  await withMinimumDuration(MIN_LOGIN_DURATION_MS, async () => {
    if (!env.isModerator(email)) return;
    try {
      // Sign-up is off, so a moderator's account is created here, with the service role.
      const created = await createAdminClient().auth.admin.createUser({
        email,
        email_confirm: true,
      });
      if (created.error && created.error.code !== 'email_exists') {
        console.error('Could not create the moderator account', created.error);
        return;
      }
      const supabase = await createSessionClient();
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: `${env.siteUrl}/auth/callback`, shouldCreateUser: false },
      });
      if (error?.code === 'over_email_send_rate_limit') {
        console.warn('Supabase rate-limited magic-link email', error);
        return;
      }
      if (error) {
        console.error('Could not send magic-link email', error);
      }
    } catch (error) {
      console.error('Could not send magic-link email', error);
    }
  });
  return { message: MAGIC_LINK_SENT_MESSAGE };
}

/**
 * Finishes the magic-link sign-in from the emailed token hash, posted by /auth/confirm. Unlike the
 * PKCE code that /auth/callback takes, the hash needs nothing stored in the browser that asked
 * for the link, so the link works in any browser or device (a phone's mail app, say). Only a
 * moderator may stay signed in; anyone else is signed straight back out.
 */
export async function confirmSignIn(formData: FormData): Promise<void> {
  if (!(await checkRateLimit(AUTH_CONFIRM_RATE_LIMIT, getClientIp(await headers())))) {
    return redirect('/admin/login?error=link');
  }
  const tokenHash = field(formData, 'token_hash');
  const type = field(formData, 'type');
  if (
    !tokenHash ||
    tokenHash.length > MAX_TOKEN_HASH_LENGTH ||
    !TOKEN_HASH_PATTERN.test(tokenHash) ||
    (type !== 'email' && type !== 'magiclink')
  ) {
    return redirect('/admin/login?error=link');
  }

  const supabase = await createSessionClient();
  const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
  if (error || !data.user) return redirect('/admin/login?error=link');

  if (!getServerEnv().isModerator(data.user.email ?? '') || !(await isMagicLinkSession(supabase))) {
    await supabase.auth.signOut({ scope: 'local' });
    return redirect('/admin/login?error=forbidden');
  }
  redirect('/admin');
}

export async function signOut(): Promise<void> {
  const supabase = await createSessionClient();
  // This device only; other signed-in browsers keep their session.
  await supabase.auth.signOut({ scope: 'local' });
  redirect('/admin/login');
}

/** Back to the queue, saying so when the decision did not apply. */
function queueUrl(outcome: DecisionOutcome): string {
  if (outcome === 'decided') return '/admin';
  return adminMessageUrl('/admin', 'already-decided');
}

export async function approveEntryAsAdmin(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const entryId = field(formData, 'entryId');
  if (!z.uuid().safeParse(entryId).success) return redirect(queueUrl('invalid'));
  const outcome = await decideAsAdmin(entryId, admin.email, {
    kind: 'approve',
  });
  redirect(queueUrl(outcome));
}

export async function rejectEntryAsAdmin(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const entryId = field(formData, 'entryId');
  if (!z.uuid().safeParse(entryId).success) return redirect(queueUrl('invalid'));
  const note = noteField(formData);
  const outcome = await decideAsAdmin(entryId, admin.email, {
    kind: 'reject',
    note: note || undefined,
  });
  redirect(queueUrl(outcome));
}

/**
 * Saves an admin's edits to any entry: date, lines, photo, alt text and, for decided entries,
 * status. For a pending entry the "approve" intent saves and publishes in one transaction.
 */
export async function saveEntry(entryId: string, formData: FormData): Promise<SaveResult> {
  const admin = await requireAdmin();
  if (!z.uuid().safeParse(entryId).success) {
    return { ok: false, message: 'That entry no longer exists.' };
  }
  const parsed = adminEntrySchema.safeParse(jsonField(formData));
  if (!parsed.success) return { ok: false, message: 'Please check the form and try again.' };
  const { edit, status, expectedStatus, imageAlt, submittedBy, removeImage, intent } = parsed.data;

  const current = await getEntryForReview(entryId);
  if (!current) return { ok: false, message: 'That entry no longer exists.' };
  // A form opened before someone else decided the entry must not overwrite that decision.
  if (current.status !== expectedStatus) {
    return { ok: false, message: STALE_MESSAGE };
  }

  const client = createAdminClient();
  const upload = formData.get('image');
  let uploaded: string | null = null;
  let imagePath = removeImage ? null : current.imagePath;
  if (upload instanceof File && upload.size > 0) {
    // Only a published entry's photo is public; any other status keeps it private.
    uploaded = await storePhoto(upload, current.status === 'published' ? 'public' : 'private');
    if (!uploaded) return { ok: false, message: 'That file is not a supported image.' };
    imagePath = uploaded;
  }

  let photoMove: 'public' | 'private' | null = null;
  if (current.status === 'pending' && intent === 'approve') {
    // Puts the photo and submitter columns back and drops the new file; used when approve fails
    // after updating them.
    const undoImage = async () => {
      await client
        .from('entries')
        .update({
          image_path: current.imagePath,
          image_alt: current.imageAlt,
          submitted_by: current.submittedBy,
        })
        .eq('id', entryId);
      await removePhoto(uploaded);
    };
    const imageUpdate = await client
      .from('entries')
      .update({
        image_path: imagePath,
        image_alt: imageAlt || null,
        submitted_by: submittedBy || null,
      })
      .eq('id', entryId);
    if (imageUpdate.error) {
      await removePhoto(uploaded);
      throw new Error(`Could not save the photo: ${imageUpdate.error.message}`);
    }
    try {
      const outcome = await decideAsAdmin(entryId, admin.email, { kind: 'approve' }, edit);
      if (outcome !== 'decided') {
        await undoImage();
        return {
          ok: false,
          message: 'Someone else already decided this entry, so nothing was saved.',
        };
      }
    } catch (error) {
      await undoImage();
      throw error;
    }
  } else {
    let outcome: string | null;
    try {
      const speakerIds = await resolveSpeakerIds(client, edit.lines);
      const { data, error } = await client.rpc('save_entry_as_admin', {
        p_entry_id: entryId,
        p_expected_status: expectedStatus,
        p_admin_email: admin.email,
        p_status: status,
        p_image_path: imagePath ?? '',
        p_image_alt: imageAlt,
        p_submitted_by: submittedBy,
        p_lines: buildLinePayload(edit, speakerIds),
        p_said_on: edit.saidOn ?? undefined,
      });
      if (error) throw new Error(`Could not save the entry: ${error.message}`);
      outcome = data;
    } catch (error) {
      await removePhoto(uploaded);
      throw error;
    }
    if (outcome === 'stale') {
      await removePhoto(uploaded);
      return { ok: false, message: STALE_MESSAGE };
    }
    if (outcome === 'not_found') {
      await removePhoto(uploaded);
      return { ok: false, message: 'That entry no longer exists.' };
    }
    if (outcome !== 'saved') {
      await removePhoto(uploaded);
      throw new Error(`Unexpected save outcome: ${String(outcome)}`);
    }
    if (current.status !== 'pending' && status !== expectedStatus) {
      photoMove = status === 'published' ? 'public' : 'private';
    }
  }
  // The entry is saved; now delete a replaced or removed photo, and put the photo where the new
  // status wants it (public only while published). Neither can fail the save, so they only log.
  if (current.imagePath && current.imagePath !== imagePath) await removePhoto(current.imagePath);
  if (photoMove) await movePhoto(entryId, imagePath, photoMove);

  expireEntries();
  return { ok: true };
}

/**
 * Deletes an entry softly: it comes off the site but keeps its lines and photo (moved to the
 * private bucket), so it can be restored by setting another status on its edit page.
 */
export async function deleteEntry(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const entryId = field(formData, 'entryId');
  if (!z.uuid().safeParse(entryId).success) redirect('/admin/entries');
  const client = createAdminClient();
  const { error } = await client.rpc('delete_entry', {
    p_entry_id: entryId,
    p_admin_email: admin.email,
  });
  if (error?.code === 'P0002') {
    redirect(adminMessageUrl('/admin/entries', 'entry-already-deleted'));
  }
  if (error) throw new Error(`Could not delete the entry: ${error.message}`);
  const { data } = await client
    .from('entries')
    .select('image_path')
    .eq('id', entryId)
    .maybeSingle();
  await movePhoto(entryId, data?.image_path ?? null, 'private');
  expireEntries();
  redirect(adminMessageUrl('/admin/entries', 'entry-deleted'));
}
