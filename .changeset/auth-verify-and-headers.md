---
'@aaronisms/web': patch
---

Rate-limit and validate `/auth/callback` authorization codes with `SITE_URL`-anchored redirects, enforce pre-Turnstile submission attempt throttling with leaderboard attribution disclosure on the submit form, and emit `Strict-Transport-Security` in production.
