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

## Compare observed project spend

A tracked workspace owner can compare retained Watch charges for one project and agent. Choose a completed interval of up to seven days. AMC compares it to the immediately preceding interval of equal length, using charge end time and half-open boundaries. Watch has no production/synthetic discriminator for billing rows. The charge population therefore requires `--traffic all-recorded`. The dedicated MCP trace reader has no billing permission.

```sh
amc trace research cost-anomaly --agent support-bot --project support --traffic all-recorded \
  --from "$START_MS" --until "$END_MS" --max-receipts 128 --increase-percent 50 \
  --session-token-file "$OWNER_SESSION_FILE"
```

The percentage is a rule for observed net USD spend. The default is a 100% increase. An increase from 1 to 1.50 meets a 50% threshold. Each window reports observed calls, failures, source-reported amounts, estimates, amounts with an unclassified basis, credits, measured zeros and unpriced calls. Percentage comparisons need a positive baseline and comparable source-reported spending in both windows. An empty window, missing price, incomplete aggregate, unresolved historical bill, unassigned project or mixed price basis withholds the finding. A zero or credit balance still permits an absolute difference when both windows are comparable. The result describes the recorded workload; traffic volume alone can explain an increase.

An increase lists up to ten provider/model contributors by observed dollar change. Each window and contributor includes example cost-record IDs and content digests. The window digest covers all attributed records in that window. Reading again after Watch receives a late bill can change the result and digest. These are local operational records. Independent invoice settlement requires provider billing evidence. The comparison preserves any existing source-reported negative adjustment and reports its subtotal separately. Ordinary token usage and the versioned rate book accept nonnegative prices. Compare explicit usage exports with `observe prices reconcile` when you need the digest of a contractual rate revision.

Watch binds the retained-history coverage marker to the exact records file. If age or capacity pruning removes a bill, the marker advances past the latest removed charge time. A window crossing that time withholds the comparison even when it contains reported charges. A bounded membership filter remembers trace families affected by eviction, including parents that arrive after their children were removed. A possible filter match withholds the comparison and is counted in `incompleteFamilyRows`. Collisions can reduce coverage in unrelated projects. With sufficiently many evictions the per-agent filter can saturate and withhold all verdicts. Legacy stores and mismatched coverage markers can show amounts. A complete comparison requires a fresh Watch history or a separately verified rebuild of the full history.

The research scan uses at most 256 candidate rows across both windows. It also counts out-of-window members of a selected trace family when needed to avoid double counting, and unassigned in-window rows against the same cap. An exceeded row budget returns no findings. The retained per-agent file is limited to 32 MiB and 50,000 rows. Readers need a currently valid owner login to receive results.

## Join delayed actuals

A tracked workspace owner can run `amc observe model cohorts study.json --project support --session-token-file "$OPERATOR_SESSION"`. Use an authorized local export containing a single named model/version, baseline and current windows, an as-of time, a minimum group size, a list of categorical feature names, and prediction and actual rows. All times are epoch milliseconds. The schema is `amc.prediction-study/v1`. Rows identify their project, model, version, prediction ID and observation time. A prediction includes its cohort plus a string class or numeric value. An optional failed-trace ID records an explicit downstream association.

The report measures accuracy for classification or mean absolute error for regression over the available labels, and shows labeled and pending denominators. It computes categorical total variation and missingness separately. Regression predictions use the two-sample Kolmogorov–Smirnov distance, ranging from zero for equal empirical distributions to one for disjoint ranges. Optional `numericFeatures` name numeric values in each prediction’s `numbers` map and use the same calculation. Sparse groups retain missing denominators and suppress the distance. Repeating the analysis with a later as-of time admits late labels. Conflicting labels require correction. Sparse cohorts are suppressed. An association with a failed trace gives a count of linked traces, without establishing a cause. The read-only command uses the local file and makes no model or provider calls. The test suite contains complete classification and regression fixtures.

## Explore embeddings and review supplied explanations

`amc observe model neighbors vectors.json --project support --anchor case-a --seed 22 --session-token-file "$OPERATOR_SESSION"` selects a deterministic bounded sample. Each returned row includes coordinates for display and its Euclidean distance from the anchor in the original feature space. The result binds the feature order, source snapshot, model version, seed and selected IDs. Each row includes an `inputDigest` binding project, model version, example ID, ordered features and original vector. A supplied explanation travels with its method only when its `sourceDigest` matches that exact row and its model version and feature names agree. Add `--html > neighbors.html` for a standalone plot and keyboard-accessible table. The JSON and HTML views use the same ordered example IDs and membership digest.

## Approve aggregate group comparisons

Use pre-aggregated counts, a stated purpose and basis, a source population digest, the current model version, a reference group and a minimum publication denominator. The requesting owner runs `amc observe model groups propose`. An independent reviewer runs `groups request` on those same bytes and obtains the normal bound approval quorum. The original reviewer then runs `groups file-review`. A tracked owner or auditor can run `groups report` while the exact authorization is current. Each subcommand accepts `--help`.

The report gives selection rates, differences and ratios relative to the declared reference, plus true-positive rates where positive-outcome denominators suffice. Suppressed groups contribute no displayed names or rates. A zero reference rate makes a ratio unavailable. Changing group counts, purpose, threshold or model version requires a new approved use. These are descriptive comparisons of supplied counts.

## Reconcile an itemized invoice with retained project charges

```sh
amc observe prices invoice statement.json --agent support-agent --project support \
  --session-token-file /private/owner.session --fx exchange-rates.json
```

Supply an itemized statement in this local interchange format. The project owner supplies each mapping to a Watch charge receipt ID. Leave `receiptId` null when the provider export has no defensible mapping. The service window uses charge-end timestamps in milliseconds and excludes the end. The declaration `complete` describes coverage of the stated provider, project, agent and period.

```json
{"schema":"amc.itemized-invoice/v1","id":"sample","projectId":"support","agentId":"support-agent","provider":"gateway","fromMs":1000,"untilMs":2000,"complete":true,"lines":[{"id":"line-1","receiptId":"record-1","atMs":1100,"amount":"0.025","currency":"EUR"}]}
```

For foreign currency, supply named conversion evidence with an inclusive start, exclusive end and USD per unit of original currency. USD amounts use an identity conversion. The report cites the input file digests and the applicable interval on each converted line. Each amount or rate supports up to 18 fractional digits. Receipt amounts use their exact stored decimal spelling. Each product and difference is evaluated with integer arithmetic. Service charges, zero-dollar items and negative credits retain their sign.

```json
{"schema":"amc.invoice-fx/v1","source":"approved-table-revision-2","rates":[{"currency":"EUR","fromMs":1000,"untilMs":2000,"usdPerUnit":"1.25"}]}
```

Identical duplicate invoice lines count once. Conflicting identifiers and overlapping rates require correction. Multiple distinct line items may refer to the same receipt. Missing rates, unassigned or missing receipts, estimates, incomplete statements and gaps in retained billing evidence withhold the full-period difference. Known matches and mismatches remain available for investigation. A zero net difference can include offsetting line discrepancies. This read-only comparison does not book a settlement or verify an invoice issuer. Production evidence depends on obtaining the provider's export and conversion table through the billing owner's approved channel.
