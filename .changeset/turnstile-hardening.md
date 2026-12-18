---
'@aaronisms/web': patch
---

Verify the Turnstile response hostname against `SITE_URL` and reject Turnstile test keys and SMTP transport in non-Vercel production environments.
