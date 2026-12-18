---
'@aaronisms/db': patch
'@aaronisms/web': patch
'@aaronisms/scripts': patch
---

Harden database and moderation integrity: hide submission counts from `speaker_points`, add atomic `save_entry_as_admin` RPC with expected-status row locking, switch `consume_rate_limit` cleanup to probabilistic pruning, rate-limit and validate `confirmSignIn`, validate UUIDs across admin and speaker actions, and clean up staged moderation photos on error.
