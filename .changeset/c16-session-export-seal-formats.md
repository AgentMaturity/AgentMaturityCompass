---
"agent-maturity-compass": patch
---

Write versioned, session-bound seals in SQLite, JSONL, and PostgreSQL. Existing exports with valid legacy nonempty
seals stay readable and report weaker integrity. An older verifier can print `SIGNATURE_INVALID` for a bundle with
a newer seal format. Use an updated verifier to check that bundle.

SQLite and JSONL record a local checkpoint on the first new-format seal. With that checkpoint, workspace
verification and session readers refuse legacy seals from sessions with authenticated events at or after the mark.
Legacy seals before the mark and on machines with no mark remain accepted and appear in verification output. Use
`--require-seal-check` when verification must have a local checkpoint and authenticate that any accepted legacy seal
predates it.

After upgrading, JSONL verification flags older sealed sessions that have no events. Review them with
`amc session verify --orphans`. Workspace owners can acknowledge an eligible finding with
`amc session verify --quarantine SESSION_ID` while leaving the original evidence and its failed verification intact.
Quarantining the new legacy-empty finding is forward-only. Older AMC releases cannot read a journal containing
that reason. Current releases authenticate the journal but ignore and report a disposition with an unrecognized
reason.

Workspace history and subject searches can read past eligible findings with a current quarantine. Subject request
reviews record the omitted content. sdk-api: `SessionEventHistory.verification` lists any quarantined sessions
it omitted.
