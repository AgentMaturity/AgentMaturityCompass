# ADR 026: The public log anchoring dependency, and what the trust boundary setting means

Status: PROPOSED. It stays proposed until the owner accepts it.
Date: 2026-12-13.

## Context

AMC's ledger and transparency log are signed with the workspace's own keys. On their own they cannot show that history was not rewritten and re-signed by someone who holds those keys. Public anchoring (P1-26, [PUBLIC_ANCHORING.md](../PUBLIC_ANCHORING.md)) records the digest of a signed checkpoint note in an independent public log, so a third party can check offline that the checkpoint existed when the log recorded it.

The request behind this record was that a new workspace "isolate its signing key by default" and that every score and verify output say whether a public anchor exists. Reading the code at the base commit showed two things that wording does not match:

- `security.trustBoundaryMode` is a signed declaration by the operator, not a mechanism. In both modes the keys are created in the same place (`.amc/keys` and the workspace vault) and the AMC process signs with them in-process. The one runtime reader, `detectTrustBoundaryViolation` (`src/ledger/ledger.ts`), marks a run as violated unless the declaration is `isolated` and the configuration carries a valid signature.
- Every shipped first-run path (`amc init`, `amc init --minimal`, `amc quickstart --minimal`, `amc up`, `amc bootstrap`, bare `amc`) already writes `isolated`, and `amc doctor` warns about a `shared` boundary. Only the declarative `amcconfig.yaml` schema (`src/config/amcConfigSchema.ts`), which has no runtime reader, defaulted to `shared`.

Neither `amc verify all` nor the score output said whether a public anchor existed.

## Decision

### Which log, and through which code path

AMC anchors to a Rekor v2 log (Sigstore's public transparency log, or any Rekor v2 shard the operator runs). The operator names it in `transparency.anchors` of `.amc/amc.config.yaml` and pins its checkpoint key in a signed trust list (`transparencyLogs`).

- Submission: the Studio scheduler tick calls `anchorCheckpoints` (`src/time/checkpoint.ts`), which signs the checkpoint note with the auditor key, fetches an RFC 3161 token over the note's SHA-256, then calls `submitRekorV2Entry` (`src/transparency/anchors/rekorV2.ts`) and stores the reply as `.amc/transparency/anchors/<sequence>.<anchor name>.json`.
- Verification: `verifyAnchorReceipt` (`src/transparency/anchors/anchor.ts`) checks the receipt offline against pinned logs and pinned time authorities only.
- Status: `publicAnchorStatus` (`src/transparency/anchors/anchorStatus.ts`) reads the newest stored receipt, checks that its note matches a checkpoint in the verified ledger checkpoint chain, verifies the receipt, and checks that the ledger still holds the head that checkpoint committed to. It returns `anchored` (with the checkpoint it covers and the anchor name), `unanchored` (no log configured, configured and nothing anchored yet, a receipt that does not verify under this trust because its log or time authority is not pinned, or a receipt stored under a name `transparency.anchors` does not hold) or `invalid` (a stored anchor that fails a check, a receipt that verifies beside a ledger that no longer holds the head of the anchored checkpoint, a transparency configuration that does not parse, and any error, each with a fixed reason that carries no path or raw error text). It makes no network call and writes nothing to the workspace; loading the AMC home trust list records that list's anti-rollback marks in AMC home, as every command that loads that trust does.

### Anchoring is opt-in

AMC never anchors by default and never contacts a log the operator did not configure. Anchoring sends a digest off the machine, and the entry in a public log is permanent and public. Some operators forbid both, so it must be a visible choice. Instead:

- `amc verify all` and `amc evidence verify` have a non-critical `public-anchor` check (`verify all` prints its line; `evidence verify` prints the status and carries the line in its JSON): `PASS` when anchored, `NOT_CONFIGURED` when no log is configured, `WARN` when configured but not anchored or not verifiable under this trust, `FAIL` when invalid. An unanchored workspace keeps its headline and exit code; an invalid anchor fails the headline, as other stored evidence that does not verify does.
- The full-score summary, its JSON form (`publicLogAnchor`, outside the signed report), the `amc run` and `amc quickscore --auto` summaries, the executive summary of `amc report --executive` and the Markdown report written with each run print one line that starts with "Public log anchor". The phrase keeps it apart from the trust root's UNANCHORED, which means an unpinned monitor key.
- `amc init` prints one line while no log is configured: the ledger has no public log anchor, anchoring is optional, it sends a digest and never content, and the guide is `docs/PUBLIC_ANCHORING.md`. It makes no network call and asks nothing.

The anchor state belongs to the workspace when it is displayed, not to the run, so it is not added to the run JSON, its hash or its seal, and no report schema changed. The Markdown report file is the exception to "display time": it carries the line as the state when the file was written, worded as `- Public log anchor, checked by this workspace when this report was written (run amc verify all for the state now): <state>`, because the file is unsigned and can be forwarded, so a reader must see that this workspace made the check and how to repeat it. An evidence bundle (`amc bundle export`) writes its own `run.md` from the run report it carries, without that line, so no signed bundle manifest, and no certificate built from a bundle, carries an anchor statement. To know the anchor state now, run `amc verify all`.

### What AMC depends on

- The log: a Rekor v2 shard reachable over HTTPS, and its checkpoint origin and public key pinned in the operator's signed trust list. Sigstore rotates shards and keys through its TUF repository; the operator adds a new shard as a new trust-list entry and keeps old entries while old anchors must still verify.
- A time authority: Rekor v2 records no time, so every anchor needs an RFC 3161 token from a TSA configured in `time.tsa` and pinned in `timestampAuthorities`.
- Network egress from the machine running Studio to both, under the same egress decision as TSA requests (`decideEgress`).

### When the log is unreachable

`anchorCheckpoints` fetches the time token first, so it never submits an entry it cannot complete. A failed or timed-out submission (30 seconds) is returned to the scheduler as a failure and retried on a later tick; nothing is reported as anchored without verification. Scoring, verification and ledger writes do not wait for the log. Until an anchor is stored, the outputs above say "unanchored"; an older verified anchor keeps covering the checkpoint it names.

### Availability objective and cost

- Availability: the log operator's own statement is an "SLO of 99.5% availability ... monitored by an oncall team". Source: Sigstore's logging overview, https://docs.sigstore.dev/logging/overview/, read 2026-12-08. AMC's code targets the Rekor v2 API (`src/transparency/anchors/rekorV2.ts`). These are the log operator's statements, not AMC measurements. The owner should confirm that the objective applies to the Rekor v2 shard before accepting this record.
- Cost: no price is stated for the public instance (the log operator's own page, Sigstore's logging overview, https://docs.sigstore.dev/logging/overview/, read 2026-12-08). A public instance may also rate-limit; that page does not say so, and the owner should confirm it in the operator's terms of use. Each anchor is one HTTPS request and one permanent public entry, plus one TSA request. With `anchorEvery: daily` (the default) that is at most one entry per configured log per day. A self-run Rekor v2 shard moves the cost to the operator's hosting.

### The trust boundary setting

- The declarative schema default for `security.trustBoundaryMode` is now `isolated`, matching what every first-run command writes. The runtime default in `src/workspace.ts` stays `shared`: a workspace configuration that declares nothing, or declares `shared`, keeps reading as the weaker claim, and `amc doctor` keeps warning. Flipping the runtime default would turn a missing or explicit `shared` into a clean `isolated` claim, which fails open.
- The setting is the operator's declaration that agents cannot reach AMC home. AMC records it and checks its signature; it does not enforce it. Process isolation of the signing key is the notary mode (`trust.mode: NOTARY`, [NOTARY.md](../NOTARY.md)), which this record does not change.

This record therefore does not make a new workspace "isolate its signing key"; that part of the request is not met. What it delivers is a truthful default, truthful docs and a visible anchor state.

## Consequences

- **Positive**: verify and score output state whether an independent public record backs the ledger, without sending anything off the machine.
- **Positive**: the declared default matches what users actually get, and the docs no longer claim the setting moves or protects keys.
- **Negative**: a workspace stays unanchored until the operator configures a log, pins its key and a time authority, and runs Studio's scheduler.
- **Negative**: anchoring depends on a free public service with a stated objective and no contract.
- **Neutral**: `tests/transparency/publicAnchorStatus.test.ts`, `tests/transparency/publicAnchorLifecycle.test.ts` and `tests/verifyAllNotConfigured.test.ts` pin the status, the verify check and the fail-closed cases.
