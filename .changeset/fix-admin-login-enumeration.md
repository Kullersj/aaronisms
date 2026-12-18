---
'@aaronisms/web': patch
---

Eliminate moderator email enumeration oracle on `/admin/login` by returning a uniform confirmation message for all post-rate-limit outcomes and enforcing a minimum response duration floor.
