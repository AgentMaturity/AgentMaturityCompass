# Forecasting

AMC forecasting is a deterministic, evidence-gated planning system for workspace, org node, and agent scopes.

## What It Is

- A signed forecast artifact generated from AMC evidence only.
- A short/mid/long horizon projection for maturity, integrity, risk indices, value dimensions, and operating indicators.
- An advisory trigger system tied to evidence refs and existing AMC actions.

## What It Is Not

- Not legal, financial, or operational certainty.
- Not an LLM judgement layer.
- Not a guarantee of future outcomes.

## Evidence Gating

Forecasts fail closed to `INSUFFICIENT_EVIDENCE` when policy thresholds are not met (for example low integrity index, low correlation ratio, too few observed runs, or high self-reported share). An observed run is a run that accepted evidence, most of it observed; a run that accepted no evidence never counts toward `evidenceGates.minObservedRuns`, whatever observed share its recorded events give it. Such a run adds no point to the integrity series, and the report says "not measured" for every value that the newest run did not measure.

When evidence is insufficient:

- AMC stores a signed artifact with explicit reasons.
- Numeric projection bands are withheld.
- Console shows an honesty banner instead of confidence-like output.
- No risk-index or value-regression advisory is raised from the withheld numbers while the workspace is in cold start (below).

### Cold start

A workspace is in cold start while its number of observed runs (runs that accepted evidence, most of it observed) is below the signed policy's `evidenceGates.minObservedRuns` (default 4), it has fewer runs that accepted evidence than that minimum (for an org scope: fewer scorecards), and every run in the look-back window is clean: it was signed, it verified (or failed only because the monitor key is not pinned), it stayed inside the trust boundary, and it had no invalid receipt. One clean run does not make an unclean history new: after a run that failed verification, crossed the trust boundary, had an invalid receipt or was unsigned, the critical advisory stays until that run leaves the look-back window or enough observed runs exist. A history with at least the minimum number of runs that accepted evidence, none of it observed enough, is not new, so it keeps its critical advisories; repeated baseline runs that accepted no evidence do not end cold start, because none of them is an observed run. In cold start, when every gate reason only says that little evidence exists yet, the forecast raises one `INFO` advisory, "Not enough evidence yet to forecast (n of m observed runs).", with the gate reasons in its detail, and no risk-index or value-regression advisory. The reasons that can be downgraded are `OBSERVED_RUNS_BELOW_MIN`, `CORRELATION_NOT_MEASURED` (no trace carried a receipt), and `INTEGRITY_NOT_MEASURED`. A gate gives that last reason when there is no run (for an org scope: no scorecard), or when the latest run's readiness says no evidence was accepted, no receipt failed, and the run verified or failed only because the monitor key is not pinned. Artifacts of version 1.1.1 and older say `INTEGRITY_BELOW_MIN:0.000<…` in the same case. A latest run that accepted no evidence but failed a check keeps `INTEGRITY_BELOW_MIN`.

Every other reason keeps the `CRITICAL` "Forecast blocked due to insufficient trusted evidence." advisory at any evidence level: a run in the look-back window that failed verification, crossed the trust boundary, had an invalid receipt or was unsigned, whatever its integrity index and whichever reasons it gives, `CORRELATION_BELOW_MIN`, `SELF_REPORTED_SHARE_ABOVE_MAX`, `UNVERIFIED_INPUT_IGNORED`, and any reason AMC does not know. Outside cold start nothing changes. Advisories written before this rule stay in the record as they were signed.

The console's agent page shows "Not yet scored." with the observed-run counts, and the button that runs a score, when the latest run has no accepted evidence and nothing says it is invalid or unverified. A run that is invalid, failed verification or carries an integrity warning keeps its red warning. Two cases differ on purpose. A fresh run whose status is INVALID only because the monitor key is not pinned, with no accepted evidence, reads "Not yet scored." rather than the red warning. A run whose traces carried no receipt has a correlation warning ("traces are SELF_REPORTED only"): the forecast counts its `CORRELATION_NOT_MEASURED` as missing evidence, but the agent page keeps the red warning, because any correlation warning keeps it.

## Deterministic Models

AMC uses fixed, interpretable methods:

- Theil-Sen robust trend estimator.
- MAD-based robust dispersion for prediction bands.
- EWMA for nowcast stabilization.
- CUSUM-based change-point detection.
- Windowed drift and anomaly rules.

No stochastic ML/LLM calls are used in forecast generation.

## Outputs

Each forecast artifact includes:

- Scope (`WORKSPACE`, `NODE`, `AGENT`)
- Policy hash and model version
- Status (`OK` or `INSUFFICIENT_EVIDENCE`)
- Time series + trend + prediction intervals
- Drift and anomaly findings
- Leading indicators with evidence refs
- ETA-to-target band (or `UNKNOWN` with reasons)
- Advisory summaries

Artifacts are signed and transparency logged.

## Commands

```bash
amc forecast init
amc forecast verify
amc forecast refresh --scope workspace
amc forecast latest --scope workspace
amc advisory list --scope workspace
amc advisory show <advisoryId>
amc advisory ack <advisoryId> --note "reviewed"
```

