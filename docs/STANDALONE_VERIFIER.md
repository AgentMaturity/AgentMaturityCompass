# Standalone verifier (`amc-verify`)

`amc-verify` works offline without an AMC installation, workspace or vault. The `verify` command reads the bytes of
one record plus trust that you supply (signed trust lists and the root keys you pinned) and reports six separate
results. It never trusts a key, authority or anchor that is named only inside the record it checks, and it has no flag
that admits an unpinned issuer.

A signature shows who wrote a record and that it is unchanged, not that what it says is true. `amc-verify` tells you
whether a pinned issuer signed the record, whether it is about what you are checking, whether it is current, whether the
evidence it depends on is present and consistent, and whether its declared result follows from that evidence under the
rules below. It does not re-run a control or check a claim against the world.

Status: the package is `agent-maturity-compass-verifier` in `packages/verifier` (unscoped, like the main package),
marked private. It is not published; publishing is Sid's. Interoperability is not claimed until an independently built verifier
(P3-03) passes the fixtures in `spec/fixtures/v1/`.

## Install and run

Node 20 or later. The package has no dependencies; its source imports only `node:` built-ins, its own modules and the
shared admission rule `src/trust/admissionRule.ts`, which it compiles in and which imports only `node:` built-ins
(`npm run check:architecture-boundaries` enforces both).

```bash
npm run build:verifier                         # tsc -p packages/verifier/tsconfig.json
cd packages/verifier && npm pack                                  # agent-maturity-compass-verifier-0.1.0.tgz
npm install --offline ./agent-maturity-compass-verifier-0.1.0.tgz # in any directory; nothing else is fetched
```

```bash
amc-verify verify attestation.json \
  --trust-list acme-trust-list.json --trust-root <root key sha256> \
  --as-of 2026-10-01T00:00:00Z \
  --expect-tenant tenant-a --expect-deployment payments-prod --expect-subject agent-payments --expect-profile finance-ops \
  --known-sequence agent-payments=7 \
  --evidence-dir ./evidence --json
```

| Flag | Meaning |
| --- | --- |
| `--trust-list <file>` | A signed trust list (docs/TRUST_LIST.md). Repeatable. At most 1 MiB. |
| `--trust-root <sha256>` | A pinned trust-list root key id. Repeatable. A list counts only with enough signatures by these roots. |
| `--root-threshold <n>` | How many distinct pinned roots must sign each trust list (default 1, at most the number of `--trust-root` keys). A list's own `rootThreshold` can raise it, never lower it. |
| `--as-of <RFC 3339>` | Every time comparison is made as of this instant. Default: now. |
| `--expect-tenant`, `--expect-deployment`, `--expect-subject`, `--expect-profile` | What the record must be about. A record without the field fails scope. |
| `--known-sequence <id>=<n>` | The highest sequence you already saw for an id (below). Repeatable. |
| `--revocation-list <file>` | A signed passport revocation list (`amc keys revoke` with `--passport` publishes it). Repeatable. At most 64 MiB. Without one, a passport's freshness is `not-evaluated`: nobody checked whether it was revoked. |
| `--evidence-dir <dir>` | Evidence files, addressed by the sha256 of their bytes; file names are ignored. Regular files only, at most 4,096 files of 64 MiB each and 256 MiB in all. |
| `--json` | Print the verifier report instead of the summary. |

Exit codes: **0** every dimension passes; **1** any dimension fails; **3** none fails but at least one is not
evaluated; **64** usage error (unreadable file, bad flag). A CI wrapper must not treat exit 3 as success: it means
something was not checked. For a session export only, **4** means everything that can be checked passed (unchanged, signed by a key your trust list admits, sealed and complete) and only what cannot be checked is open (whether the work was right; scope when no `--expect-*` was given); its result line ends without "Not a pass". A session export that is not sealed, or whose shown text or page was not checked, exits **3** and its result line says "Not a pass: …"; a changed or doctored export exits **1**.

Library: `verifyArtifact(bytes, { trustLists, trustRoots, asOf, expectScope, knownSequences, evidence })` returns the
same report. It does no I/O. Bad options (a root that is not 64 hex, an invalid date) throw `TypeError`.

## Recalculate a score offline

Save the checker from the [verification page](https://agentmaturity.co/verify.html) or open
`website/verify/score-check.html` from a local copy of the source in a modern browser.
Ask the sender for a recent `.amcbundle` and get the auditor public key through a separate trusted channel.
Choose the two files and press **Check on this device**. The checker reads the files locally.
Never share a private key. Review a bundle for sensitive information before sending it to anyone.

To prepare an export in the sender’s workspace, run the following command.

```bash
amc bundle export --run latest --out run.amcbundle
```

To check the same calculation from the command line, use the standalone package above.
If you installed it in the current directory, run `./node_modules/.bin/amc-verify` in place of `amc-verify`.

```bash
amc-verify level run.amcbundle --public-key trusted-auditor.pub --json
```

The checker verifies the signed file list and the report signature against the supplied key. It checks the method
and reach table against known versions, then calculates the question levels, five layer scores and overall result.
When the report includes question explanations, the checker compares each explanation’s levels and evidence IDs
with the corresponding score. Missing, repeated or substituted IDs fail that check. A question cannot both accept
and reject the same event. The underlying event signatures still need a separate ledger check.
It supports the 244 and 264 question sets for method `2026.12.13-r230`. Exit code 0 means the calculation matches.
Code 1 means a check failed. Code 3 means the calculation is unavailable, for example on an older bundle without
signed inputs. Code 64 means the command was used incorrectly.

A match tells you the arithmetic follows from the signed inputs. The issuer decided which activities counted,
the confidence in them, which questions to exclude and whether a prior limit applied. Check those decisions separately.
Use `amc bundle verify` with independently obtained pins to check the ledger. The `level` command cannot establish
the sender’s identity from a key supplied in the bundle, check revocations, or certify compliance.

## Trust

1. You pin root key ids with `--trust-root` and the m-of-n with `--root-threshold`.
2. A supplied trust list counts only when every signature row on it verifies, at least `max(--root-threshold,
   rootThreshold)` distinct pinned roots that nothing distrusts signed it, it has not expired as of `--as-of`, and its
   sequence is not below `--known-sequence <listId>=<n>`. A root that any list signed by a pinned root distrusts counts
   towards no list. Of several lists with one `listId`, any below the highest supplied sequence is a rollback, and two
   different lists at one sequence are both refused; identical copies are one list. A list that fails contributes no
   entry, distrust or root key, and makes issuer admission fail (`TRUST_LIST_SIGNATURE_INVALID`, `TRUST_LIST_EXPIRED` or
   `ROLLBACK_DETECTED`), even if another list would admit the key. With several roots pinned and no `--root-threshold`,
   the report warns that one root's signature counts a list.
3. A key is admitted for a purpose only by an entry of a counted list, judged as of `--as-of`: distrust first (the
   package's built-in list, equal to AMC's `src/trust/amc-distrust.json`, plus every counted list's `distrust`, from its
   `distrustedFrom`), then a `key-compromise` revocation in any list, then the entry's purpose, validity window and any
   other revocation. A record that carries or names a key only tells the verifier which key to look up.
4. The time a record claims never decides admission. It is the record's own word, not a trusted timestamp, so a key
   revoked, distrusted or past its `validTo` as of `--as-of` is refused even for a record that claims an earlier
   signing time. To judge a record as of an earlier moment, set `--as-of`: the cut-off is the verifier's choice. The
   claimed time feeds freshness only (`timeBasis: "claimed"` until P1-25 adds attested time).
   This deviates from the P1-06 spec, which expected `revoked-superseded-earlier-claim` to pass with a warning; it is
   refused (`ISSUER_REVOKED`). Seam: once P1-25 adds RFC 3161 timestamps to these records, a signature that a token
   from a pinned TSA proves earlier than the revocation becomes a pass with a warning, by passing the attested time to
   the shared rule instead of `--as-of`.
5. P1-08 statements are verified as records; none is applied to admission. Only a counted trust list changes what is
   admitted.

AMC's own verifiers and `amc-verify` share `src/trust/admissionRule.ts` for distrust, validity and revocation,
and `src/trust/sessionSealFormat.ts` for seal encoding. Both files import only Node built-ins. The one
difference: AMC's reports have no freshness result for it, so AMC refuses a claim after the verification time or before
`validFrom` as `not-yet-valid` in issuer admission, where `amc-verify` reports it under freshness
(`NOT_YET_VALID`, `CLAIMED_TIME_BEFORE_KEY_VALIDITY`). Both refuse the record.

## The six results

The report is AMC's `VerifierReportV1` (`spec/schemas/v1/verifier-report.schema.json`) with `verifier.name`
`amc-verify` and `reasonCodes`, the normative codes per dimension. They are evaluated in this order:

- **Integrity** runs first. If it fails, nothing else is read and the other five are `not-evaluated`. It is
  `not-evaluated` (and issuer admission fails) when a signature names a key no supplied list holds, so it cannot be
  checked.
- **Issuer admission** fails when any signature is not admitted or a list or anchor check fails. If it does not pass,
  scope, freshness and completeness are `not-evaluated`: the statement of an issuer you did not admit is not read.
- **Scope**, **freshness** and **completeness** are evaluated independently. Scope is `not-evaluated` when you gave
  no `--expect-*` flag and no evidence is foreign.
- **Satisfaction** is evaluated only when the other five pass. Empty or missing evidence never yields a pass.

| Dimension | Reason codes |
| --- | --- |
| integrity | `MALFORMED`, `UNKNOWN_FIELD`, `UNSUPPORTED_VERSION`, `DIGEST_MISMATCH`, `SIGNATURE_INVALID` |
| issuerAdmission | `ISSUER_NOT_PINNED`, `ISSUER_WRONG_PURPOSE`, `ISSUER_REVOKED`, `ISSUER_DISTRUSTED`, `KEY_NOT_YET_VALID`, `KEY_EXPIRED`, `TRUST_LIST_EXPIRED`, `TRUST_LIST_SIGNATURE_INVALID`, `UNANCHORED`, `ROLLBACK_DETECTED` |
| scope | `SCOPE_MISMATCH` (a field differs from `--expect-*`, or is absent), `FOREIGN_EVIDENCE` (evidence names another workspace or subject) |
| freshness | `ATTESTATION_EXPIRED`, `NOT_YET_VALID` (issued after `--as-of`), `REPLAYED_OR_SUPERSEDED` (sequence below the known one), `CLAIMED_TIME_BEFORE_KEY_VALIDITY` (backdated) |
| completeness | `EMPTY_EVIDENCE`, `EVIDENCE_MISSING`, `CONTRADICTORY_EVIDENCE`, `OUTCOME_UNKNOWN` |
| satisfaction | `CLAIMED_RESULT_FAILED`; `not-evaluated` with `NOT_RECOMPUTABLE` when a declared result cannot be recomputed |

Unknown fields, unsupported versions, unknown record types, repeated JSON keys, `__proto__` keys and invalid UTF-8 are
refused. Digests and key ids are compared in constant time.

## Record kinds (v1)

The summary starts with one plain line saying what was checked and what was not (for example "Result: the record is unchanged, and every signature checks out; signer: a key your trust list names; not checked against a public log; whether what it says is true was not checked.").

A gzip-compressed archive is read as a passport (`.amcpass`, it holds `amc-passport/passport.json`) or an evidence
bundle (`.amcbundle`, it holds `manifest.json`); anything else is `UNSUPPORTED_VERSION`. Archives may be up to 256 MiB
and expand to at most 512 MiB; only regular files are read, a name may appear once, and macOS attribute members (names
starting `._`) are skipped and counted in a warning. Otherwise the kind is read from the record itself: an object with `type: "amc.scoped-attestation"`, `profile:
"amc.external-evidence"`, `list.type` or `statement.type`, an object with `dsseEnvelope` or `payloadType` (a DSSE
envelope, bare or in a Sigstore bundle), or a JSON string (a receipt token).

| Kind | Signed bytes and issuer | Scope | Freshness | Completeness | Satisfaction |
| --- | --- | --- | --- | --- | --- |
| Scoped attestation v2 (`spec/schemas/v2/scoped-attestation`; v1 is `UNSUPPORTED_VERSION`) | Ed25519 over sha256(`AMC_SCOPED_ATTESTATION_V2`, 0x00, canonical attestation without `signature`), by `issuerKeyId` admitted for `independent-attestation` | tenant `tenantId`, deployment `deployment.deploymentId`, subject `subjectId`, profile `profile.id`; evidence receipts must name `workspaceId` and `subjectId` | `issuedAt`, `expiresAt`, sequence per `subjectId` | the control results `controlResultsDigest` names, each control's cited receipts | below |
| State receipt (receipt v2 token, as a JSON string) | Ed25519 over the payload bytes, by a key admitted for `receipt`; anchored by its ledger row | subject `agentId` | `ts` | the body `body_sha256` names | `NOT_RECOMPUTABLE`: a receipt proves a row was written, not the outcome |
| External evidence profile v1 | `docs/EXTERNAL_EVIDENCE_PROFILE.md`; authority key admitted for `evidence-authority` within its entry's producers and capture methods | subject `session.id` | `normalization.ingestedAt` | events, original bytes (`source.originalSha256`), tool calls with results | the declared tier must not exceed what the admitted authority supports |
| Trust list | P0-09 bytes; the issuer is the pinned root set | none | `issuedAt` | the list itself | not evaluated |
| Key rotation (`amc.key-rotation`) | P1-08 bytes; authorized by the previous key as a counted list admits it for the purpose, or by pinned roots for `key-compromise` and a first key; `next` proves possession | none | `issuedAt` | first of its chain, or not evaluated | not evaluated |
| Root rotation (`amc.root-rotation`) | P1-08 bytes; `previousRoots` must be the pinned roots and sign `previousThreshold` times; the new set proves possession | none | `issuedAt` | first of its chain, or not evaluated | not evaluated |
| Revocation list (`amc.revocation-list`) | P1-08 bytes, by a key admitted for `revocation-list` | none | `issuedAt` | first of its chain, or not evaluated | not evaluated |
| Passport (`.amcpass`) | Ed25519 (or P-256) over the 32-byte SHA-256 of the canonical `passport.json`, in `passport.sig`, by a key the trust lists hold, admitted for `artifact-seal`. The key in `signer.pub` or the signature envelope only selects among them | none | `generatedTs`, `expiresTs` (`ATTESTATION_EXPIRED`), and revocation in a supplied revocation list (`REPLAYED_OR_SUPERSEDED`); `not-evaluated` without `--revocation-list` | pass | `NOT_RECOMPUTABLE` |
| Evidence bundle (`.amcbundle`) | Ed25519 over the 32-byte SHA-256 of `manifest.json`, in `manifest.sig`, by a key the trust lists hold, admitted for `artifact-seal`; every listed file must match its digest and size, and no unlisted file may be present | subject `agentId` | signing time | pass | `NOT_RECOMPUTABLE` |
| Session export (`amc session export`: the `.json` bundle, `kind: "amc.session-export"` `v: 1`; the viewer document, `schema: "amc.session-export/v1"`; or the `.html` viewer, whose one embedded document is read) | every row's `event_hash` recomputed from its pre-image and its `writer_sig` (Ed25519 over the 32 hash bytes) by a key the trust lists hold, admitted for `ledger-row`; the per-session chain (`seq`, `prevSessionEventHash`); a sealed session's seal names the last row and verifies; a bundle's descriptor must equal the one derived from the rows; every content entry has exactly the exporter's fields, the source its row's payload has and the row's committed digest, and plain shown text must hash to it; an export whose rows end in `session/close` but carry no seal had the seal removed (integrity fails). The key the export carries only selects among listed keys | subject: the agent named by `session/open` | the last event's time | pass only when sealed, every shown text was compared with the record and the input is JSON; otherwise `not-evaluated`, naming why: a session that is not sealed (a chat closed with `/exit` stays open; this may be a cut-off copy), shown text that was shortened, redacted or stored apart, or an `.html` page, whose readable part is not checked against the record here | `NOT_RECOMPUTABLE`. Not checked, and said in warnings: the workspace chain across sessions, public-log anchoring, the viewer's usage summary and the workspace chain (`amc session verify-export` also checks an `.html` page against its record) |
| Export statement (`export-statement`) | Ed25519 over the DSSE PAE, as for a DSSE in-toto statement, admitted for `artifact-seal` | none | `issuedAt` | the exported file must be among the supplied evidence | `NOT_RECOMPUTABLE` |
| DSSE in-toto statement (`dsse-intoto`, [ATTESTATIONS.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/ATTESTATIONS.md)) | Ed25519 over the DSSE v1.0 PAE of `application/vnd.in-toto+json` and the payload, by the key the trust lists hold for the signature's `keyid`, admitted for `artifact-seal` (`independent-attestation` when `claimKind` is `independently_reviewed`) | tenant `scope.tenant`, deployment `scope.deployment`, subject `scope.agent`, profile `scope.profile` | `issuedAt`, `expiresAt` | every subject digest and every `evidence` digest among the supplied bytes; no cited evidence is `EMPTY_EVIDENCE` | `CLAIMED_RESULT_FAILED` when a control declares `fail`, otherwise `NOT_RECOMPUTABLE` |

P1-08 records are accepted only in their one canonical byte encoding, and only the first record of a chain
(sequence 1) may name no predecessor (`MALFORMED` otherwise). A root rotation lowers the threshold when its new threshold
is below the higher of its stated and the pinned threshold, which needs `allowDecrease`. A rotation statement or revocation list never
changes a pin: the trust-list owner publishes a new list. The revocation list's `anchor` names a workspace
transparency entry and is not checked offline (a warning says so).

`--known-sequence` ids: an attestation's `subjectId`, a trust or revocation list's `listId`, a key rotation's
`<workspaceId>/<purpose>` and a root rotation's `rootSetId`. A lower sequence is `REPLAYED_OR_SUPERSEDED` for an
attestation and `ROLLBACK_DETECTED` for the P1-08 records.

### Session export seals

The seal field selects the signature format. A legacy seal signs the final event digest. The verifier checks that
digest against the last authenticated row for the exported session. It reports `legacy seal: not bound to its
session; equal to a row signature`. AMC's `session verify-export` reports `integrity: "legacy-seal"` and the
standalone verifier reports `integrity.status: "not-evaluated"`. Both return exit 3 when the applicable checks
find no other problem. The row signatures and issuer are still checked.

`amc session verify-export --require-seal-check` exits 3 for an otherwise valid export because the file does not
contain the source workspace's checkpoint. The JSON result reports `ok: false` and `status: "seal-check-unavailable"`.

An export and the standalone verifier carry no head anchor (the record of where the evidence ended that the machine
which wrote it keeps in its AMC home), so they cannot detect removal of the newest evidence before the export was
made, and `--require-head-anchor` is not offered for them. See
[Head anchor](SESSION_RESUME.md#head-anchor-removal-of-the-newest-evidence).

A version 2 seal signs a digest of a canonical payload containing the seal version, the exact session ID and the
final event digest. The format has a separate value for an empty session. A legacy empty seal cannot establish
that a particular session had no events. A session export requires authenticated event rows, so a seal alone
cannot establish the contents of an export. A portable export cannot carry the source machine's seal cutover
checkpoint. Without that checkpoint, the verifier cannot detect a change to the legacy seal format. Without a
separate anchor on the source history, it cannot detect removal of the newest whole session either.

An older verifier reads the version 2 seal as a legacy signature and can report `SIGNATURE_INVALID` for a valid
new-format bundle. In that case the old verifier does not understand the seal format. Use a verifier that supports
version 2 to check the artifact.

On the machine that has the mark, replacing a new seal with an old-format one is detected. On any other machine,
and for sessions older than the mark, old-format seals are accepted as before and cannot be told from forged ones.
Use `amc session verify --require-seal-check` where that matters.

For live checks of a single legacy seal when the source machine has a mark, AMC uses the reader's authenticated
workspace history when available. If the reader holds only one session, AMC checks stored row metadata. That fallback
checks at most 10,000 SQLite records per table and 64 MiB of SQLite database pages, or 64 MiB per JSONL log.
If it cannot complete the check, AMC withholds the live seal verdict.

### Scoped attestation evidence and satisfaction

`controlResultsDigest` is the sha256 of a JSON array of control results (spec/schemas/v1/control-result). Each control
result's `evidenceRefs` are sha256 digests of `amc.action-receipt/v1` records (the record a state receipt's
`body_sha256` names). Completeness fails when the array is absent (`EVIDENCE_MISSING`) or covers no control (controls
in `exclusions` are left out) or a control cites nothing (`EMPTY_EVIDENCE`), a cited item is absent or a receipt marks
its evidence incomplete (`EVIDENCE_MISSING`), receipts of one execution disagree on its terminal state or repeat a
sequence number, a control claims `independently_reviewed` without an `approved` review, or a control was evaluated
after the attestation was issued (`CONTRADICTORY_EVIDENCE`), or an execution's last receipt is not terminal
(`OUTCOME_UNKNOWN`). Malformed bound evidence is an integrity failure. Every excluded control is named, with its
rationale, in a warning.

The attestation's result is the conjunction of its control results. Satisfaction fails (`CLAIMED_RESULT_FAILED`) when a
control declares `fail`, or `pass` as `synthetic_example` or with a `rejected` or `expired` review. It is `not-evaluated` (`NOT_RECOMPUTABLE`) when a control
declares `not_evaluated`, passes only as `self_reported` (no positive status) or cites evidence of a kind v1 cannot read.
Otherwise it passes: every result is a pass by an observed or independently reviewed claim over evidence completeness
found present, settled and consistent. It does not re-run the controls.

### DSSE in-toto statements

The artifact is a key-based Sigstore bundle v0.3 (a public-key hint, no log entries, no timestamps, one DSSE signature
whose `keyid` equals the hint) or a bare DSSE envelope with one signature. A keyless bundle (certificate material) is
refused here; verify it with Sigstore tooling. A `payloadType` other than `application/vnd.in-toto+json` is
`UNSUPPORTED_VERSION`, as is a statement whose `_type` is not in-toto Statement v1 or whose `predicateType` is not
`https://agentmaturity.co/attestations/control-results/v0.1`. The `keyid` only selects among keys the supplied trust
lists hold: a key no list holds leaves integrity not evaluated and fails issuer admission (`ISSUER_NOT_PINNED`).

Supply the attested bytes with `--evidence-dir`: the AIBOM, the run report and the ledger slice the statement cites.
Evidence is addressed by digest, so a changed AIBOM matches no subject and completeness fails with `EVIDENCE_MISSING`.
The statement has no sequence number, so freshness is its expiry only. Satisfaction is never a pass: a declared result
cannot be recomputed from these bytes, so a valid statement exits 3.

### Passports

A passport is the issuing workspace's own summary of its own agent: the report always warns that it is self-issued,
that its status (`VERIFIED`, `INFORMATIONAL` or `UNTRUSTED`) is that workspace's own check and not an outside
verification, and that its times are the issuer's own clock. What `amc-verify` checks: `passport.json` is in AMC's
canonical encoding and hashes to the digest `passport.sig` signs; the signature verifies under a key your trust list
pins for `artifact-seal`; the passport has not expired as of `--as-of`; and, with `--revocation-list`, that the list is
in its one canonical encoding, is the list the passport names (`issuance.revocationListId`; an older passport that names
none accepts any `passports:` list, with a warning), is signed by the key the passport names for it
(`issuance.revocationListKeyId`; for an older passport, the key that signed the passport), verifies under a key your
trust list pins for `revocation-list`,
is not older than `--known-sequence <listId>=<n>` (`ROLLBACK_DETECTED`), and does not name the passport
(`REPLAYED_OR_SUPERSEDED`). A list that is malformed, edited, names another list or is signed by another issuer's key fails integrity; one whose signer you
did not pin fails issuer admission. What it does not check: the transparency and Merkle proofs inside the passport
(`amc passport verify` does) and the figures themselves.

### Evidence bundles

`amc-verify verify` checks the bundle's signed manifest and that the archive holds exactly the files it lists, with their
digests and sizes. It does not open the SQLite ledger inside or re-check its hash chain and row signatures; `amc bundle
verify` does that.

### Export statements

Every `.amcpass`, `.amcbundle` and `.amccert` that AMC writes gets `<file>.sigstore.json` beside it: an in-toto
Statement v1 with predicate `https://agentmaturity.co/attestations/export/v0.1`, whose one subject is the sha256 of the
whole exported file, DSSE-signed with the workspace's `artifact-seal` key and wrapped in a key-based Sigstore bundle
v0.3 (no log entry, no timestamp). The predicate names the export kind, `issuerRelationship: "self"`, the workspace,
`issuedAt` and `timeBasis: "claimed"`. Put the exported file in `--evidence-dir` to check it is the file the statement
names. The AMC-specific `.sig` files inside the exports are unchanged. Other tools that read DSSE envelopes can check
the same file against the same pinned key; that was not tested here.

## Checking a passport with no AMC installed

You need Node 20 or later, the `agent-maturity-compass-verifier` package (packed as above), the passport, the
issuer's signed revocation list, and the issuer's public keys, obtained from the issuer through a channel you trust
(not from the passport). The issuer prints them with `amc keys export-public --purpose artifact-seal` and
`--purpose revocation-list`.

1. Make your own trust list that pins those keys: a `amc.trust-list` (docs/TRUST_LIST.md) with one entry per key and
   its purposes (`artifact-seal`, `revocation-list`; one entry with both purposes when the issuer uses one key for
   both), signed with a root key you generate and keep. Your root key id is the sha256 of its public key PEM.
2. Run:

```bash
amc-verify verify agent.amcpass --trust-list my-trust-list.json --trust-root <your root key id> \
  --revocation-list revocations.signed.json --known-sequence <the passport's revocationListId>=<highest sequence you saw>
```

3. Read the result: exit 3 with integrity, issuer admission, freshness and completeness passing is the best a passport
   can get (satisfaction is never recomputed). Exit 1 means something failed: an edited passport fails integrity
   (`DIGEST_MISMATCH`), a passport signed by any key your list does not pin fails issuer admission
   (`ISSUER_NOT_PINNED`), even when the passport carries that key, and a revoked passport fails freshness
   (`REPLAYED_OR_SUPERSEDED`).

### Receipt anchoring

A state receipt is anchored when the supplied evidence holds the exported ledger row (spec/schemas/v1/evidence-event)
whose `eventHash` is the receipt's `event_hash`, whose `payloadSha256` is its `body_sha256`, and whose
`writerSignature` (Ed25519 over the 32 bytes of `eventHash`) is by a key admitted for `ledger-row`. Otherwise issuer
admission fails with `UNANCHORED`: a ledger key the verifier did not pin proves internal consistency only. Only
`eventHash` is signed, and the export carries no pre-image to recompute it (spec/ACCEPTANCE_RULES.md, evidence-event
rule 3), so the row's other fields are unauthenticated; an anchored report says so in a warning. Legacy v1 receipts are
`UNSUPPORTED_VERSION`.

## Normative fixtures and conformance

`spec/fixtures/v1/` holds the normative cases (spec/fixtures/v1/README.md). A conforming verifier MUST produce the
dimension statuses and reason codes in each `expected.json`. Run any implementation against them:

```bash
node packages/verifier/conformance/run.mjs --cmd "node packages/verifier/bin/amc-verify.mjs"
npm run test:verifier-conformance   # the same, writing tmp/conformance-results.json
```

The runner writes `conformance-results.json` (`suite`, `version`, `implementation`, `ranAt`, `passed`, `failed`, and
per case `result` and `diff`). The CI job `verifier-conformance` is set up to install the packed package with no other
dependency and run it against the fixtures on Node 20, 22 and 24.

The conformance suite (P1-32, [CONFORMANCE_SUITE.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/CONFORMANCE_SUITE.md)) runs the same fixtures as its `verifier`
class through any command template and writes a `conformance-results` v1 record; the same CI job runs it too. This
fixture runner stays in the verifier's package for its own packed-tarball check.

## Limits

- `.amcbundle` archives carry a SQLite ledger. The standalone verifier does not read the database.
  Use `amc bundle verify` to check the ledger (P0-09).
- The transparency and Merkle proofs inside a passport are checked by `amc passport verify` only.
- Not yet: keyless Sigstore bundles and transparency-log entries (P1-27 verifies key-based DSSE bundles only), RFC 3161 timestamp tokens (P1-25; a trust list's
  `timestampAuthorities` are validated but unused), Merkle inclusion proofs and public-log receipts (P1-26),
  the producer, adapter and compiler conformance classes, which `packages/amc-conformance` runs (P1-32). A4 project records (`a4-record`) are checked by AMC's `verifyA4Bundle`; the suite runs them as their own `a4-record` class.
- A chain predecessor (`previousSha256`, `previousStatementSha256`) is not fetched or checked; `--known-sequence` gives
  anti-rollback. The verifier keeps no state between runs: you supply the sequences you saw.
- Fixture keys are public by design. They are marked `TEST ONLY` and must never appear in a trust list outside the
  corpus.
