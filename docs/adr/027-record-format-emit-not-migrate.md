# 027. Export portable copies of signed receipts

Local preview, 13 December 2026.

Keep the ledger, native session seals, receipt versions and verification commands intact. Offer a [portable projection](../../spec/receipts/README.md) on explicit request. Use DSSE for individual signed receipt statements and a TRACE claim for the whole session. Keep the export key separate from the ledger monitor. Existing evidence remains usable if an external format changes.

Review [A2A proposal 2576](https://github.com/a2aproject/A2A/issues/2576) and the [TRACE specification](https://github.com/agentrust-io/trace-spec) each month, recording the revision and interoperability result. Revisit storage only after a stable profile covers the signed fields, receipt and session ordering, missing-record detection and recovery from retained evidence. Require two independent implementations to verify a representative corpus without a custom parser and a reversible transition that preserves every old verification result.

The [SCITT architecture](https://datatracker.ietf.org/doc/rfc9943/) now has an RFC. Evaluate a transparency service independently when a relying party requires a verifiable registration proof. That decision requires a disclosure, retention and cost review. This export performs no registration.
