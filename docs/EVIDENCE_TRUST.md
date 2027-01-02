# Evidence Trust Model

AMC maturity scoring is evidence-derived. Agents cannot raise their own scores by self-reporting.

## Trust Tiers

- `SELF_REPORTED`: declared by the agent, the operator or an outside system; informational only.
- `ATTESTED`: signed by a third party whose key the operator pinned for `independent-attestation` in a signed trust list.
- `OBSERVED`: AMC-observed runtime/tool/gateway evidence.
- `OBSERVED_HARDENED`: observed evidence with stronger assurance context.

## Where tiers come from

This source build derives each tier from the producer of the evidence (`src/claims/evidenceProvenance.ts`). AMC reads the event metadata and recognizes older bridge report formats.

| Producer | Identified by | Tier |
|---|---|---|
| synthetic | `meta.provenance: "dogfood"`, `meta.claimKind: "synthetic_example"` or `source: "dogfood-maturity"` or `"sample"` | excluded: never counts for a level or a compliance result |
| import | `source` `eval_import`, `import`, `watch`, `attested_ingest`, `chatgpt`, `claude_console`, `gemini_ui`, `generic_json`, `generic_text` | `SELF_REPORTED`, or `ATTESTED` with a verified third-party attestation |
| manual | `source` `manual`, `operator`, `feedback.ingest` | `SELF_REPORTED`, or `ATTESTED` with a verified third-party attestation |
| external-report | `source: "webhook"` or `"bridge-report"` | `SELF_REPORTED`, or `ATTESTED` with a verified third-party attestation |
| amc-runtime | a recognized runtime source, or a legacy row without a source that does not match the old bridge report format | the tier AMC wrote. A missing or unknown tier reads `SELF_REPORTED` |
| unknown-source | unrecognized source | `SELF_REPORTED` |

**Bridge reports.** A valid lease identifies the sender. AMC treats events posted to `/bridge/telemetry` and `/bridge/evidence` as self-reported. The signature records what AMC received. For a supervised program, AMC can observe its start, exit and printed bytes. The words it prints can still be wrong. A model request needs a separate gateway or bridge request record.

New report sessions are bound to their opening lease and cannot be reopened after sealing. Start a new report when the lease changes. When the original runtime, event type and metadata are available, the reader also treats old unlabelled bridge process entries as self-reported. Historical signed bytes and previously issued reports stay unchanged. Reassess older findings against the full records before relying on them.

The ledger refuses a write that claims `OBSERVED` or `OBSERVED_HARDENED` for any producer but AMC's runtime, a write that claims `ATTESTED` without an attestation record (`keyId`, `sigB64`, `digestSha256`), and a write that claims `ATTESTED` with the workspace's own monitor or auditor key. Readers (the diagnostic, the compliance engine, `amc eval status`, and the level-5 `OBSERVED` check behind `amc gate` and certificate verification) re-check every row: an `ATTESTED` row counts only while its attestation verifies and is bound to that row (its signed bundle hashes to the signed digest and lists the row's original event with this row's payload hash, the row's `meta.agentId` and the row's session), so a signature copied onto another row, or into another agent's or session's row, reads `SELF_REPORTED`. A bundle whose entries do not name an agent and session binds nothing, and its rows read `SELF_REPORTED`. Neither does an entry whose time is more than five minutes after the time of the row that copies it, or a row read without its time: an attestation cannot claim an event the ledger had not yet recorded. The diagnostic and the compliance engine also refuse the workspace's own keys when they read, and count an attested event once: rows that name the same original event for the same agent count as their earliest copy, whichever key, bundle or session attests them, and only when the attested event's own time (`ts` in its bundle entry) lies in the evaluation window, so a copy written later does not move attested evidence into a later window. An attested row is fetched by the time it was written and counts only when its bundle entry's time also lies in the window, so it counts only in a window that holds both the ingest time and the attestation: an attestation recorded more than one evaluation window after ingest counts in no window. `amc eval status` still counts its tier breakdown per row. An imported row stored by 1.x as `ATTESTED` or `OBSERVED`, or a row with no tier, now reads `SELF_REPORTED`. Stored rows are not rewritten, so scores in existing workspaces drop where they rested on imported or seeded evidence.

**`ATTESTED`.** `amc attest --ingest-session <id> --attested-by <identity> --statement <text>` records who vouched; on its own that is a self-attestation (`attestation.kind: "self_attested"`) and the rows stay `SELF_REPORTED`. Add `--attester-signature <file>`, a JSON `{ "keyId": "…", "sigB64": "…" }` holding a third party's Ed25519 signature over the bundle hash that `amc attest` prints for the same `--agent`, and the rows become `ATTESTED` only when that key is in a loaded signed trust list with purpose `independent-attestation`, is not distrusted or revoked, is inside its validity window, and the signature verifies. The workspace's own monitor and auditor keys never qualify, even if a trust list names them. The signed bundle lists each source event's id, payload hash and time with the agent and ingest session the attested copies are written to, so the signature covers who the evidence is about. A key attests an event once: `amc attest` refuses a key that already has an `ATTESTED` copy of any event in the session, including under a new bundle hash after evidence was added to the session; attest new evidence in a new ingest session. `POST /api/v1/evidence/attest` takes the same `attesterSignature` field and reads trust lists only from the AMC home. A signature shows who signed a record and that it is unchanged, not that the content is true.

**Outcomes.** `amc outcomes attest`, Studio's operator `/outcomes/ingest` and `/feedback/ingest`, and their HMAC webhooks record `SELF_REPORTED` signals with `attestation.kind` `self_attested` (operator) or `external_report` (webhook), and return that tier. The outcome ledger refuses `OBSERVED` from any source but ToolHub (AMC's runtime) and `ATTESTED` from every source, and outcome scoring reads webhook, manual and imported rows, including 1.x rows stored as `OBSERVED` or `ATTESTED`, as `SELF_REPORTED`. Studio's `/truthguard/validate` records a person's validation as `SELF_REPORTED`.

**Value events.** `amc value ingest`, `amc value import`, Studio's `/value/ingest/webhook` and its CSV import record value events as `SELF_REPORTED` with `signatureValid: false`. An operator session or a webhook token shows who sent the events, not that a third party vouches for them. `--attested` was removed in 2.0.0 and now exits 2, and Studio's CSV import refuses a request carrying `attest` with HTTP 400. Value events that AMC's own collector records from its runtime stay `OBSERVED`.

**Stale evidence.** An event older than 90 days loses weight in the diagnostic gates. A stale `OBSERVED_HARDENED` event counts as `OBSERVED`, and any other stale event counts as `SELF_REPORTED`. A stale observation never counts as `ATTESTED`, because nobody attested it.

**Eval imports.** `amc eval import` writes every event as `SELF_REPORTED` whatever the format; `--trust-tier` was removed in 2.0.0 and now exits 2. Each event is recorded at import time and keeps the case's own time as `meta.claimedTs`. An import is refused, naming the cases, when any case is timestamped more than 5 minutes ahead or more than 24 hours ago (proposed defaults, `EVAL_IMPORT_MAX_FUTURE_SKEW_MS` and `EVAL_IMPORT_MAX_AGE_MS`); `--historical` accepts it and marks its events `meta.historical: true`.

`amc eval status --window <duration>` filters imported coverage by recorded time, not `meta.claimedTs`. An old case accepted with `--historical` can therefore appear in a recent window as newly recorded, self-reported evidence. A tier included in the source file is not an operator pin or an independent attestation. `amc attest --ingest-session` applies to sessions from `amc ingest`; it is not a trust-tier option on `amc eval import`.

**Dogfood seeder.** `generateDogfoodMaturityEvidence` (used by `npm run qa:dogfood-8-agents`) is a development tool. It refuses unless `AMC_DEV_DOGFOOD=1` and it runs from a source checkout, not an installed package. Its events are `SELF_REPORTED` with `claimKind: "synthetic_example"`, so seeding never changes a level.

Claim kinds (`synthetic_example`, `self_reported`, `observed`, `independently_reviewed`) and the five status dimensions that every result will carry are defined in [CLAIM_KINDS.md](CLAIM_KINDS.md), with the mapping from each trust tier.

## Scoring Rules

- Only observed/attested evidence can elevate high-confidence maturity levels.
- Owner rule for level evidence (from methodology `2026.12.13-r230`): a row counts toward a diagnostic level above L1 only for the agent it names, never from the workspace `system` session and never without a scored agent. Rows that fail the rule count at most as L1 (self-declared), and the failed gate gives their count without naming any agent. The rule checks the agent label a row carries; it does not prove that label is true. See [SCORING_METHODOLOGY.md](SCORING_METHODOLOGY.md#owner-rule-for-level-evidence).
- **Ledger signature verified at admission.** Above L1, the scorer checks the stored record against its hash, verifies its signing key or delegated chain and requires the scored agent's name. Signed history can survive rotation. One invalid delegation can block the whole delegated chain. When AMC lacks the required key, the report distinguishes an unavailable check from a changed record. An unsigned preview can still read original signed rows. New unsigned rows support at most L1.
- A writer with a shared signing key can choose the labels on a record. A valid signature protects those fields but cannot establish which component created them, whether the agent name is accurate or whether the action was safe.
- Missing required evidence produces `UNKNOWN` outcomes with capped scores.
- If evidence quality/coverage is weak, AMC returns insufficient-evidence style outputs rather than inflated certainty.

`amc import` stores external artifacts as unverified, `SELF_REPORTED` content. It does not run a maturity evaluation: import summaries contain no question or layer scores, no observed or attested coverage, and no measured integrity or receipt correlation. Numeric zero fields in the legacy report envelope mean no accepted diagnostic evidence; `importProvenance.evaluationPerformed` is `false`. Artifact counts and source references describe what was imported, not evidence quality. Signing an import artifact preserves its integrity without verifying its source claims. Capture observed evidence or obtain a named attestation, then run a full AMC assessment before making maturity claims.

## Anti-cheat rules

- Agents cannot submit question-level scores directly (current implementation: 89-question bank).
- Auto-answering derives measured levels from ledger events, receipts, approvals, policy checks, assurance runs, and signed config state.
- All critical artifacts and state transitions are signed and auditable.

## Issuer keys

A signature shows who signed a record and that it is unchanged, not that the record is true, and a key shipped inside an artifact cannot vouch for that artifact. `agent-maturity-compass/trust` adds signed trust lists and an admission check that counts a signature only when the verifier operator pinned its key for that purpose. `evidence-authority` and `independent-attestation` are purposes there, and a workspace's own keys are never admitted for them.

Since P0-09 PR 2, `amc bundle verify`, `cert verify`, `cert verify-revocation`, `passport verify`, `assurance cert-verify` and `release verify` refuse an issuer key that is not pinned by `--pubkey` or a signed trust list, and print the key id to pin. `amc verify`, `verify all`, `evidence verify`, `session verify` and `agent-loop verify` fail an unanchored ledger: the monitor key is read from the workspace being verified, so without `--expect-monitor`, `AMC_EXPECTED_MONITOR_FINGERPRINT` or a trust list the check shows internal consistency only. `--allow-unpinned` and `--allow-unanchored` give an integrity-only result with exit code 2, never a trusted one. A monitor key that is distrusted, or revoked in a loaded trust list, fails every one of these checks even with `--allow-unanchored`, and `AMC_EXPECTED_MONITOR_FINGERPRINT` never anchors it, because distrust beats every pin. The workflow `amc ci init` writes pins the auditor key and monitor fingerprint from the repository variables `AMC_AUDITOR_PUBKEY` and `AMC_MONITOR_FINGERPRINT`, never from the `.amc/keys` files in the checkout; set them from the fingerprints recorded when the vault was created. Since PR 3 the same holds for `audit binder verify`, `bench verify`, `benchmark verify`, `backup verify`, `plugin verify`, `plugin registry verify`, `prompt pack verify` and `federate verify-bundle`, and for the imports and installs behind them (`benchmark ingest`, `federate import`, `plugin install`); `docs/security/verifier-inventory.md` lists the seven portable commands outside the issue table that are not wired yet. Trust tiers use issuer admission only for `ATTESTED` (see Where tiers come from). See `docs/TRUST_LIST.md`.

## What issuers verify

Nothing positive is issued or shown about a ledger or run (a proof, packet, binder, certificate, bundle attestation, transparency entry, report, badge, or a verified, passed or valid label) unless a fresh verification of the live store, made when the command runs, reaches the verdict `amc verify` passes with exit 0: the ledger verifies with this machine's head mark, the monitor key is pinned by an operator (`AMC_EXPECTED_MONITOR_FINGERPRINT` or the AMC home trust list, never workspace self-trust), no session is quarantined, every payload was evaluated, and the workspace identity at the path did not change. One function decides this for the CLI and for every issuer (`ledgerVerdictCode`, `src/ledger/ledgerIssuanceVerdict.ts`); a command verifies once and shares the result, and nothing caches it across processes.

A brand-new workspace whose monitor key nobody pinned gets no verified artefact. Pin it once with `amc trust pin-monitor` at a terminal in the workspace (`amc init` offers it at the end only when nothing pins the key, and prints both routes with the fingerprint when it cannot ask; `amc up` does the same only where it shows no address for the browser at a terminal; a key that is revoked, expired or distrusted (by the trust list or by AMC's built-in distrust list) is named with the reason instead, with no offer; `amc doctor` warns until it is done, and the console shows a task's check as "Recorded, not yet verified" with the same step, never as a failed check). The command shows the fingerprint, asks for a typed `yes` for exactly that key (for a key that the list refuses it names the reason and asks nothing), refuses when the ledger does not verify under that key, takes the vault passphrase typed at its own prompt (never from the environment) or an owner sign-in (in a folder that AMC set up by itself, where nobody knows a passphrase, a typed yes at the terminal; when AMC remembers the passphrase, the command names the place where it stands), adds the key for `ledger-row` to the AMC home trust list signed with your trust-list root key (created in the AMC home on first use unless you pass `--root-key`), and records a signed MONITOR_KEY_PINNED row. Pinning is you vouching, on this machine, for that key. Or set `AMC_EXPECTED_MONITOR_FINGERPRINT` to the sha256 of `.amc/keys/monitor_ed25519.pub` that you recorded outside the workspace when you created it (`shasum -a 256 .amc/keys/monitor_ed25519.pub`), or pin that key for `ledger-row` in the AMC home trust list (TRUST_LIST.md). The environment route is the unattended one (CI, no terminal); `amc trust pin-monitor` refuses without a terminal and then prints it. A wrong fingerprint fails verification and pins nothing. Every refusal names this step.

What each artefact does on a ledger that is not clean:

| Artefact | On a not-clean ledger |
|---|---|
| `amc session proof`, `amc session anchor` | refused |
| bench and benchmark exports, experiment and outcome reports, organisation scorecards, signed trust composition | refused |
| `amc bundle export` (also `amc certify`, the evidence and BOM API exports, Studio and A4 bundle export) | refused |
| `amc cert generate` (trust certificate) | refused; also refused on any broken chain link |
| `amc evolve export`, station conformance runs | refused |
| `amc audit-packet` | issued with `integrityStatus` naming the reason in its signed manifest; the command exits 1 |
| audit binder | the ledger fact names why it is not verified |
| diagnostic, assurance and red-team runs | not `VALID` / not `SIGNED_VALID`; an intact unpinned ledger is `FLAG_LEDGER_UNPINNED`, not tamper |
| passport, `amc badge` | `INFORMATIONAL` (`LEDGER_NOT_CLEAN`); a cached VERIFIED passport's badge reads `INFO … (ledger not verified now)` |
| monitoring and post-market reports | no session counts as verified; the gap names why |
| validation package | suite and operations rows are listed unverifiable, under the trust its `evidenceKeys` record |
| `amc backup restore` | BACKUP_RESTORED records the restored ledger's verdict status; the command exits 1 unless a person at a terminal passes `--accept-ledger-failure` |

Signed artefacts that carry values computed from earlier evidence are re-checked when they are signed: bench artefacts, benchmark exports, experiment reports, outcome reports, organisation scorecards and signed fleet trust composition reports are refused, naming why, unless the live ledger passes now. An evolve receipt is labelled instead: its note says its evidence was reconciled with the loop's own sessions when it was written and that `amc evolve export` re-checks the whole ledger.

The strict checks `--require-head-anchor` and `--require-seal-check` apply to issuers when the signed `.amc/amc.config.yaml` says `issuance: { requireHeadAnchor: true, requireSealCheck: true }` or the organisation floor sets `issuance` (MANAGED_POLICY.md). Requiring a check needs no signature; a config whose signature no longer verifies, or an `issuance` value that does not parse, requires both. The default is unchanged.

A run verdict (`agent-loop verify`, `harness verify`, A4 Review, Studio "Close and verify") is not verified while any of the session's payloads were not evaluated (a locked vault): the CLI commands exit 3 with a NOT EVALUATED status. With `protectedLedger` on and its key missing, the report names each session whose details did not open, and the run is NOT VERIFIED (exit 1). Studio shows NOT EVALUATED and NOT PINNED in their own words with the next step, never as a pass and never as tamper. Every status the head-anchor check adds (a changed identity, evidence anchored at another path that needs re-anchoring) withholds issuance too.

