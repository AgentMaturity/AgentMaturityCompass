---
"agent-maturity-compass": minor
---

`amc agent-loop verify` reports when an input erased under a signed request is present again. It lists repeated erasures, keeps erasure findings visible alongside quarantined sessions, and warns when an erasure record lacks an independent monitor anchor. Restored inputs exit 3 even with `--accept-erasure`. Validation and full-ledger monitoring explain erasure-related gaps in the evidence.

The experimental request source types (sdk-api) can use the expected monitor fingerprint for missing spill inspection.
