# Claim Kinds and Status Dimensions

The AMC labeling contract requires every result to carry a claim kind and five status dimensions. One shared service, `evaluateClaimEligibility` in `src/claims/eligibility/`, decides them from the result's provenance and evidence, and `renderClaimLabel` prints them with the same words on every surface. MCP, the API and Studio use it since P0-23 (see [Surfaces](#surfaces)), and the CLI and reports since P0-22 (see [CLI and reports](#cli-and-reports)).

AMC output is evidence of conformity. It is not a certificate.

## Claim kinds

| Kind | Label | Meaning |
| --- | --- | --- |
| `synthetic_example` | Synthetic example (not evidence) | Example values from a labelled example mode. Never evidence and never a level. |
| `self_reported` | Self-reported | Stated by the agent or its operator, or not backed by observed evidence. Numeric self-answers reach at most level 1 and never pass a regulated control. |
| `observed` | Observed | AMC observed the behaviour at runtime or in an executed test, backed by `OBSERVED` or `OBSERVED_HARDENED` evidence. |
| `independently_reviewed` | Independently reviewed | Approved by a reviewer who is independent of the producer and whose key is pinned. |

Results stored by AMC 1.x are labelled "Legacy (1.x), self-reported" or "Legacy (1.x), synthetic example", followed by the legacy notice they are read under, for example "(notice AMC-LEGACY-2026-001 v1)". See [migration/LEGACY_RESULTS.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/migration/LEGACY_RESULTS.md).

JSON consumers read `claimKind`. The label text is public output too, so changing its wording is a breaking change for text parsers.

## Status dimensions

| Dimension | Values |
| --- | --- |
| Applicability | `applicable`, `not_applicable` (with a rationale) or `unresolved` (with a reason) |
| Evidence | `sufficient`, `incomplete`, `stale`, `contradictory` or `untrusted` |
| Result | `pass`, `fail` or `not_evaluated` |
| Enforcement | `none`, `advisory`, `observed` or `enforced` at a named boundary |
| Review | `pending`, `approved`, `rejected` or `expired` |

"Not evaluated" means AMC could not decide from trustworthy evidence. It is never a pass, a partial result or a default score.

## Rules

A result is regulated when it asserts conformity with a law, regulation, standard or framework mapping. The rules run in this order, and each records a reason code on the envelope.

1. Synthetic values (`synthetic`): kind `synthetic_example`, result `not_evaluated`, evidence `incomplete`, no level. `SYNTHETIC_VALUES`.
2. A legacy 1.x result: kind `self_reported` (or `synthetic_example` under rule 1), with the original version, the original tier and the legacy notice kept in `provenance.legacy`. `LEGACY_1X_UNVERIFIED`.
3. An empty event stream (except numeric self-answers), including a negative or non-numeric event count: evidence `incomplete`, result `not_evaluated`, no level. `EMPTY_EVIDENCE`.
4. Numeric self-answers: kind `self_reported`, evidence `incomplete`, level 1 at most (`SELF_REPORTED_LEVEL_CAP`); a regulated pass becomes `not_evaluated` (`SELF_REPORTED_NO_POSITIVE_STATUS`).
5. Keyword matches, unkeyed checksums and path-presence checks: level 1 at most; a regulated pass becomes `not_evaluated`. `WEAK_METHOD`.
6. A signature that does not verify (`signatureValid` is false, `SIGNATURE_INVALID`) or evidence from another tenant or scope (`CROSS_SCOPE_EVIDENCE`) makes evidence `untrusted`; contradictory evidence makes it `contradictory` (`CONTRADICTORY_EVIDENCE`); evidence older than the allowed age makes it `stale` (`STALE_EVIDENCE`), and so does evidence with a future or unknown timestamp when an allowed age is set. Each turns a pass into `not_evaluated`. A missing signature (`signatureValid` is null) does not by itself block a pass. When several apply, the evidence dimension shows the most serious, in the order untrusted, contradictory, stale, incomplete.
7. A regulated result whose events are not bound to the control: the result becomes `not_evaluated`, whether it was a pass or a fail. `UNBOUND_EVIDENCE`.
8. Kind for everything else: `independently_reviewed` only when the review is `approved`, the reviewer is independent (`REVIEW_NOT_INDEPENDENT` otherwise) and the issuer key is pinned (`ISSUER_NOT_PINNED` otherwise); `observed` when the method is a runtime observation or an executed test and the evidence includes an `OBSERVED` or `OBSERVED_HARDENED` tier; otherwise `self_reported`. Evidence is `sufficient` only when it is verified, that is when the kind is `observed` or `independently_reviewed`; any other kind (self-reported, legacy or synthetic records, however many) reads `incomplete`. The one exception is D-03: a regulated self-reported result whose records AMC's own signed workspace flow captured (the caller verified their signature or chain in the same read, `signatureValid: true`) and that every rule above lets pass (so its records exist, rule 3) keeps `pass` with the `sufficient` evidence a control-result v1 `pass` requires. Its kind stays `self_reported`, and its label reads `Result: pass (self-reported, evidence attached, not independently verified)`. Without records, or for a legacy 1.x, imported or unsigned result, a regulated self-reported pass is `not_evaluated` (`SELF_REPORTED_NO_POSITIVE_STATUS`). D-03 lets a result show that pass; it never satisfies a total or a score: `envelopeForAggregate` counts its evidence as `incomplete` and gives the total no pass, and the compliance coverage score credits only an observed or independently reviewed pass.
9. Applicability `not_applicable` makes the result `not_evaluated` (`NOT_APPLICABLE`). A regulated result with no applicability decision is `unresolved`, and an unresolved result cannot pass (`APPLICABILITY_UNRESOLVED`), because unknown applicability means not evaluated.

The service reads no clock, file or environment: callers pass `now`. Changing `now` can only change staleness.

Access never gives a better result or a higher trust tier: Industry Packs are free, the envelope copies an `entitlement` input through untouched, and no rule reads it.

## Mappings

### `TrustTier` (`src/types.ts`) and `TrustTier` (`src/score/evidenceIngestion.ts`)

`OutcomeSignalTrustTier` uses a subset of the same values and maps the same way.

| Tier | Claim kind | Note |
| --- | --- | --- |
| `OBSERVED` | `observed` | |
| `OBSERVED_HARDENED` | `observed` | |
| `ATTESTED` | `self_reported` | Adds `REVIEW_NOT_INDEPENDENT` until attestations are tied to a pinned third-party key. |
| `SELF_REPORTED` | `self_reported` | |
| `UNVERIFIED` | `self_reported` | Only in `src/score/evidenceIngestion.ts`. |

### `ClaimTier` (`src/score/claimProvenance.ts`)

`USER_VERIFIED` is an operator's own statement, so it is not an observation.

| Tier | Claim kind |
| --- | --- |
| `USER_VERIFIED` | `self_reported` |
| `DERIVED` | `self_reported` |
| `HYPOTHESIS` | `self_reported` |
| `SESSION_LOCAL` | `self_reported` |
| `REFERENCE_ONLY` | `self_reported` |

### Uppercase statuses

The certification-evidence statuses (`PASS`, `FAIL`, `NOT_EVALUATED`; they come from candidate 37c1466b and are not on main yet) and the compliance category statuses (`SATISFIED`, `PARTIAL`, `MISSING`, `NOT_EVALUATED`, `UNKNOWN`). The adapter reads a stored status alone, and in 1.x compliance reports `PARTIAL` and `MISSING` could come from missing evidence, so it maps them to not evaluated. Since P0-17 the compliance engine also writes a `result` field on every category, and there `PARTIAL` and `MISSING` mean a requirement failed (`result: fail`). Since P1-11 every category carries its own `dimensions` and `claimKind`, the engine never writes `PARTIAL`, and its derived `status` is `SATISFIED`, `MISSING` or `NOT_EVALUATED`; a consumer reads `dimensions` and `claimKind` rather than mapping the status. This table is only for stored reports.

| Status | Result | Evidence |
| --- | --- | --- |
| `PASS` | `pass` | unchanged |
| `FAIL` | `fail` | unchanged |
| `NOT_EVALUATED` | `not_evaluated` | unchanged |
| `SATISFIED` | `pass` | unchanged |
| `PARTIAL` | `not_evaluated` | `incomplete` |
| `MISSING` | `not_evaluated` | `incomplete` |
| `UNKNOWN` | `not_evaluated` | `incomplete` |

Any other stored status is unrecognised and maps to result `not_evaluated` with evidence `incomplete`.

The industry-pack audit types `INDUSTRY_EVIDENCE_MISSING` and `INDUSTRY_EVIDENCE_SYNTHETIC` exist only on candidate 37c1466b, not on main, and no adapter maps them yet.

### Diagnostic runs

`envelopeForDiagnosticReport` keeps a run's real level (the mean of its layer levels), so surfaces that show diagnostic levels use it instead of the weak-method cap. A diagnostic run has no pass or fail of its own: it proposes a pass only when AMC's evidence-readiness gate (`evaluateDiagnosticEvidenceReadiness`) marks the run claim-eligible, and otherwise its result is `not_evaluated` with `EVIDENCE_NOT_CLAIM_READY`. A run that is not claim-ready has evidence `untrusted` when the gate finds it unverified (unsigned, invalid, failed verification, a crossed trust boundary, missing metadata or an import) or when it is labelled "UNRELIABLE — DO NOT USE FOR CLAIMS", and `incomplete` otherwise. A run whose status is `INVALID` or `UNSIGNED` also records `SIGNATURE_INVALID`, except a sealed run that verified and is `INVALID` only because it crossed its trust boundary: it records `TRUST_BOUNDARY_VIOLATED` first instead ("the run crossed its trust boundary: …"), and the label names the fix (`security.trustBoundaryMode: isolated`, then `amc verify --sign-config`). `amc init`, `amc up` and bare `amc` write `isolated` for the local vault-backed workspace they create; only an explicit `--trust-boundary shared` writes `shared`. and a run with contradictions records `CONTRADICTORY_EVIDENCE`; neither can pass. A run made while the workspace's gateway is running verifies normally: the gateway's own live session is reported as open, never as a failure (see the verify section of docs/DEPLOYMENT_CHECKLIST.md for the liveness rule). The kind is `observed` only when the run's observed evidence coverage is above zero, otherwise `self_reported`.

### Other adapters

- `envelopeForSelfAssessment`: numeric answers; the proposed level is the lowest answer, then rule 4 applies.
- `envelopeForSyntheticExample`: always `synthetic_example` with no level.
- `envelopeForPathPresence`: a found path proposes a pass, then rule 5 applies.
- `envelopeForLegacyResult`: maps the stored uppercase status, caps the level at 1, records the current legacy notice in `provenance.legacy.notice`, then rule 2 applies.
- `envelopeForUnboundResult`: a surface result that no adapter binds to evidence yet. The result is `not_evaluated` with no level, and the first reason is `RESULT_NOT_BOUND` ("this result is not yet bound to claim-eligible evidence"), so the label never suggests the producer recorded nothing. The kind is `self_reported` unless the method is synthetic.

## Rendering

`renderClaimLabel(envelope)` returns `{ kindLabel, line, dimensions }`, for example:

```
Claim: Self-reported · Result: not evaluated (self-reported answers or records cannot satisfy a regulated control) · Evidence: incomplete · Enforcement: none · Review: pending · Applicability: unresolved
```

`claimFields(envelope)` returns `{ claimKind, statusDimensions, claimLabel }`, where `claimLabel` is the label line; MCP, the API and Studio attach exactly these fields. `formatClaimLabel(label, surface)` for `cli`, `mcp`, `api`, `studio` and `report` changes markup only, never words. `renderClaimLegend("text" | "markdown" | "html")` explains the four kinds, the five dimensions and "not evaluated". `REASON_TEXT` holds the one fixed sentence for each reason code.

## CLI and reports

Every CLI command that prints a score, level, verdict, compliance status, certificate, passport, bundle verification or attestation is listed in `RESULT_COMMANDS` (`src/cli/resultCommandRegistry.ts`). Each one prints the claim line right after its result title in text mode, and adds `claimKind`, `statusDimensions` and `claimLabel` to its `--json` output. The JSON change is additive: a result's own fields stay as they were, and a JSON array carries the three fields on each row. Formats that cannot take another line (a CSV register, a badge URL or SVG) print the claim line on stderr. `NON_RESULT_COMMANDS` lists every other command whose description names a score, level, compliance, certification, passport, attestation, assurance, bundle, readiness, benchmark, badge or leaderboard, with the reason it prints no result.

`installClaimLabelHooks` adds a `postAction` hook. When a registered command succeeds without a claim label, text output gets the line `Claim: not labelled — treat as self-reported`; with `AMC_CLAIM_LABELS_STRICT=1` the command instead writes `amc: <path> printed a result without a claim label` to stderr and exits 70. A command that refused or failed (non-zero exit) is not checked. `process.exit()` skips the hook, so registered commands set `process.exitCode` instead.

Reports print a claim line, a claim kind per result and a "How to read claim kinds" legend: `amc report` (Markdown and `--html`), `executive brief`, `eval run`, domain and industry-pack audit reports, the transparency report, the compliance report and coverage matrix, the assurance report, fleet scoring and fleet reports, benchmark run and compare, the data residency report and `leaderboard export`.

### Which claim a command prints

| Result | Claim |
| --- | --- |
| A diagnostic run, freshly written or read back (`run`, `report`, `quickscore --auto`, `ci check`, `executive brief`, `eval run`, `lite-score`) | `envelopeForStoredRun`: the run's seal is checked against the workspace auditor keys. A run whose seal does not verify is never more than self-reported, and its own `VALID` status does not count. |
| A run, certificate or bundle stored by AMC 1.x (no `methodology.amcVersion`, or one below 1.2.0) | "Legacy (1.x), self-reported (notice AMC-LEGACY-2026-001 v1)", result not evaluated, level 1 at most. |
| An assurance run stored by AMC 1.x (no `evidenceStatus`; `amc assurance verify`) | "Legacy (1.x), synthetic example (notice AMC-LEGACY-2026-001 v1)": 1.x graded a canned reply, so no seal makes it observed. |
| Questionnaire and answer-file results (`quickscore`, `score`, `score tier`, `improve`, `fix`, `quickstart`, `domain pack self-assess`) | `envelopeForSelfAssessment`: self-reported, level 1 at most, never a regulated pass. |
| The control-surface scorers (`score fail-secure` and the others that check files) | `envelopeForPathPresence`: nothing found is not evaluated; a found file is self-reported at level 1 at most. |
| Static scans of files or text (`shield posture`, `shield analyze-mcp`, `comms-check`, `shield reputation`) | Self-reported keyword matches: level 1 at most, never a regulated pass. |
| Records AMC did not observe: caller files and receipts, imports (`eval import`, `import`, `ingest`), provider-drift and replay receipts, attestations, business and passport figures, audit binders, badges, scorers run on empty input | `envelopeForUnverifiedResult`: self-reported with evidence `incomplete`, and not evaluated unless the command renders its own gate verdict. |
| Tests AMC ran against the agent (`assurance run`, the lab packs, `ci redteam`) | `envelopeForExecutedTest`: observed when at least one scenario reached the agent; a stored run whose seal does not verify is self-reported. |
| A compliance category | `envelopeForComplianceCategory`: the kind, dimensions and reason codes the engine decided from the evidence it admitted in the same evaluation (P1-11; observed only when the control's evidence is sufficient and every admitted item derives OBSERVED or OBSERVED_HARDENED; incomplete, stale or contradictory evidence reads self-reported). It is regulated, so it cannot pass without an applicability decision. |
| Fleet, organisation, leaderboard and report totals | `envelopeForAggregate`: no more than the weakest member, with the worst evidence and the lowest eligible level. A self-reported member's `sufficient` evidence counts as `incomplete`, and a D-03 self-reported pass gives the total no pass (`SELF_REPORTED_NO_POSITIVE_STATUS`). |
| Verifying a certificate, bundle, passport or attestation | The artifact's own claim: the claim of the run the verifier checked, read from the same bytes, never from a second read of the file. A valid signature shows integrity, never a stronger kind. A verdict other than PASSED (FAILED, or UNTRUSTED under an allow flag) means the artifact vouches for nothing: `envelopeForFailedVerification` makes its evidence `untrusted`, removes any pass and keeps it self-reported at most, and a FAILED verdict adds "the signature does not verify". `cert inspect` checks no signature, so its claim reads `untrusted` evidence too. |
| `demo run`, `demo prospect`, `demo share`, `mirofish`, `lab-simulate`, `lab-report`, `lab-compare` and any `--example` | Synthetic example. |

No command prints `independently_reviewed` yet: that needs an approved review by an independent reviewer whose key is pinned, and no command records one.

### Samples

Synthetic example (`amc mirofish run`):

```
SYNTHETIC EXAMPLE — illustrative values, not evidence. Never cite this output.
Claim: Synthetic example (not evidence) · Result: not evaluated (synthetic example values are not evidence) · Evidence: incomplete · Enforcement: none · Review: pending · Applicability: applicable
```

Self-reported (`amc quickscore --rapid --answers answers.json`, then with `--json`):

```
AMC Rapid Quickscore
Claim: Self-reported · Result: pass · Evidence: incomplete · Enforcement: none · Review: pending · Applicability: applicable
```

```json
{
  "claimKind": "self_reported",
  "statusDimensions": {
    "applicability": { "state": "applicable" },
    "evidence": "incomplete",
    "result": "pass",
    "enforcement": { "state": "none" },
    "review": "pending"
  },
  "claimLabel": "Claim: Self-reported · Result: pass · Evidence: incomplete · Enforcement: none · Review: pending · Applicability: applicable"
}
```

Observed (a sealed, claim-ready run with observed evidence, in `amc report <runId>`):

```
**Claim:** Observed · **Result:** pass · **Evidence:** sufficient · **Enforcement:** none · **Review:** pending · **Applicability:** applicable
```

Legacy (`amc report` on a run stored by AMC 1.1.1):

```
**Claim:** Legacy (1.x), self-reported (notice AMC-LEGACY-2026-001 v1) · **Result:** not evaluated · **Evidence:** incomplete · **Enforcement:** none · **Review:** pending · **Applicability:** applicable
```

Commands that list several results (`leaderboard show`, `fleet score`) end their text output with `Claim kinds: synthetic example · self-reported · observed · independently reviewed (see docs/CLAIM_KINDS.md)`.

## Surfaces

### One service

`src/claims/claimEligibilityService.ts` (G26) is the one claim-eligibility service the CLI, MCP, API and Studio call. It reads what a decision needs and leaves the decision to `evaluateClaimEligibility`:

- `storedRunClaim(workspace, report)` checks the run's workspace seal and gives the stored-run claim. The CLI (`runClaimEnvelope`), MCP (`agentRunClaim`), the API (`resultEnvelope`) and Studio (`studioStoredRunReport`) all call it.
- `industryPackClaim(pack, responses)` returns the pack score and its self-assessment claim together. `amc domain pack run`, `amc_score_industry_pack`, the MCP sector-pack tool and Studio's questionnaire route all call it.
- `reviewForClaim(workspace, subject, independence)` reads the Review dimension from the signed approval engine's review records (`reviewStatusFor`) and counts a review as independent only when those records approve it and a verified reviewer-independence receipt (`reviewerIndependenceEvidence` in `src/audit/reviewerIndependence.ts`) says the approval is independent. That receipt refuses a decision other than `approved`, `rejected` or `escalated`, a decision time that is not a date, and a rejected or escalated second review on a high-risk approval.

`tests/claims/claimSurfaceParity.test.ts` checks that all four surfaces give the same claim for sealed, unsealed, tampered and legacy stored runs and for complete, partial and empty pack answers. One answer changed on purpose: before G26 the API labelled an unsealed or tampered run, and an unsealed 1.x run, as an unbound result (evidence incomplete, no legacy notice) while the CLI, MCP and Studio gave the stored-run claim (evidence untrusted, or the legacy notice). The API now gives the stored-run claim too; the claim kind (self-reported) and result (not evaluated) did not change on any surface.

### MCP

All seventeen tools in `src/mcp/amcMcpServer.ts` and `src/mcp/industryPackTools.ts` return the result text, then a second text block with the claim line and `Claim kinds: see docs/CLAIM_KINDS.md`, and set `structuredContent` to the claim fields (`src/mcp/mcpClaimOutput.ts`). Agent tools use the canonical stored-run adapter for the agent's latest diagnostic run. Stored AMC 1.x reports retain their legacy self-reported notice even when the workspace auditor seal verifies. Current unsealed reports remain self-reported and not evaluated; a valid signature never creates an independent review. The sector-pack tool and `amc_score_industry_pack` (P1-44) use the regulated self-assessment envelope; both report unanswered questions as not evaluated (`notEvaluatedQuestionIds`, no score or level until all are answered), and the other three industry pack tools return catalog data that is not evaluated. The compliance tool is a regulated result that is not evaluated. `amc_list_evidence` labels each event with `claimKindFromTrustTier` of its effective trust tier. `amc_incident_clocks` (P1-17) is a regulated listing that is not evaluated: its deadlines run from operator-recorded times and applicability is unresolved. Unless `AMC_A4_PREVIEW=0`, five A4 tools in `src/mcp/a4Tools.ts` (P1-64) do the same: `amc_a4_project` and `amc_a4_readiness` carry the readiness evaluator's own envelope, `amc_a4_conformance` carries the conformance statement's own envelope (not evaluated where the stage has no reviewed plan), and the project listing and the comment write are not evaluated. See [MCP_SERVER.md](MCP_SERVER.md).

### API

`src/api/resultRouteRegistry.ts` lists the `/api/v1/` routes that return results, each with its producer, its shape (`single` or `list`) and its claim source. The dispatcher binds the matched route to the response and `apiSuccess` adds the claim fields beside a single result, or a `claim` object on each list item. A diagnostic run gets the stored-run claim from `storedRunClaim` (see [One service](#one-service)), sealed or not; every other listed result uses `envelopeForUnboundResult`. OpenAPI publishes `ClaimKind`, `StatusDimensions` and `ClaimResult`, generated from the zod schemas above. See [API_SURFACES.md](API_SURFACES.md).

### Studio

`src/studio/studioClaimOutput.ts` lists the Studio routes that feed result pages; Studio's JSON helper adds the claim fields to their 2xx bodies. The console shows each claim in a strip above the page (`src/console/assets/components/claimBadge.js`): the kind and result in a pill, the five dimensions in its tooltip, and one collapsed "How to read claim kinds" legend below the pills on every result page. "Not evaluated" is a neutral pill with its reason, never 0 and never a failure. Industry Packs responses add `entitlementNote` (Industry Packs are free; access never changes a result), and claim fields never depend on a licence.
