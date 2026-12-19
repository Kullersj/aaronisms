# @aaronisms/db

## 0.5.4

### Patch Changes

- 6e746aa: Add the Supabase Root 2021 CA certificate (`packages/db/certs/prod-ca-2021.crt`) and enforce `PGSSLMODE=verify-full` in the daily database backup workflow and documented `psql` restore command.

## 0.5.3

### Patch Changes

- 0bd49d4: Harden database and moderation integrity: hide submission counts from `speaker_points`, add atomic `save_entry_as_admin` RPC with expected-status row locking, switch `consume_rate_limit` cleanup to probabilistic pruning, rate-limit and validate `confirmSignIn`, validate UUIDs across admin and speaker actions, and clean up staged moderation photos on error.

## 0.5.2

### Patch Changes

- 9a4aeb3: Harden search and slug caching against DoS vectors:

  - Materialize `entries.search_text` with a partial GIN trigram index on published entries and enforce `LIMIT 100` inside `public.search_entries`, removing the per-request full-table `CROSS JOIN LATERAL` + `string_agg` scan and bounding direct RPC responses.
  - Eliminate per-slug `unstable_cache` amplification on 404 probes by resolving `getEntryBySlug` from the cached published/college lists and checking `getPublicSpeakers` before caching per-slug speaker pages in `getSpeakerPage`.

- e2ca037: Add baseline HTTP security headers (CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy`), with `Referrer-Policy: no-referrer` on token-bearing moderation and sign-in routes.

## 0.5.1

### Patch Changes

- d4911c7: Make admin sign-in links work in any browser or device, so two moderators can sign in at the same time and a link opened on a phone or in a mail app works. The email now links to `/auth/confirm` with a token hash instead of a PKCE code that only the asking browser could use. The hosted Supabase project needs the new Magic Link email template (see `docs/launch.md`).

## 0.5.0

### Minor Changes

- e952420: Speaker points: speakers earn 10 points per published Aaronism they are in, 1 per line they say, and 25 per published Aaronism they submitted under their own name. The Speakers page ranks them by points (with an A to Z toggle), and each speaker page shows their points, rank and who they need to pass next. Admins can correct an entry's submitter on its edit page.

## 0.4.2

### Patch Changes

- 9e6a000: Admin edits no longer unpublish an entry someone else just decided, keep imported group labels, speakerless lines, setup lines and long text intact, and report errors. Moderators and admins are told when their decision did not apply, and the admin form no longer re-uploads the same photo on every save.
- fd735d1: Submitted photos now go to a private bucket and are copied to the public one, under a random name, only when an entry is approved. Photos are re-encoded to strip EXIF metadata and capped in size, signed URLs are used in the moderation email and review pages, and removed, replaced or deleted entries no longer leave their photo public.
- 2041c85: The database tests and the destructive e2e journeys now refuse to run against a non-local Supabase URL unless `ALLOW_REMOTE_SUPABASE_TESTS=1` is set. Turbo's build cache now sees `.env*` files and typecheck/lint depend on their workspace dependencies, web typecheck uses `next typegen`, and the env and share-image docs match the code.
- 5fb5d63: Dedupe the web form helpers, admin message codes, test helpers and shared dependencies, and remove dead code. The moderator email subject is now neutral (no submitter name), submitter text in it is stripped of control characters, and the rate limiter buckets IPv6 addresses by /64.

## 0.4.1

### Patch Changes

- 756ddf6: List the newest posts first, including among entries that share a date

## 0.4.0

### Minor Changes

- 0dc5d02: Make deleting an entry a soft delete: it leaves the site but keeps its lines and photo, shows as Deleted in the admin Entries list, and can be restored by setting its status again. Replaced or removed photos also stay in storage.

## 0.3.0

### Minor Changes

- fef778a: Let the admin delete an entry for good from its edit page, after a confirmation, and find any entry from a new Entries list in the admin.

## 0.2.0

### Minor Changes

- f152a6e: Add the public submit form, email-link moderation with first-decision-wins, and a magic-link admin for the queue, entry edits and speaker merging.

## 0.1.0

### Minor Changes

- Add the Supabase schema, row-level security, search and storage bucket, plus the Google Sites and Google Form importers.
- 9e535ca: Scaffold the monorepo: Next.js app, shared UI, database, email and config packages, and Playwright end-to-end tests.

### Patch Changes

- Build the public site: year-grouped feed, entry permalinks, College Years, memes lightbox and dark mode.
