# Compliance Maps

AMC compliance reports are **evidence-linked signals**, not legal certifications.

## What It Does
- Loads signed `.amc/compliance-maps.yaml` (+ `.sig`).
- Evaluates deterministic requirements per category:
  - required evidence event types with minimum OBSERVED ratio
  - required assurance pack score thresholds
  - required absence of denylisted audit events
- Produces, per category, the five status dimensions (`dimensions`: applicability, evidence, result, enforcement, review), a derived `claimKind`, the `admitted` and `rejected` evidence refs with reasons, `notEvaluatedReasons`, and `result` and `evidence` copied from the dimensions. The decision table is in [catalog/CONTROL_RECORD.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/catalog/CONTROL_RECORD.md#status-dimensions).
- Keeps a derived `status` for one more minor release: `SATISFIED` (result `pass`), `MISSING` (`fail`) or `NOT_EVALUATED` (`not_evaluated`). It never emits `PARTIAL` or `UNKNOWN`; those appear only in reports written by earlier versions.
- Includes exact evidence references (event IDs/hashes, run context) and a "what to collect next" checklist.

## Evidence Binding and Not Evaluated
Each requirement runs through the catalog evidence evaluator (`evaluateControl`, P1-11). A record counts only when all of these hold; otherwise it is rejected with a reason and the requirement is **not evaluated**, never a pass:
- **Verified in the same read.** Ledger records count only when the whole hash chain verifies and its head carries the workspace monitor-key signature; binding fields are read from the bytes the chain covers, and a record whose receipt does not verify, or commits to another record, is rejected. The monitor key is the workspace's own, so this is a local audit trail, not a portable verdict. Every report re-verifies the whole chain from its bytes: a cached verified head would not notice an earlier row whose bytes changed while its stored hash did not.
- **Bound to the control.** The event's `meta.controlIds` names the mapping id (for example `"controlIds": ["nist_map"]`), or the event is an `audit` whose audit type is listed in the requirement's optional `auditTypes`. An event of a listed type that names no control is coincidental and counts for nothing.
- **Belongs to the subject.** `meta.agentId` must equal the reported agent; an event without an agent id belongs to nobody (it is not credited to `default`). Workspace `system` session events (diagnostic findings) count as positive evidence only for a mapping with `binding: { scope: workspace }`; for the default agent scope they can only fail a control.
- **Comes from an admitted producer.** Only AMC runtime evidence is admitted. Events whose `meta.source` marks them as imported (`eval_import`, `import`, `watch`, `attested_ingest`, chat exports), manual (`manual`, `operator`, `feedback.ingest`), external (`webhook`) or synthetic (`dogfood-maturity`, `meta.provenance: dogfood`, `meta.claimKind: synthetic_example`) leave the requirement not evaluated with evidence `untrusted`. Too few OBSERVED events for `minObservedRatio` is also `untrusted`.
- **Inside the window and fresh.** Events outside `--window` are not read, and records more than 30 days older than the window end are `stale`.
- **Same tenant.** A record that names a `tenantId` is another tenant's evidence (`cross_tenant`): a single workspace records no tenant.

Per requirement:
- `requires_evidence_event`: sufficient on control-bound runtime evidence; otherwise not evaluated. Admitted allow and deny records for one tool call id are `contradictory`, and a requirement met only by self-reported records never passes.
- `requires_assurance_pack`: reads only sealed assurance reports that verify against the workspace auditor key, whose run passed its own ledger integrity check (`status: VALID`, `verificationPassed: true`) and that measured something; a hand-written, unsealed or integrity-failed report is not evaluated (`untrusted`). A pack whose scenarios were all inconclusive is not evaluated, and so is a passing pack with any inconclusive scenario (a partial measurement cannot pass). A sealed run below `minScore` or above `maxSucceeded` fails.
- `requires_no_audit`: a denied audit type from the agent or the `system` session fails, and so does a policy finding that a diagnostic run read from the agent's own signed rows. With no AMC runtime activity for the agent in the window it is not evaluated: absence of violations proves nothing. A denied audit type that was not admitted (an import, for example) still blocks a pass.

Per category: any failed requirement fails it (`MISSING`); a pass needs every requirement to pass; otherwise it is `NOT_EVALUATED`. Its claim kind is the weakest of its requirements', and its evidence the worst. Missing or invalid map signatures make every category `NOT_EVALUATED` with evidence `untrusted`.

**No category can pass in this version.** The report does not read a compiled plan, so it does not know which controls apply to you: applicability is always `unresolved`, and a category with complete evidence is still `NOT_EVALUATED`. A failure is still shown as a failure. Compiling or activating a plan does not change this report.

**A violation is the same in the report and in the export.** `amc run` reads the recorded text of an agent and writes a `POLICY_VIOLATION` finding when it matches a policy pattern. The finding names no agent; the signed rows it was read from do. The report, the validation package and the GRC export attribute it through those rows, by one rule. Until 23 December 2026 the export counted such a finding and the report did not, so a category that names `POLICY_VIOLATION` (SOC 2 Privacy, GDPR Art. 5 purpose limitation and others) can now read `MISSING` where it read `NOT_EVALUATED` before. Saved reports are not changed.

Coverage: only an observed or independently reviewed pass earns credit (a self-reported pass counts as not evaluated); `PARTIAL` and `UNKNOWN` earn nothing, and `NOT_EVALUATED` earns 0 and stays in the denominator. `coverage.score` is `null` when no category was evaluated, and the CLI prints `Coverage: not evaluated (0 of N categories passed or failed)`. A report is evidence of conformity, not a certification.

## Examples of built-in framework families
- `SOC2` (Trust Services categories)
- `NIST_AI_RMF` (Govern/Map/Measure/Manage)
- `ISO_27001` (high-level control families)
- `ISO_42001` (ISO/IEC 42001:2023 AIMS clauses 4-10 + ISO 42005 Impact Assessment + ISO 42006 Conformity Evidence)
- `EU_AI_ACT` (Regulation (EU) 2024/1689 — high-risk AI obligations: Arts. 9-15, 17, 27, 72, 73, 86)

AMC intentionally avoids legal-claim language and does not infer unseen controls.

## Commands
- `amc compliance init`
- `amc compliance verify`
- `amc compliance report --framework SOC2 --window 14d --out .amc/reports/soc2.md`
- `amc comply risk-classify --employment --json`
- `amc comply risk-classify --guide` (six plain questions in a terminal: what applies to my agent)
- `amc compliance fleet --framework SOC2 --window 30d --out .amc/reports/fleet-compliance.json`
- `amc compliance diff <reportA.json> <reportB.json>`

## Review evidence in Studio

1. Open **Compliance** in Studio. Choose your framework, a station and a time period. Select **All stations** for the full set of mapped checks.
2. Select **Show evidence**. Confirm that the report names the agent and framework you chose. The workspace comparison uses the same filters and cutoff time.
3. Open a check for the reason, evidence references and what to collect next. A gap means a measured check failed. **Needs evidence** means AMC could not assess it. **No score yet** means no check was evaluated.
4. If there are no mapped checks, broaden the filter. An empty list says nothing about your obligations. Ask a qualified reviewer which instruments apply to the task and jurisdiction.

Station tags group checks for navigation. They do not decide legal applicability. Mappings remain experimental. A verified signature protects the record and identifies its signer. The signer and a reviewer can still be wrong.

## Reporting API

The Studio read routes accept one value per filter. Get the available names and station IDs from `GET /compliance/verify`. Try `GET /compliance/report?framework=HIPAA&station=health&window=14d&agentId=default`. Omit the station to include every mapped check. When the window is omitted, the report defaults to 14 days and the fleet route defaults to 30 days. Omit the framework to use SOC 2. AMC refuses unknown names. To compare the fleet, pass the same framework, station and window to `GET /compliance/fleet` and copy the report’s `windowEndTs` into the query. Its value is the last included millisecond. Studio hides a comparison if either end of the period differs.

The event percentages cover this agent across all stations and frameworks in the period. The self-reported tier includes records that lack a verified chain. It does not identify who wrote a record.

Send options for report, fleet and comparison requests in the JSON body. A query string with options is rejected. For a new file, send `POST /api/v1/compliance/report` with a relative workspace path. Pick a fresh name for each report.

```json
{
  "framework": "HIPAA",
  "station": "health",
  "agentId": "default",
  "window": "14d",
  "outFile": "out/health-review.json"
}
```

Use `.md` for Markdown or `.json` for JSON. The API cannot replace an existing file. The comparison endpoint accepts two regular, unlinked JSON report files inside the workspace, each at most 16 MiB. Protected workspace folders stay private.
