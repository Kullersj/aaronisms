-- Search DoS hardening:
--   1. Materialize the concatenated entry search text into `entries.search_text` and index it with
--      a partial GIN trigram index (published rows only), removing the per-request full-table
--      `CROSS JOIN LATERAL` + `string_agg` scan from `search_entries`.
--   2. Cap `search_entries` results at 100 rows inside the database function so direct PostgREST
--      callers cannot force unbounded sorts or responses.

alter table public.entries add column search_text text;

-- Backfill existing rows before indexing. `entries_search` only fires on insert or update of
-- `image_alt`, so this update does not re-trigger it.
update public.entries e
set search_text = concat_ws(
  ' ',
  e.image_alt,
  (
    select string_agg(concat_ws(' ', s.name, l.speaker_label, l.text), ' ' order by l.position)
    from public.entry_lines l
    left join public.speakers s on s.id = l.speaker_id
    where l.entry_id = e.id
  )
);

-- Keep `search_text` and `search` in sync whenever lines, speaker names or image alt text change.
create or replace function public.refresh_entry_search(target uuid)
returns void
language sql
set search_path = ''
as $$
  with computed as (
    select
      e.id,
      concat_ws(
        ' ',
        e.image_alt,
        (
          select string_agg(concat_ws(' ', s.name, l.speaker_label, l.text), ' ' order by l.position)
          from public.entry_lines l
          left join public.speakers s on s.id = l.speaker_id
          where l.entry_id = e.id
        )
      ) as body
    from public.entries e
    where e.id = target
  )
  update public.entries e
  set
    search_text = c.body,
    search = to_tsvector('simple', c.body)
  from computed c
  where e.id = c.id;
$$;

revoke execute on function public.refresh_entry_search(uuid) from public, anon, authenticated;

-- Partial GIN trigram index on published entries only, matching `search_entries`'s filter and
-- RLS policy. Keeps the index small and excludes pending/rejected/deleted rows.
create index entries_search_text_trgm_idx
  on public.entries using gin (search_text extensions.gin_trgm_ops)
  where status = 'published';

-- `search_text` holds only public line/speaker/alt text (same content as `search`), and RLS
-- hides unpublished rows. Private columns remain ungranted so `select *` is still refused.
grant select (search_text) on public.entries to anon, authenticated;

-- Full-text match on `entries.search` with an indexed trigram fallback on `entries.search_text`,
-- capped at 100 rows. `pg_trgm.word_similarity_threshold = '0.4'` lets `operator(extensions.<%)`
-- use `entries_search_text_trgm_idx` at the same threshold as `word_similarity(...) > 0.4`.
create or replace function public.search_entries(q text)
returns table (
  id uuid,
  slug text,
  said_on date,
  era public.entry_era,
  image_path text,
  image_alt text,
  published_at timestamptz,
  rank real
)
language sql
stable
security invoker
set search_path = ''
set pg_trgm.word_similarity_threshold = '0.4'
as $$
  with input as (
    select left(q, 200) as q
  ),
  query as (
    select
      websearch_to_tsquery('simple', input.q) as tsq,
      -- The words that are not `-negated`, and a tsquery matching any of the negated ones.
      btrim(replace(regexp_replace(input.q, '(^|\s)-\S+', '\1', 'g'), '"', ' ')) as plain,
      (
        select websearch_to_tsquery('simple', string_agg(m[1], ' or '))
        from regexp_matches(input.q, '(?:^|\s)-([^\s-]\S*)', 'g') as m
      ) as negated
    from input
    where btrim(input.q) <> ''
  ),
  fts_matches as (
    select e.id
    from public.entries e
    join query on e.search @@ query.tsq
    where e.status = 'published'
  ),
  fuzzy_matches as (
    select e.id
    from public.entries e
    join query
      on length(query.plain) >= 4
      and query.plain operator(extensions.<%) e.search_text
    where e.status = 'published'
      and extensions.word_similarity(query.plain, e.search_text) > 0.4
      and (query.negated is null or not e.search @@ query.negated)
  ),
  matched as (
    select id from fts_matches
    union
    select id from fuzzy_matches
  )
  select
    e.id, e.slug, e.said_on, e.era, e.image_path, e.image_alt, e.published_at,
    (
      ts_rank(e.search, query.tsq)
      + coalesce(extensions.word_similarity(query.plain, e.search_text), 0)
    )::real as rank
  from matched m
  join public.entries e on e.id = m.id
  cross join query
  where e.status = 'published'
  order by rank desc, e.said_on desc nulls last, e.slug
  limit 100;
$$;

grant execute on function public.search_entries(text) to anon, authenticated;
