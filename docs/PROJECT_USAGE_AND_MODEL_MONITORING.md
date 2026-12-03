# Project costs and predictive model outcomes

## Reconcile charges at historical rates

Use `amc observe prices import rates.json` to record a project price book and obtain its revision. `amc observe prices reconcile usage.json --project support --revision DIGEST` prices a bounded array of attempts using those exact rates. The import is a local operator action. Keep the revision with the run or budget decision.

```json
{"schema":"amc.price-book/v1","project":"support","source":"example contract","rates":[{"provider":"local","model":"support-v1","effectiveMs":1,"currency":"USD","inputPerMillion":"2","outputPerMillion":"4","cacheReadPerMillion":"0.5"}]}
```

```json
[{"project":"support","attemptId":"attempt-one","provider":"local","model":"support-v1","atMs":2,"inputTokens":10,"outputTokens":20,"cacheReadTokens":4,"reasoningTokens":3}]
```

The sample costs USD 0.000094. Four cache-read tokens are part of the ten input tokens. Three reasoning tokens are part of the twenty output tokens. A source-reported USD amount, including zero, takes precedence. Unknown rate, currency, token count or cache rate yields an unpriced attempt. Provider and model must both match exactly. Changed rates can take effect within the day. The response shows reported and estimated subtotals separately and counts unknown attempts. Identical retries share one attempt ID. A late receipt may fill a previously unknown token count or actual charge. AMC combines compatible fields and settles the attempt once, including when the actual arrives first. A contradictory recorded value with the same ID requires explicit reconciliation.

## Join delayed actuals

A tracked workspace owner can run `amc observe model cohorts study.json --project support --session-token-file "$OPERATOR_SESSION"`. Use an authorized local export containing a single named model/version, baseline and current windows, an as-of time, a minimum group size, a list of categorical feature names, and prediction and actual rows. All times are epoch milliseconds. The schema is `amc.prediction-study/v1`. Rows identify their project, model, version, prediction ID and observation time. A prediction includes its cohort plus a string class or numeric value. An optional failed-trace ID records an explicit downstream association.

The report measures accuracy for classification or mean absolute error for regression over the available labels, and shows labeled and pending denominators. It computes categorical total variation and missingness separately. Regression predictions use the two-sample Kolmogorov–Smirnov distance, ranging from zero for equal empirical distributions to one for disjoint ranges. Optional `numericFeatures` name numeric values in each prediction’s `numbers` map and use the same calculation. Sparse groups retain missing denominators and suppress the distance. Repeating the analysis with a later as-of time admits late labels. Conflicting labels require correction. Sparse cohorts are suppressed. An association with a failed trace gives a count of linked traces, without establishing a cause. The read-only command uses the local file and makes no model or provider calls. The test suite contains complete classification and regression fixtures.

## Explore embeddings and review supplied explanations

`amc observe model neighbors vectors.json --project support --anchor case-a --seed 22 --session-token-file "$OPERATOR_SESSION"` selects a deterministic bounded sample. Each returned row includes coordinates for display and its Euclidean distance from the anchor in the original feature space. The result binds the feature order, source snapshot, model version, seed and selected IDs. Each row includes an `inputDigest` binding project, model version, example ID, ordered features and original vector. A supplied explanation travels with its method only when its `sourceDigest` matches that exact row and its model version and feature names agree. Add `--html > neighbors.html` for a standalone plot and keyboard-accessible table. The JSON and HTML views use the same ordered example IDs and membership digest.

## Approve aggregate group comparisons

Use pre-aggregated counts, a stated purpose and basis, a source population digest, the current model version, a reference group and a minimum publication denominator. The requesting owner runs `amc observe model groups propose`. An independent reviewer runs `groups request` on those same bytes and obtains the normal bound approval quorum. The original reviewer then runs `groups file-review`. A tracked owner or auditor can run `groups report` while the exact authorization is current. Each subcommand accepts `--help`.

The report gives selection rates, differences and ratios relative to the declared reference, plus true-positive rates where positive-outcome denominators suffice. Suppressed groups contribute no displayed names or rates. A zero reference rate makes a ratio unavailable. Changing group counts, purpose, threshold or model version requires a new approved use. These are descriptive comparisons of supplied counts.
