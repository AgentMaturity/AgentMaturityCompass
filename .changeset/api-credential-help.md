---
"agent-maturity-compass": patch
---

`amc api routes` and `amc api docs` now name the sole credentials a protected `/api/v1` route accepts: a console session or the `x-amc-admin-token` header, whose value is in `.amc/studio/admin.token`. Some routes accept only a console session. They no longer point to a command that does not exist or to a Bearer token that no person holds, and the curl example uses a route that answers and reads the admin token header from standard input, so the token does not appear in the process list.

The local API key commands now explain that Studio does not accept these keys. The warning appears before a key is displayed and under the list heading. The commands still create, list and revoke keys in the local store, and `--json` output is unchanged.
