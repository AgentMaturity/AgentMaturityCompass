---
"agent-maturity-compass": minor
---

Two new model-facing tools read retained output, under the same gates as `session.spill_read` (only objects the current session committed, never a file checkpoint, content inside AMC's fence) and, like it, denied until the signed tools policy lists them. `session.spill_inspect {locator}` returns the object's bytes, sha256, kind (json, jsonl or text), line count, first line (cut at 400 characters) and up to 64 top-level keys of a JSON object. `session.spill_query {locator, op, ...}` returns the first or last lines (`head`, `tail`), up to 200 numbered lines matching a regular expression (`grep`, run in the search worker with a 2-second deadline), or one JSON value by a path of `$`, `.name` and `[n]` (`json`), cut at `maxBytes` (at most 16,384). Both refuse an object over 8 MiB before decrypting it.
