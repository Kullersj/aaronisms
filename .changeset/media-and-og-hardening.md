---
'@aaronisms/web': patch
---

Harden media uploads, OG image caching, and public entry paging:

- Re-encode GIF uploads through Sharp (stripping comments, XMP blocks, and trailing polyglot bytes), cap GIF frame count at 200, scale oversized GIF frames, and enforce the 5 MB image size limit inside `storePhoto()`.
- Restrict `next/image` `remotePatterns` to `/storage/v1/object/public/aaronism-images/**`.
- Add CDN `Cache-Control` headers (`public, s-maxage=3600, stale-while-revalidate=86400`) to published entry OG image responses while leaving 404 responses uncached.
- Page `fetchEntries()` in deterministic 1,000-row chunks so public feeds and `getEntryBySlug()` never silently truncate past PostgREST's 1,000-row cap.
