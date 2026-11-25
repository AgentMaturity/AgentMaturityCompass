---
"agent-maturity-compass": patch
---

Electronic signatures: a signed approval decision is now refused (`ESIGN_REQUIRED`, nothing written) when the signer was revoked, renamed or lost a role between the password check and the decision write. The signature row left behind is reported by `amc esign verify` as an orphan and counts toward nothing.

`amc esign verify --all`, the esign manifest and the `amc verify` signature row now include the default agent's approval requests, and report a signature row that no longer reads as `unreadable-signature` (invalid, exit 1) instead of leaving it out.
