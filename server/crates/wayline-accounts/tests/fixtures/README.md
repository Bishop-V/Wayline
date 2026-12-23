# Test files

`node-accounts.db` is an accounts file made by the Node accounts service (`scripts/accounts.mjs`), so the tests can check that this module reads such a file unchanged. It holds:

- account 1, username `Carmen`, password `long enough password`, made 12 December 2026 at 09:30:00.250 UTC;
- account 2, an OpenStreetMap-only account linked to OpenStreetMap user 303, named `Cleo`;
- a session for account 1 whose cookie is `fixture-session-token-made-by-the-node-tool`, ending in 2100.

None of it is real. To make it again, check out `scripts/accounts.mjs` from the history before it was removed, open the file with its `openAccountStore`, insert the rows above (the password with `hashPassword`, the session as the SHA-256 of the cookie in hex), then run `PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;` so it is one file.
