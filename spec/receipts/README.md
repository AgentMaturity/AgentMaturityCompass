# Portable session records

A local preview for sealed SQLite sessions. In a workspace with a usable artifact signing key, supply the monitor fingerprint obtained independently before recording. Choose a new output file.

```sh
amc session export "$session" --out portable.json --portable --expect-monitor "$pin" --json
```

Keep the original evidence. Use the existing sealed session bundle and `amc session verify-export` for native row verification. A portable file is a signed projection. It omits payload text and may disclose provider and model names, event count, recorded times and linkable digests. Review these before sharing.

## Check a file offline

Keep the signing fingerprint shown during export somewhere separate from the file. A recipient needs that value from the signer through an independent channel. Use the fingerprint for `$signer` below.

```sh
amc session verify-export portable.json --expect-artifact "$signer"
```

This checks the TRACE signature and profile, the signing key, each receipt statement and their order. A file with zero receipts still needs a valid TRACE signature. The JSON result shows `sourceVerified: false` and `eventCount: null` because the count in the outer file is unsigned. Read the session hash to distinguish two sessions from the same signer. Anyone with the signing key could issue a different signed record.

For a source check, obtain the original monitor fingerprint independently. Use the first command inside the original workspace, with its vault unlocked for encrypted records. Use the second with a separately supplied native session bundle that carries signed session envelopes and no separate receipt strings. That bundle can contain sensitive text. Keep it private.

```sh
amc session verify-export portable.json --expect-artifact "$signer" --expect-monitor "$pin" --source-session "$session" --json
amc session verify-export portable.json --expect-artifact "$signer" --expect-monitor "$pin" --source-bundle source.json --json
```

Both paths require distinct monitor and artifact signing keys. They check the session seal and event hashes, reconstruct the signed projection and compare the event count. A legacy seal without an authenticated position cannot establish closure. A provider-managed monitor needs its own fingerprint and the workspace must already trust the changed key. A successful source check shows `sourceVerified: true`. Use the workspace path for gateway receipt signatures. An unavailable or mismatched source fails the check. An agent cannot choose the source path through the portable file. Files must be regular JSON files, up to 32 MiB for a portable file or 64 MiB for a source bundle. The verifier does not independently authenticate the historical build, establish what happened before capture or consult a transparency service.

## What to check

The v1 container has kind `amc.portable-session`, an event count, an artifact key ID, an ordered `receipts` array and one `trace` object. Treat the container itself as untrusted. Get the exporter's artifact-seal public key through a separate channel. Its ID is the SHA-256 of the SPKI PEM bytes. A key carried by the file cannot establish trust. A valid signature establishes the signer and integrity of the signed bytes. It cannot establish a correct action, safe outcome or compliance.

1. Verify every [DSSE envelope](https://github.com/dsse-lf/dsse/blob/master/envelope.md) with the pinned key. Require payload type `application/vnd.in-toto+json` and [in-toto Statement v1](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md). The subject named `amc-receipt` commits to the exact UTF-8 receipt string without a trailing newline. Compare the digest to the original receipt.
2. Require predicate type `https://agentmaturity.co/attestations/receipt/v1`. Compare `version`, `kind`, `eventHash` and `bodySha256` against the original verified receipt. Check the zero-based index, the SHA-256 of the UTF-8 session ID in `session`, and the independently pinned monitor fingerprint in `monitor`. The exporter validates the receipt signature and row binding before signing. A native session with no separate receipt strings has an empty array.
3. Validate `trace` against the [TRACE v0.2 schema](https://github.com/agentrust-io/trace-spec/blob/e349f18f20b09e18fca9e6c64e2e3b3e5e989e66/schema/trace-claim.json). Verify the embedded base64url Ed25519 signature over [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) bytes of the claim without `signature`. Check the public JWK against the pin. For each DSSE payload, take the lower-case hex SHA-256 of its decoded bytes. The first reference digest covers the canonical JSON array of those hashes in order. Reject missing, reordered or extra statements.
4. To check completeness against the source, recompute `runtime.measurement` as `sha256:` plus the hash of the canonical JSON object `{session, monitor, events, statements}`. The first two fields are the digests above. The other two are the ordered arrays of all session event hashes and statement hashes. Compare the event count separately. Without independent source evidence, omissions before export can go undetected.

## TRACE profile

This [developer preview](https://github.com/agentrust-io/trace-spec/blob/e349f18f20b09e18fca9e6c64e2e3b3e5e989e66/spec/trace-v0.2.md) represents a historical log import. The subject is the exporter's public key. The timestamp is the last recorded event time in seconds. It cannot be used as a fresh challenge or proof of the time of signing. The software measurement commits to the source and statements. The build digest identifies the export module itself at SLSA level zero. Appraisal is absent. No hardware attestation or transparency receipt is asserted.

A single recorded model is named. Several models are labelled multiple. An absent model is marked unrecorded. Data classification is unclassified. Policy uses a declared digest from the signed session opening when available. Otherwise `amc-log-import-v1` describes only the export checks, with the digest of the canonical JSON below.

```json
{"includeContent":false,"profile":"amc-log-import-v1","require":["pinned-monitor","sealed-session","bound-receipts"]}
```

## How the terms correspond

[SCITT architecture, RFC 9943](https://datatracker.ietf.org/doc/rfc9943/) and [COSE receipts, RFC 9942](https://datatracker.ietf.org/doc/rfc9942/) use the term receipt for evidence of registration by a transparency service. AMC's action receipt describes a recorded operation. The exporter's artifact key plays the issuer role and the receipt digest identifies the subject. The signed in-toto statement is an application attestation. Registration, a transparency service's signed proof and a relying party's independent verification of that proof remain separate steps. An AMC DSSE envelope alone does not implement those steps.

The [Agent Evidence Levels draft](https://pipelab.org/learn/agent-evidence-levels/) asks which omissions or independent confirmations a verifier can detect. [AMC tiers](../../docs/EVIDENCE_TRUST.md) describe where a record came from. Evaluate both separately. No tier earns an AEL by itself.

| AMC tier | Evidence to check for the draft |
| --- | --- |
| SELF_REPORTED | An assertion alone earns no level. For AEL-0 check authorship and order of the records themselves. |
| OBSERVED | For AEL-0 check signatures and ordering. For AEL-1 additionally demonstrate missing entries and a truncated tail are detectable. |
| OBSERVED_HARDENED | Check the preceding properties, then test omission across domains for AEL-2 and independent anchoring for AEL-3. Local hardening alone proves neither. |
| ATTESTED | Check the attester's authority and all prior properties. AEL-4 additionally needs confirmation of the particular operation from its counterparty. |

On 15 December 2026 the [A2A task evidence proposal](https://github.com/a2aproject/A2A/issues/2576) remained open. The TRACE default branch still carried the pinned v0.2 schema (Git blob `0de908b2622192dc3bea835090f763b1b61a65a2`). The AEL comparison uses draft v0.1. [Format decision and review triggers](../../docs/adr/027-record-format-emit-not-migrate.md).
