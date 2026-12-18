---
'@aaronisms/db': patch
'@aaronisms/web': patch
---

Harden search and slug caching against DoS vectors:

- Materialize `entries.search_text` with a partial GIN trigram index on published entries and enforce `LIMIT 100` inside `public.search_entries`, removing the per-request full-table `CROSS JOIN LATERAL` + `string_agg` scan and bounding direct RPC responses.
- Eliminate per-slug `unstable_cache` amplification on 404 probes by resolving `getEntryBySlug` from the cached published/college lists and checking `getPublicSpeakers` before caching per-slug speaker pages in `getSpeakerPage`.
