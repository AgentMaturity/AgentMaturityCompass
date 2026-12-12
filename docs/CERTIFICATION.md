# Signed certificate bundles (`amc certify`)

An `.amccert` file is signed evidence of what a run recorded. It is not a certification or an independent assessment. A valid signature identifies the signer and proves integrity, not truth. The [G15 assessor and mark program](program/assessor-and-mark-program.md) is a draft for owner/legal approval; AMC does not issue public attestations or program marks.

A certificate bundle (`.amccert`) is a signed, offline-verifiable evidence package. Verification is portable only against keys the verifier pinned (`--pubkey`, `--expect-monitor`). It binds:
- diagnostic run outcomes,
- gate policy thresholds,
- ledger integrity proofs,
- selected assurance evidence and risk indices.

## Issue

```bash
amc certify \
  --agent <agentId> \
  --run <diagnosticRunId> \
  --policy .amc/agents/<agentId>/gatePolicy.json \
  --out ./agent.amccert
```

Issuance flow:
1. exports a verified evidence bundle for the run,
2. enforces gate policy thresholds,
3. embeds run/policy/keys/evidence artifacts,
4. signs `cert.json` with auditor key.

## Verify (Offline)

```bash
amc cert verify ./agent.amccert --pubkey <recorded-auditor.pub> --expect-monitor <recorded-monitor-sha256>
amc cert inspect ./agent.amccert
```

Verification checks:
- certificate signature,
- run hash + run seal signature,
- gate policy signature,
- ledger hash chain/signatures/blob hashes,
- the carried evidence database and blob digests that `cert.json` signs (`references.evidence`); only then is the carried ledger verified as of the signed issue time, and a certificate without them (issued by an earlier release) is verified at the real time,
- gate policy evaluation on bundled report/evidence.

## Revoke

```bash
amc cert revoke --reason "superseded" --cert ./agent.amccert --out ./agent.amcrevoke
amc cert verify-revocation ./agent.amcrevoke --pubkey <recorded-auditor.pub>
amc cert verify ./agent.amccert --revocation ./agent.amcrevoke --pubkey <recorded-auditor.pub> --expect-monitor <recorded-monitor-sha256>
```

Revocation files are signed with a key authorized for revocation and can be verified separately with the pinned signer key. These files concern evidence bundles, not a public registry's status or a mark licence.

## What a Cert Proves

- At issuance time, bundled evidence and signatures verified.
- Gate thresholds passed deterministically.
- Maturity and integrity values are tied to immutable evidence in the cert.

## What a Cert Does Not Prove

- It does not prove future behavior after issuance.
- It does not replace runtime monitoring/assurance.
- It does not prove key isolation unless deployment follows security guidance.
- It does not prove that the recorded statements are true, and it is not a compliance verdict.

## Trust-certificate PDF and JSON

`amc cert generate` emits a different artifact: a JSON trust-certificate envelope,
or a PDF with that JSON as a sidecar. A signed envelope binds a sealed run and
ledger information. Verify the JSON with an independently pinned artifact-seal
key; the key embedded in the file is not its own authority. An unsigned preview
is not verifier-ready.

The optional badge summarizes local data. The optional URL strings are derived
from the specified base URL; AMC does not publish a record at those URLs. None
of the PDF, JSON, badge, or URLs is proof of independent assessment or grants
permission to use a program mark.
