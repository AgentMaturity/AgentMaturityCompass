# Experiments

Experiments compare baseline vs candidate behavior against signed casebooks with deterministic scoring.

## Baseline vs Candidate

- Baseline: current config or explicit file
- Candidate: signed overlay file (`candidate.yaml` + `candidate.yaml.sig`)

Candidate signatures are mandatory; unsigned candidates are rejected.

## Workflow

```bash
amc experiment create --agent <agentId> --name "model-upgrade" --casebook <casebookId>
amc experiment set-baseline --agent <agentId> --experiment <expId> --config current
amc experiment set-candidate --agent <agentId> --experiment <expId> --candidate-file ./candidate.yaml
amc experiment run --agent <agentId> --experiment <expId> --mode sandbox
amc experiment analyze --agent <agentId> --experiment <expId> --out ./experiment-report.md
amc experiment gate-template --preset balanced --out ./experimentGate.json
amc experiment gate --agent <agentId> --experiment <expId> --policy ./experimentGate.json
```

## Sandbox Requirements

- `sandbox` mode is preferred
- high/critical risk cases require sandbox mode
- runs remain subject to leases/governor/toolhub/approval controls

## Evidence Binding

A casebook result is `passed`, `failed` or `unavailable`. A case with no execution evidence, no tool action receipt to verify (when `requireReceipts` is set) or no readable correlation ratio (when `minCorrelationRatio` is above 0) is `unavailable`: it is neither a pass nor a behavioural failure. Named `requiredToolActions` must match a recorded tool name exactly, and every tool action receipt is verified against the ledger. Tokens come from `measuredUsage`, so a total and its components count once and partial usage stays unknown.

Two evidence designs exist:

- **Bound trials** (API: `baselineTrialId` and `candidateTrialId` on `runExperiment`, with a pinned baseline configuration file). Each case counts only signed ledger rows whose `caseExecution` meta is exactly `{ v: 1, casebookId, caseId, caseSha256, trialId, configDigest }`. Only bound reports can pass a gate.
- **Legacy windows.** Every case sees the whole agent window and no case gets a cost. A same-agent baseline window ends where the candidate window starts, so both sides never read the same evidence. Legacy reports stay readable but are never promotion-eligible.

An empty casebook, or a run in which no case is determinate on both sides, is refused instead of sealed.

## Executed Trial Budgets and Receipts

The programmatic `trials.budget` seam accepts `createExperimentBudget` from `src/budgets/experimentBudget.ts`. Set `maxCostUsd`, baseline/candidate `maxRequestsPerExecution`, and whole-experiment `auxiliaryRequests` for proposer/judge work. Admission multiplies the full request plan by the largest valid auditor-signed `nativeUsdBounds` ceiling and refuses an unaffordable plan before any trial. Every native dispatch rechecks the exact request bytes, route, output bound and admitted bound digest. Catalog prices never authorize spend. Auxiliary model work must run through `budget.runStage("proposer", callback)` or `budget.runStage("judge", callback)` in the same process. Ordinary signed daily budgets continue to apply.

Each native request is admitted in the process that dispatches it. A retry on the same Studio coordinator restores prior reservations from its signed plan and verified case receipts before new work. See [Native trial resume](NATIVE_TRIAL_RESUME.md). Completed callbacks without admitted native requests are refused, and external transports and subprocess billing have no spend attestation. Reservations remain conservative after settlement, and only final provider-reported costs from closed verified sessions become measured spend. `budget.snapshot()` exposes per-stage and per-role costs with estimates separate and missing amounts left `null`.

Each executed trial's `resources` and `roleCosts` persist in the signed settlement and report. Receipts bind the exact case execution to recorded provider/model, encoder/adapter versions, parameter/catalog digests, actual system/tool commitments and dispatch state. Request-level signed stage reservations keep proposer, executor and judge costs separate, including mixed roles in one session. Endpoint identity remains explicitly unavailable; `configurationComplete` concerns system/tool commitments only. A prepared header does not establish dispatch or remote model identity.

## Stats Method

Experiment analysis is deterministic and reproducible. Rates, value points and statistics use only paired cases (determinate on both sides); the report counts cases, paired cases and excluded cases.

- fixed-seed paired bootstrap confidence interval (`95%`) over per-case value-point differences; fewer than two pairs is reported as `insufficient`, not as an interval
- `meanDifference`: raw difference of mean value points
- `effectSize`: standardized paired effect (Cohen's d_z), `null` when undefined (legacy reports stored the raw difference here)
- cost per success in tokens (`costUnit: "tokens"`), `null` when there is no success or usage is incomplete

No stochastic model judge is used.

## Gate Ergonomics

`amc experiment gate-template` scaffolds a policy JSON for consistent simulation gate setup:

- `strict`: tighter uplift/cost expectations
- `balanced`: sensible default for most upgrades
- `exploratory`: allows wider cost headroom while learning

`amc experiment gate` now prints threshold-by-threshold comparisons (uplift success, uplift value, cost ratio, regression policy) so pass/fail decisions are immediately interpretable in CI logs.

The gate and the bundle gate's `requireExperimentPass` share one evaluator, which returns `pass`, `fail` or `inconclusive`. A legacy report, fewer than `minPairedCases` paired cases (default 3), an insufficient interval and unknown cost are inconclusive; a zero baseline cost does not skip the cost check. `requireIntervalAboveZero` additionally requires the paired interval to exclude zero. Before deciding, `amc experiment gate` verifies the report seal, that the casebook is unchanged and that the experiment's candidate file is still admitted with the same digest. Its decision is `promote-candidate`, `keep-baseline` (the candidate fails policy) or `abstain` (the evidence cannot decide); only `promote-candidate` passes.

## Interpreting Uplift Responsibly

Use all three:
- uplift success rate
- uplift value points
- cost per success change

Avoid “win by cost-cutting only” regressions. Use `experiment gate` and CI value gates together.

The experiment report includes a no-hallucination disclaimer: conclusions are limited to measured signals and configured deterministic validators.

## Review repeated native trials across candidate configurations

Declare the ordered attempts for each candidate before comparing results. An array position is one repetition of the same held-out cases against the same baseline. Preserve a missing packet as `null`. Copy the configuration digests, casebook digest, partition digest and validation case IDs from the signed reports. Each file entry uses the decision packet's `sha256` field. The following example shows three slots, including a missing second repetition.

```json
{
  "schema": "amc.native-comparison/v1",
  "baselineConfigDigest": "<baseline SHA-256>",
  "casebookSha256": "<casebook SHA-256>",
  "partitionDigest": "<held-out partition SHA-256>",
  "caseIds": ["case_1", "case_3"],
  "arms": [
    {"candidateConfigDigest":"<first candidate SHA-256>","attempts":[{"file":"a1.json","sha256":"<a1 payload SHA-256>"},null]},
    {"candidateConfigDigest":"<second candidate SHA-256>","attempts":[{"file":"b1.json","sha256":"<b1 payload SHA-256>"}]}
  ]
}
```

Place each canonical decision packet beside the manifest. Supply the trusted signing public key obtained through the workspace's independent trust channel. Supply `--report-key` when a different key signed the source reports.

```sh
amc experiment packet compare attempts.json --key trusted-public.pem > comparison.json
amc experiment packet compare attempts.json --key trusted-public.pem --html > comparison.html
```

The offline review verifies both signatures and replays every recorded gate. Attempts must share the agent, experiment, policy, evaluator, executor identity, limits, mode, control configuration, casebook and held-out split. Unique trial IDs and report IDs prevent a repeated export from increasing the sample. The manifest defines the population. Packet exports alone cannot establish that an operator included every historical run.

Expand an attempt in the HTML to see each case's signed label, native outcome, reason, observation IDs and resource coverage. Candidate latency p50 and p95 use nearest rank across every recorded execution, including timed-out executions. Reported USD requires complete measured spend for that case attempt. Estimated subtotals are shown separately. Missing prices and a zero-success denominator withhold reported cost per success. Raw response text and independent judge labels are unavailable in these packets.

The review reports the original gate's pair count alongside the number of cases with determinate outcomes on both sides. For value points it averages the observed paired repetitions within each held-out case, then gives equal weight to each such case. The deterministic 95% percentile bootstrap resamples those case means. Fewer than two distinct paired cases yields an insufficient interval. Inspect the missing attempts, score coverage and within-case label disagreements when interpreting the observed difference. Each packet retains its historical release decision.

### Retry a Studio trial after a lost connection

Send the same request to `POST /experiments/{experimentId}/run` on one Studio server. Sign in as a local workspace owner or operator. Obtain the current session's `data.nativeCsrfToken` from `GET /api/v1/native-tasks/options`. Include the workspace session cookie, the configured Studio `Origin`, `Content-Type: application/json`, `x-amc-native-intent: task-workspace-v1` and `x-amc-native-csrf`.

```json
{
  "agentId": "default",
  "mode": "supervise",
  "executeTrials": {
    "providerId": "stub",
    "resumeKey": "support-validation-1",
    "limits": { "maxExecutions": 12, "concurrency": 1, "trialTimeoutMs": 30000 }
  }
}
```

Two clients signed in as the same operator may submit or retry this request. A disconnected client can reconnect with the same key. The coordinator checks the current operator before each native provider transmission and workspace tool action. The coordinator retains the signed plan, case receipts and report. A busy coordinator returns HTTP 409 with `Retry-After`. Reuse the original request after that delay. A different operator, route, casebook, input or budget conflicts with the existing plan. An unresolved provider dispatch requires reconciliation. An optional inline `executeTrials.budget` uses the CLI budget object's `maxCostUsd` and `maxRequestsPerExecution` fields. The response includes the budget receipt when supplied.

Keep the writable workspace on one machine. The resume lock checks local process liveness. The coordinator binds each claim to the hostname, resolved workspace path and local filesystem device and inode. A restored directory with a different identity requires reconciliation. Machine images can reproduce those identifiers, and copies made before a claim have separate ledgers. Independent writable hosts therefore require a shared transactional coordinator to control billing. Route other clients to the original Studio server. Profiles that issue a fresh delegated tool lease per request refuse keyed Studio runs because the native plan pins the original lease. Existing CLI and unkeyed runs remain available.
