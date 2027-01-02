# Trusted time (RFC 3161)

AMC keeps two kinds of time apart.

- **Claimed time** is whatever the writer recorded: an event's `ts`, a certificate's `issuedTs`, a signature's `signedTs`. AMC stores it as written and never overwrites it, but a writer can backdate or postdate it, so it proves nothing on its own.
- **Attested time** comes from an RFC 3161 timestamp token: a timestamp authority (TSA) signed a SHA-256 digest together with its `genTime`. AMC counts a token only when it verifies offline against a TSA anchor the operator pinned in a signed trust list.

A token proves that **this hash existed by `genTime`**. It does not prove that the content is true, that it was written at the claimed time, or who wrote it (the artifact's own signatures and issuer admission answer that).

## Configure

1. Pin the TSA in your trust list ([TRUST_LIST.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/TRUST_LIST.md)) under `timestampAuthorities`:

   ```json
   "timestampAuthorities": [
     { "anchorId": "acme-tsa-root", "name": "Acme TSA root", "rootCertificatePem": "-----BEGIN CERTIFICATE-----\n...", "policyOids": ["1.2.3.4.1"] }
   ]
   ```

   `rootCertificatePem` can be the TSA's root, an intermediate or the TSA certificate itself. `policyOids` is optional.

2. Name the TSAs in `.amc/amc.config.yaml`:

   ```yaml
   time:
     tsa:
       - name: acme
         url: https://tsa.example.com/
         anchorIds: [acme-tsa-root]
         # reqPolicy: 1.2.3.4.1
     required: false          # true: checkpoints and certificate issuance fail without a verified token
     toleranceMinutes: 5
     checkpoint:
       everyEvents: 1000
       everyMinutes: 15
   ```

Without `time.tsa`, nothing changes: no request is made and no checkpoint is written. AMC never contacts a TSA you did not configure, and its tests never contact one at all. Public TSAs have rate limits and terms of use; choose TSAs by policy.

## Requests

For each configured TSA, in order, AMC sends one DER `TimeStampReq` (version 1, SHA-256 message imprint, a random 64-bit nonce, `certReq: true`, optional `reqPolicy`) as an HTTP(S) POST with `Content-Type: application/timestamp-query` (RFC 3161 §3.4). It accepts only an HTTP 200 reply with `Content-Type: application/timestamp-reply`, refuses redirects, stops after 10 seconds and refuses replies over 64 KiB. The first reply whose token verifies (imprint, nonce, requested policy, a pinned anchor named in `anchorIds`, and no known revocation at the token time) wins; otherwise AMC tries the next TSA.

The destination goes through the same egress decision as the gateway and the shell proxy (`decideEgress`): a TSA host name must resolve only to public addresses, and AMC connects to the address it checked. A non-public address (loopback, private, link-local, metadata) is reachable only when the URL names that exact IP literal. A URL with credentials is refused.

## Verification

The verifier (`verifyTimestampToken`) works offline, on Node's built-in crypto, and refuses:

| Code | When |
|---|---|
| `TST_MALFORMED` | not DER, truncated, over 64 KiB, not CMS SignedData carrying `id-ct-TSTInfo`, or not exactly one signer |
| `TST_STATUS_REJECTED` | the reply's status is not `granted` or `grantedWithMods` |
| `TST_IMPRINT_MISMATCH` | the imprint is not the expected SHA-256 digest |
| `TST_NONCE_MISMATCH` | the nonce differs from the request's |
| `TST_SIGNATURE_INVALID` | the CMS signature, `content-type` or `message-digest` attribute fails, no signing-certificate (RFC 2634) or signing-certificate-v2 (RFC 5816) attribute binds the signer, or the algorithm is not accepted (SHA-1 signatures are refused) |
| `TST_UNTRUSTED_TSA` | no path from the signer to a pinned anchor, or the policy is not one the anchor allows |
| `TST_EKU_MISSING` | the TSA certificate's extended key usage is not exactly one critical `id-kp-timeStamping` |
| `TST_CERT_EXPIRED_AT_GENTIME` | `genTime` lies outside a validity period on the path |

Path checks cover issuer signatures, the CA flag and validity at `genTime`. Name and policy constraints are not checked. Long-term validation with archived OCSP responses, and eIDAS qualified timestamps, are out of scope.

## TSA certificate revocation (offline)

AMC never fetches revocation data. The operator signs it into the trust list that pins the TSA, as a `timestampRevocations` block next to `timestampAuthorities`:

```json
"timestampRevocations": {
  "issuedAt": "2026-11-25T00:00:00Z",
  "nextUpdate": "2026-12-02T00:00:00Z",
  "certificates": [
    { "certSha256": "<sha256 of the certificate DER>", "revokedAt": "2026-11-20T09:00:00Z", "revocationReason": "key-compromise" }
  ]
}
```

`issuedAt` says as of when the list of revoked certificates is complete, `nextUpdate` when the block goes stale. A certificate is named by the SHA-256 of its DER, the same value a verified token reports as `tsa.certSha256`; any certificate on the token's path (the TSA certificate, an intermediate or the pinned anchor) can be named. Edit the list, then sign it again as usual ([TRUST_LIST.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/TRUST_LIST.md)); `scripts/trust-list.mjs` has no subcommand for this block.

The verifier checks every certificate on the path from the TSA certificate to the pinned anchor and gives one of three outcomes. "The token time" below is `genTime` plus the token's stated accuracy.

| Outcome | When | `amc cert verify` |
|---|---|---|
| not revoked | the list that pins the matched anchor carries a block that is current at the verification time and was issued at or after the token time, and no loaded list names a certificate on the path revoked at or before the token time | exit 0; `time.attested.revocationChecked: true`, `tsaRevocation.status: "not-revoked"` |
| revoked before the token time | any loaded list names a certificate on the path with `revokedAt` at or before the token time, even in a stale block | exit 1; integrity error `timestamp TST_TSA_REVOKED: ...`, `tsaRevocation.status: "revoked-before-token"` |
| not checked | the pinning list's block is stale, issued in the future, or issued before the token time | exit 3; `status: "tsa-revocation-not-checked"`, `ok: false`, the headline says INCOMPLETE and names the reason |

A certificate revoked after the token time does not invalidate the token. The verdict says so in a warning ("was revoked at ..., after the token time; this does not invalidate the token"), and the token still counts. This is the rule for every revocation reason, `key-compromise` included: a block cannot say that a key was compromised before the date it gives as `revokedAt`, so set `revokedAt` to the earliest time the key may have been compromised.

Limits, stated plainly:

- When the list that pins the anchor carries no `timestampRevocations` block at all, nothing changes from before: the token counts, `revocationChecked` is false, `tsaRevocation.status` is `not-checked` and a warning says why, and the exit code stays what it was (rule: nothing that verified before stops verifying silently). Add a block, even one with an empty `certificates` list, to make a stale or too-old block exit 3.
- Only a block in the list that pins the matched anchor can show a certificate not revoked. A revocation in any loaded list counts.
- There is no acceptance flag: exit 3 means "renew the revocation data", and `amc cert verify` has no accept flag of its own.
- Because the block must be issued at or after the token time, a token newer than the block reads as not checked until the operator signs a newer block.
- Checkpoint and certificate writers refuse replies with a known revocation, even from a stale block, and try the next configured TSA. A block that does not cover the new token time does not prevent acquisition by itself; certificate verification still exits 3 when a required revocation check is incomplete.
- X.509 CRLs and OCSP responses are not read. AMC's DER reader (`src/time/der.ts`) reads TLVs only, and CRL handling (issuer matching, partitioned and indirect CRLs, delta CRLs, critical extensions) would be a new parser on a trust path. Convert a CRL to a block by hand and sign it.
- Exit 3 applies to `amc cert verify`, the only verify command with three outcomes for a timestamp. The Rekor v2 anchor check and ledger checkpoint windows (when they are given a trust context) refuse a token revoked before its time; a not-checked outcome there changes nothing, and the anchor detail says whether revocation was checked.

## Ledger checkpoints

A checkpoint (`amc.ledger-checkpoint`, version 1) commits to the ledger head (`headEventHash`, `eventCount`), the transparency root (with the tree it uses, `amc-legacy-v1` or `rfc9162-sha256`) and the previous checkpoint's SHA-256, and records its own `claimedAt`. AMC verifies the ledger up to the head, the transparency root and the earlier checkpoints first, then signs the checkpoint with the monitor (`ledger-row`) key and writes `.amc/time/checkpoints/<sequence>.json`. The token over the checkpoint's canonical SHA-256 is stored next to it as `<sequence>.tsr`, and a `time/checkpoint` ledger event records the checkpoint and token digests.

- Every event the checkpoint covers existed by the token's `genTime`: an **upper bound**.
- Every event after the `time/checkpoint` event chains through the token's digest, so it was written after `genTime`: a **lower bound**.

An event between two timestamped checkpoints therefore gets `basis: "attested-window"`; one covered only from above gets `attested-upper-bound`; any other event stays `claimed`. A claimed time earlier than the window's start, or later than its end, by more than the token's accuracy plus `toleranceMinutes`, is reported as `BACKDATED_CLAIM` or `POSTDATED_CLAIM`. `ledgerTimeline` computes these windows offline from a verified ledger.

Ledger appends never wait on a TSA. The Studio scheduler writes a checkpoint every `everyEvents` events or `everyMinutes` minutes (whichever comes first, and only when new events exist) and retries checkpoints still waiting for a token; a checkpoint without a token stays pending. With `time.required: true`, writing a checkpoint fails when no TSA grants a verified token.

The verify commands compare the ledger with these checkpoints. They fail with exit code 1 when the ledger no longer holds the head of the newest checkpoint, when it holds another number of events up to that head, when it records a `time/checkpoint` event whose checkpoint file is gone, or when the checkpoint files do not verify. No further checkpoint is signed over such a ledger: the scheduler reports the refusal once and goes on writing evidence rows. `amc verify --repair --apply` with the archive action moves the checkpoints and the public log anchors into quarantine together with the ledger they describe, and the next checkpoint is sequence 1. A checkpoint is signed with the workspace's own key and kept in the workspace, so it is not an outside record: [What verify can show, and what it cannot](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/security/verify-limits.md).

## Certificates

When TSAs are configured, `amc certify` timestamps the SHA-256 of `cert.json`, embeds the token as `timestamps/<sha256>.tsr` and lists it under `timestamps` in `metadata/exportInfo.json`. With `time.required: true`, issuance fails without a verified token; otherwise the certificate is issued without one and the command prints why.

`amc cert verify` reports `time` in its verifier report: the certificate's `issuedTs` as `claimedAt`, and the attested time when the token verifies against a TSA anchor in the trust lists you pass (`basis: "attested-upper-bound"`). A token that is present but broken is an integrity failure. A token from a TSA you did not pin leaves the basis `claimed`, with a warning.

## Not yet covered

- Checkpoints at each session seal: sealing is synchronous today, so the Studio scheduler picks the new events up on its next tick.
- Timestamps on attestations other than `.amccert`, and attested time in issuer admission. Admission judges keys at the verification time and never on a claimed signing time (P1-06); passing an attested signing time to the shared rule (`src/trust/admissionRule.ts`) is the seam that would admit a signature proven earlier than a revocation.
- Surfacing per-event windows in `amc verify` output. Public anchoring of checkpoints in Rekor v2 is described in [PUBLIC_ANCHORING.md](PUBLIC_ANCHORING.md); SCITT is not covered.
