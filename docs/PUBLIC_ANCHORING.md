# Public anchoring (Rekor v2)

AMC's transparency log is local and signed with the workspace's own keys, so on its own it cannot show that history was not rewritten and re-signed. Public anchoring (P1-26) records a digest of a signed transparency checkpoint in an independent, append-only public log, Sigstore Rekor v2. A third party can then check offline that an entry existed in a tree the log recorded, and that the tree you show them extends it.

An anchor is evidence that a checkpoint digest was recorded in a public log you and the verifier trust. It does not show that the logged evidence is true, complete or compliant.

## What goes public

Only this, per anchor, as one `hashedrekord` v0.0.2 entry:

- the SHA-256 of an AMC checkpoint note;
- a P-256 public key generated for that one submission, and its signature over the note.

The note itself, the workspace ID, entry contents, tenant names and every other identifier stay in the workspace. The one-time key means entries cannot be linked to each other or to your workspace keys through the log. Rekor v2's `hashedrekord` accepts only prehashing signature schemes (ECDSA, RSA, Ed25519ph), and Node has no Ed25519ph, which is the other reason AMC does not submit with the workspace's Ed25519 keys.

Entries in a public log are permanent and public. Read the log operator's terms of use before you configure one; a public instance may rate-limit or restrict use, and AMC never contacts a log you did not configure. Each anchor is one request and one permanent entry, so `anchorEvery: daily` (the default) keeps the footprint small.

## What is anchored

A ledger checkpoint (P1-25, [TRUSTED_TIME.md](TRUSTED_TIME.md)) whose transparency tree is `rfc9162-sha256` ([TRANSPARENCY_MERKLE.md](TRANSPARENCY_MERKLE.md); migrate a legacy log first) becomes a C2SP checkpoint (c2sp.org/tlog-checkpoint) in a C2SP signed note (c2sp.org/signed-note):

```
amc-transparency/<workspaceId>
<transparency tree size>
<base64 RFC 9162 root>
amc-ledger-checkpoint <sequence> <ledger checkpoint sha256>

— amc-transparency/<workspaceId> <base64(key ID || Ed25519 signature)>
```

The extension line binds the note to the monitor-signed ledger checkpoint, which commits to the ledger head. The note is signed with the auditor key, the key that signs Merkle roots (`artifact-seal`). When the trust config requires the notary for `MERKLE_ROOT`, AMC does not sign notes with the vault key and anchoring stops with an error, because the notary signs digests, not notes.

Notes and receipts are stored as `.amc/transparency/anchors/<sequence>.note` and `.amc/transparency/anchors/<sequence>.<anchor name>.json`.

## Configure

1. Pin the log in your signed trust list ([TRUST_LIST.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/TRUST_LIST.md)) under `transparencyLogs`, with the shard's checkpoint origin and public key:

   ```json
   "transparencyLogs": [
     { "logId": "rekor-v2-shard", "name": "Rekor v2 shard", "origin": "<shard origin>", "publicKeyPem": "-----BEGIN PUBLIC KEY-----\n..." }
   ]
   ```

   Take the origin (the shard's host name, which is also its signed-note key name) and the public key from the `tlogs` entry for the Rekor v2 shard in Sigstore's trusted root (`trusted_root.json`, distributed through Sigstore's TUF repository), and convert the DER key to PEM. Sigstore rotates shards and keys through TUF: when it publishes a new shard, add it as a new entry and re-sign the list; keep the old entry while old anchors must still verify.

2. Pin a TSA (`timestampAuthorities`) and configure `time.tsa` ([TRUSTED_TIME.md](TRUSTED_TIME.md)). Rekor v2 records no time, so every anchor carries an RFC 3161 token over the note's digest, and anchoring needs a TSA.

3. Name the log in `.amc/amc.config.yaml`:

   ```yaml
   transparency:
     anchorEvery: daily        # or: checkpoint
     anchors:
       - name: rekor           # used in file names: [a-z0-9][a-z0-9._-]*
         backend: rekor-v2
         url: https://<rekor v2 shard>/
         logIds: [rekor-v2-shard]
   ```

The Studio scheduler then anchors the newest ledger checkpoint after its checkpoint step: on every new checkpoint with `checkpoint`, at most once per 24 hours per log with `daily`. For each anchor it signs the note, fetches an RFC 3161 token over the note's SHA-256 first (so it never submits an entry it cannot complete), then POSTs `/api/v2/log/entries` and stores the reply verbatim. The request goes through the same egress decision as TSA requests (`decideEgress`: the host must resolve only to public addresses, AMC connects to the address it checked, a non-public address only when the URL names that exact IP literal), refuses redirects and credentials in the URL, accepts only HTTP 201 `application/json`, stops after 30 seconds (Rekor answers once a checkpoint covers the entry) and caps the reply at 64 KiB. Failures are returned to the scheduler and retried on a later checkpoint; nothing is anchored silently or reported as anchored without verification.

## Verify

Everything verifies offline from recorded data, against the verifier's own trust: logs in `transparencyLogs` and TSAs in `timestampAuthorities` of signed trust lists. A key or certificate a log reply carries never counts.

For a receipt, AMC checks that:

1. the receipt names the note's SHA-256;
2. the reply's entry body is canonical JSON for a `hashedrekord` v0.0.2 entry whose `SHA2_256` digest is that SHA-256;
3. the reply's log checkpoint is a C2SP note with a valid signature under a pinned log key whose `origin` is the note's first line (Ed25519 or ECDSA P-256/P-384/P-521 checkpoint keys);
4. the RFC 9162 inclusion proof from the entry's leaf (`SHA-256(0x00 || body)`) at its log index resolves to that signed checkpoint's root and size;
5. the RFC 3161 token over the note's SHA-256 verifies against a pinned TSA.

`amc transparency merkle verify-proof` reports the result in `anchoring.public` of its verifier report:

| `status` | When |
|---|---|
| `anchored` | the bundle's note is signed by an auditor key you admit for `artifact-seal`, the signed root extends the anchored tree (RFC 9162 consistency proof), the receipt verifies as above, and the entry lies inside the anchored tree. `backend` and `logIndex` say where. |
| `not-anchored` | the bundle carries no anchor, the log or the TSA is not pinned, the receipt has no token, or the entry is newer than the anchored tree. |
| `invalid` | any check against pinned trust fails. This is also an integrity error, so the report is not trusted. |

A verifier with only the proof bundle and its pinned keys can repeat all of this with standard RFC 9162 and C2SP tooling.

To verify a bundle on a separate machine without the producer workspace or a network connection, bring an auditor
public key and signed trust list obtained independently of the bundle. Pin the trust-list root out of band:

```sh
amc transparency merkle verify-proof proof.amcproof --json \
  --pubkey auditor.pub --trust-list operator-trust.json --trust-root "$ROOT_KEY_ID"
```

Check `report.anchoring.public.status` for `anchored`; exit 0 by itself does not establish public coverage.
A valid proof can be `not-anchored`, including when its entry is newer than the newest tree with a valid receipt.
An invalid anchor causes an integrity failure and exit 1. The loopback qualification uses fixture keys and proves
this flow without making a permanent log entry; it does not establish trust in a live log.

## Anchor state in verify, score and init

`amc verify all`, the score summaries (the full-score summary, `amc run` and `amc quickscore --auto`), the executive summary (`amc report --executive`) and the Markdown report written with each score run print a line that says whether this workspace has a public log anchor. They read the newest stored receipt offline, against the trust that command uses (the AMC home trust list, or `--trust-list` on verify), check that its note matches a checkpoint in the verified ledger checkpoint chain, and verify the receipt as above. Nothing is sent and nothing is written to the workspace. When the command loads the AMC home trust list, it records that list's anti-rollback marks in AMC home, as every command that loads that trust does. The line always starts with "Public log anchor", which keeps it apart from the trust root's UNANCHORED (an unpinned monitor key).

| Line | Meaning | `verify all` check `public-anchor` |
|---|---|---|
| `Public log anchor: verified, covers checkpoint N in <log>` | the newest receipt verifies and the ledger still holds the head of checkpoint N; N is the ledger checkpoint it covers and `<log>` the anchor name in `transparency.anchors` | `PASS` |
| `Public log anchor: none (unanchored): no public log is configured ...` | `transparency.anchors` is empty and no receipt is stored | `NOT_CONFIGURED` |
| `Public log anchor: none (unanchored): a public log is configured (...), and no checkpoint has been anchored yet` | anchors are configured and the scheduler has not stored a receipt yet | `WARN` |
| `Public log anchor: not verified (unanchored): ...` | a receipt exists, and the verifier reports it `not-anchored` under this trust (its log or TSA is not pinned, or it has no token), or it is stored under a name that `transparency.anchors` does not hold | `WARN` |
| `Public log anchor: INVALID (<reason>)` | a stored anchor fails a check against pinned trust, its note does not match a verified checkpoint, the receipt verifies and the ledger no longer holds the head of the anchored checkpoint (`the ledger no longer holds the head of anchored checkpoint N`), it or the trust it is checked against cannot be read, or the transparency configuration in `.amc/amc.config.yaml` does not parse (even with no anchor stored) | `FAIL` |

`amc evidence verify` runs the same `public-anchor` check; its text output lists the check status only, and its JSON output carries the line in the check's details. The check is never critical. An unanchored workspace keeps the headline and exit code it had before the check existed; an invalid anchor makes the headline `FAIL` and the exit code 1, as other stored evidence that does not verify does. The anchor covers the checkpoint it names, not later evidence. On a machine that holds no head record for the workspace (an auditor, CI, a restored AMC home), the verify commands say so in one sentence when the workspace has a signed checkpoint: `Evidence end: the newest public log anchor this workspace holds covers signed ledger checkpoint N in <log>, up to event K of T. ... The evidence end remains unproven.` K is where the ledger holds the checkpoint's head and T the number of events it holds now. The receipts available to AMC do not cover events after K. Without a verified anchor the sentence says that the checkpoint is signed with the workspace's own key and kept in the workspace, so it is not an outside record. Where this machine's head record is checked, its own wording stays and no such sentence is added. `verify all` and `evidence verify` carry the sentence in `checkpointNotes` of their JSON output, and in the `public-anchor` details when the anchor verifies. "The newest public log anchor this workspace holds" is meant literally: verify works offline, so a newer anchor whose files were removed cannot be seen. [What verify can show, and what it cannot](security/verify-limits.md) lists the cases verify does not detect. The score's JSON output (`amc --json`) carries the same state in `publicLogAnchor`, outside the signed report. The Markdown report is an unsigned file that can be forwarded and edited, so its line names who checked and how to check again: `- Public log anchor, checked by this workspace when this report was written (run amc verify all for the state now): <state>`, where `<state>` is the text after "Public log anchor: " in the table above. It is this workspace's own check, made when the report was written, and not a statement anyone else signed; run `amc verify all` for the state now. A report rendered again later (`amc report`, Studio) does not carry the line. An evidence bundle copies the written Markdown report without that line, so nothing the bundle signs (and no certificate built from the bundle) states an anchor.

`amc init` prints one line while no log is configured, pointing here. It makes no network call and asks nothing: anchoring stays an explicit choice, because a digest leaves the machine and the entry is permanent. The decision is recorded in [ADR 026](adr/026-public-log-anchoring-dependency.md).

## Not covered

- SCITT. RFC 9943 and RFC 9942 leave the leaf construction of a registered statement to each transparency service, so an offline receipt verifier needs a service profile. The backend waits for a chosen service.
- Recorded fixtures from the public Rekor v2 log: submitting a test entry creates a permanent public record and needs the maintainer's written approval.
- Consistency between successive Rekor checkpoints (log monitoring and witnessing) and anchors embedded in passports, certificates and session proofs.
- Anchoring at each session seal: the scheduler anchors checkpoints, which it writes on its own schedule.
