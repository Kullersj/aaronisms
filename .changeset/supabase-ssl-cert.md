---
'@aaronisms/db': patch
---

Add the Supabase Root 2021 CA certificate (`packages/db/certs/prod-ca-2021.crt`) and enforce `PGSSLMODE=verify-full` in the daily database backup workflow and documented `psql` restore command.
