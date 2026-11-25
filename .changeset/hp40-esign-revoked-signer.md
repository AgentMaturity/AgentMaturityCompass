---
"agent-maturity-compass": patch
---

Electronic signatures: a signed approval decision is now refused (`ESIGN_REQUIRED`, nothing written) when the signer was revoked, renamed or lost a role between the password check and the decision write. The signature row left behind is reported by `amc esign verify` as an orphan and counts toward nothing.
