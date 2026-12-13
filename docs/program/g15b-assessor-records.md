# G15b assessor record boundary

This slice supplies issuer and verifier functions, not a public registry or an
approved assessor program. No fixture, workspace self-assessment or
`.amccert` evidence bundle is an independent finding. G15 remains open.

- `assessorRegistryV1Schema` validates a private, operator-controlled snapshot
  of v1 assessor records, scope grants and suspended/revoked attestation
  digests. Issuance and verification both take this state separately from the
  v2 scoped attestation. The operator must control its delivery, freshness and
  updates; this slice does not authenticate a registry file or prevent the
  caller from replaying an older, unexpired snapshot.
- Supply pinned trust with `loadTrustContext` and operator-pinned roots. The
  current program trust list must pin the assessor ID and the same issuer
  fingerprint solely for `independent-attestation`. Workspace-self trust,
  explicit-key overrides, known workspace keys, and assessors belonging to
  either the evidence producer or the assessed organization are ineligible.
  The operator is responsible for authenticating those identities and
  inventorying the workspace keys in the grant.
- `issueAssessorAttestation` requires an explicit external provider ref. It
  refuses no-sign mode, unavailable providers, exportable keys and the
  workspace file/vault provider. Authority is re-read after provider awaits;
  no record is returned if authority changed to a refusal in flight.
- The v2 signature commits to the whole scope and findings digest. Supply the
  exact expected scope, the known minimum subject sequence and independently
  provenance-checked evidence bytes. This slice recomputes the covered
  findings over digest-checked action receipts and refuses missing,
  out-of-scope or incomplete evidence. A result reports the date of its held
  authority (`validAsOf`), not proof that a live registry considers it current
  or that the assessed organization can use a mark. The standalone verifier
  checks the portable v2 record, not the private assessor lifecycle state.

Run the synthetic local AWS KMS emulation: `pnpm exec tsx scripts/demo-assessor-attestation.mts`.
It does not contact a cloud provider or qualify production hardware.
