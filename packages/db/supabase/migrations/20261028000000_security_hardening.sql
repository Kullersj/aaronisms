-- Security hardening:
--   1. Return only (speaker_id, points) from public.speaker_points() so private submission counts
--      are not exposed as a separate breakdown column.
--   2. Add public.save_entry_as_admin() so admin edits update metadata, lines, date and status
--      atomically under a row lock with an expected-status check.
--   3. Prune expired rows in public.consume_rate_limit() probabilistically (2% of calls) so the
--      hot path avoids table-wide delete sweeps under the advisory lock.

-- 1. Speaker points privacy ---------------------------------------------------
drop function public.speaker_points();

create function public.speaker_points()
returns table (
  speaker_id uuid,
  points int
)
language sql stable security definer set search_path = '' as $$
  with published as (
    select id, submitted_by from public.entries where status = 'published'
  ),
  spoken as (
    select l.speaker_id, count(distinct l.entry_id)::int as entry_count, count(*)::int as line_count
    from public.entry_lines l
    join published e on e.id = l.entry_id
    where l.kind = 'line' and l.speaker_id is not null
    group by l.speaker_id
  ),
  submitted as (
    -- Same rules as slugForSpeaker in packages/db/src/slug.ts.
    select s.id as speaker_id, count(*)::int as submitted_count
    from published e
    join public.speakers s on s.slug = trim(both '-' from regexp_replace(
      lower(extensions.unaccent('extensions.unaccent', e.submitted_by)), '[^a-z0-9]+', '-', 'g'
    ))
    group by s.id
  )
  select
    coalesce(sp.speaker_id, su.speaker_id) as speaker_id,
    10 * coalesce(sp.entry_count, 0) + coalesce(sp.line_count, 0) + 25 * coalesce(su.submitted_count, 0) as points
  from spoken sp
  full join submitted su on su.speaker_id = sp.speaker_id;
$$;

grant execute on function public.speaker_points() to anon, authenticated;

-- 2. Atomic admin entry save --------------------------------------------------
create function public.save_entry_as_admin(
  p_entry_id uuid,
  p_expected_status public.entry_status,
  p_admin_email text,
  p_status public.entry_status,
  p_image_path text,
  p_image_alt text,
  p_submitted_by text,
  p_lines jsonb,
  p_said_on date default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_status public.entry_status;
  current_published_at timestamptz;
begin
  select status, published_at
  into current_status, current_published_at
  from public.entries
  where id = p_entry_id
  for update;

  if not found then
    return 'not_found';
  end if;

  if current_status <> p_expected_status then
    return 'stale';
  end if;

  update public.entries
  set
    image_path = nullif(p_image_path, ''),
    image_alt = nullif(p_image_alt, ''),
    submitted_by = nullif(p_submitted_by, '')
  where id = p_entry_id;

  perform public.replace_entry_content(p_entry_id, p_said_on, p_lines);

  if current_status <> 'pending' and p_status <> current_status then
    update public.entries
    set
      status = p_status,
      reviewed_by_email = p_admin_email,
      published_at = case
        when p_status = 'published' then coalesce(current_published_at, now())
        else null
      end
    where id = p_entry_id;
  end if;

  return 'saved';
end;
$$;

revoke execute on function public.save_entry_as_admin(
  uuid,
  public.entry_status,
  text,
  public.entry_status,
  text,
  text,
  text,
  jsonb,
  date
) from public, anon, authenticated;

-- 3. Probabilistic pruning in consume_rate_limit ------------------------------
create or replace function public.consume_rate_limit(p_bucket text, p_limit int, p_window_seconds int)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext(p_bucket));
  if random() < 0.02 then
    delete from public.rate_limit_hits where created_at < now() - interval '1 day';
  end if;
  if (
    select count(*) from public.rate_limit_hits
    where bucket = p_bucket and created_at >= now() - make_interval(secs => p_window_seconds)
  ) >= p_limit then
    return false;
  end if;
  insert into public.rate_limit_hits (bucket) values (p_bucket);
  return true;
end;
$$;

revoke execute on function public.consume_rate_limit(text, int, int) from public, anon, authenticated;
