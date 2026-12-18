---
'@aaronisms/db': patch
'@aaronisms/web': patch
---

Add baseline HTTP security headers (CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy`), with `Referrer-Policy: no-referrer` on token-bearing moderation and sign-in routes.
