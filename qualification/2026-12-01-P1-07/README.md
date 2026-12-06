# P1-07 / G5: cumulative diagnostic reachability

Baseline: `380e4bcdca03a1eb8d44d9f2d158db24ebeca64e`. Candidate: `rtd/g5-reachable-diagnostic-gates`, methodology `2026.12.01-r228`. This is branch qualification, not merged closure evidence.

## Before and after

The unchanged `higherGateReachability.test.ts` regression was red when run on the baseline: all six assertions (both banks × L3/L4/L5) failed with `expected false to be true`. The default and lifecycle banks had no evaluated gate at L3–L5. It passes on the candidate. The affected local Vitest run reported `18 passed (18)` files and `103 passed (103)` tests.

| Bank | L1 reachable | L2 reachable | Each of L3–L5 reachable (before → after) | Each of L3–L5 unsupported after |
|---|---:|---:|---:|---:|
| Default (244) | 244 | 4 | 0 → 1 | 243 |
| Lifecycle (264) | 264 | 4 | 0 → 1 | 263 |

No gate was categorized as capped. [Per-question table](reachability.md) lists every unsupported gate in both banks. Regenerate from the repository root with `node scripts/check-gate-reachability.mjs --per-question`. Reachable denotes a supported evaluation path, not a score awarded without evidence.

The local runner fixture in `tests/diagnostic/higherGateEvidence.test.ts` drives governed allowed and denied native reads and an unoffered tool refusal over ten sealed sessions and ten days. The monitor is pinned; the checkpoint, timestamp token, inclusion proof and reviewer/issuer signatures are verified. The runner scores L3 with native evidence alone, L4 after adding signed sampling, and L5 after adding the scoped independent result. Replacing the accepted issuer sequence with a lower signed sequence reduces the score to L4; corrupting the checkpoint link while retaining the scoped attestation reduces it to L3. The TSA is loopback-only and the log proof is a local test fixture; nothing is submitted to a public service.

Other negative and evidence-mutation tests cover:

- L3: missing refusals and mutations to step, schema digest, synthetic bit and effective trust. Generic allowed and denied receipts contribute at L2 only.
- L4: wrong reviewer, changed range, missing referenced row, mismatched question/subject/window, future sample relative to evaluation time, and edited receipt rows.
- L5: workspace-owned or unpinned issuer, wrong signing purpose, expiration, superseded sequence, excluded control, wrong tenant and missing evidence. The cumulative evaluation test also checks that the L5 provider is not invoked to bypass a failed L4.

## Provider contracts

- **L3** — the native runtime emits distinct `NATIVE_STEP_TOOL_ADMITTED` and `NATIVE_STEP_TOOL_REFUSED` rows. The evidence map admits them for AMC-5.29 only when observed and bound to the native session envelope, owner turn/step, call and tool, offered/refused state, and the SHA-256 digest of that step's offered schema. Ordinary allowed/denied rows are unchanged.
- **L4 (G12/G1)** — `DiagnosticSamplingProvider.read()` returns the `DiagnosticSamplingAttestation` and `PosthocAuditSamplingReceipt` or null; the local default reads `.amc/diagnostic-sampling.json`. The signed attestation binds workspace, subject, AMC-5.29, window, receipt hash and the digest of the verified checkpoint plus ordered ledger event ID/hash pairs. The reviewer public key comes from signed `diagnosticHigherGates.reviewerPublicKey` configuration, not the attestation. A diagnostic checks the existing checkpoint and anchor verifiers, scope and evidence references, reviewer signature and `verifyPosthocAuditSamplingReceipt`. G12/G1 can replace the sampling input without replacing checkpoint, time or trust verification.
- **L5 (G15)** — `DiagnosticScopeProvider.read()` supplies trusted authority, including tenant/deployment ID and digest, subject, snapshot digest, profile ID and version, window, pinned issuer key IDs, and trust roots. The local default reads signed `diagnosticHigherGates` workspace configuration. `DiagnosticRegistryProvider.read()` supplies the scoped v2 attestation, signed trust lists, and digest-indexed base64 evidence; the default reads `.amc/diagnostic-attestation.json`. The verifier checks for `independent-attestation` purpose and a complete, passing result covering AMC-5.29; workspace keys are not independent. `DiagnosticSequenceWatermark.accept(key, sequence, digest, verify)` serializes verification against the highest sequence for tenant/workspace/subject/issuer, stores a higher sequence only on success, and rejects lower sequences or different content at the same sequence. The default writes `.amc/diagnostic-higher-gate-sequences.json` under a workspace-local lock. G15 can replace scope, registry input and watermark providers; these inputs do not create a registry.

The provider seams are inputs to `loadHigherGateEvidence`; normal diagnostic runs use the local providers. This receipt does not qualify production time, transparency, reviewer or registry services. G5 remains open until merged evidence is recorded; other questions retain their recorded unsupported status.
