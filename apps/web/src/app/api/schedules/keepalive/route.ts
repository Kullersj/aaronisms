import { handleSchedule } from '@vercel/schedules';
import { createAnonClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * Daily keep-alive query so Supabase's free tier does not pause the database for inactivity.
 * Invoked privately by Vercel Schedules (`schedule/v1beta`).
 */
export const POST = handleSchedule(async () => {
  const supabase = createAnonClient();
  const { error } = await supabase.from('entries').select('id').limit(1);
  if (error) {
    throw new Error(`Supabase keep-alive query failed: ${error.message}`);
  }
});
