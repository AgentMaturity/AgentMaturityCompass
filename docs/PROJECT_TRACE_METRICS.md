# Project trace metrics, monitors and recurring issues

A local workspace operator can compare the number of admitted spans, the fraction of known executions that failed, or the mean of the reported durations. Each immutable definition names the project, agent, traffic class, unit-producing operation, grouping, window length and minimum number of measurements. Preview reads from the same evaluator used by saved metrics, tabular output and threshold checks. The source is the strict trace projection. [Trace enrollment and safe fields](TRACE_PROJECTIONS.md)

## Define, preview and pin a metric

For example, save the following as `errors.json`. Use `synthetic_example` for the enrolled fixture. An explicitly signed fixture marker controls that class. An ordinary lease yields `unclassified`. Select `all` only when intentionally combining those populations.

```json
{
  "schema": "amc.project-trace-metric/v1",
  "name": "Support error rate",
  "agentId": "support-bot",
  "projectId": "support",
  "operation": "error_rate",
  "groupBy": "kind",
  "traffic": "synthetic_example",
  "windowMs": 60000,
  "minimum": 3
}
```

```sh
amc trace metric preview errors.json --end "$END_MS"
amc trace metric save errors.json
amc trace metric list --agent support-bot --project support
amc trace metric sample "$METRIC_ID" --agent support-bot --project support --end "$END_MS" --table
amc trace metric issues "$METRIC_ID" --agent support-bot --project support --end "$END_MS"
```

The interval is `[end − windowMs, end)` on the ledger's receipt clock. The maximum duration is seven days and the limit is 256 candidate receipts before filtering. An oversized window is refused in full. An optional uppercase semantic `kind` restricts the population. Grouping accepts `none`, `kind` and `status`, so attribute values and unbounded labels cannot create columns. Table and JSON values use the same calculation. The JSON also contains evidence references, payload and event hashes and a digest of the sampled references.

| Operation | Unit and denominator |
|---|---|
| `count` | Spans with a distinct scoped identity and one unambiguous retained revision. `measured` is the number counted. |
| `error_rate` | Fraction of known `ok` and `error` spans with `error` status. An `unset` status is unknown. |
| `mean_duration_ms` | Mean of valid, nonnegative end-minus-start intervals in milliseconds. A missing or reversed interval is unknown. |

An empty population yields `empty` and a null value. A known all-success population can yield a genuine zero error rate. A denominator below the declared minimum yields `insufficient`. An unavailable source row or conflicting source revisions in the population yields `incomplete`. Neither condition produces a threshold breach or recovery. Samples report rejected ambiguity, filtered-out receipts and unavailable rows separately. A revised definition receives a new ID. Existing monitor revisions keep their original metric ID.

## Evaluate a local monitor

Save a monitor definition like the following, replacing the example digest with the ID returned by `metric save`.

```json
{
  "schema": "amc.project-trace-monitor/v1",
  "name": "Support failures",
  "agentId": "support-bot",
  "projectId": "support",
  "metricId": "0000000000000000000000000000000000000000000000000000000000000000",
  "direction": "above",
  "threshold": 0.25,
  "owner": "Support",
  "delayMs": 5000,
  "breachWindows": 1,
  "recoveryWindows": 2
}
```

```sh
amc trace monitor save monitor.json
amc trace monitor check "$MONITOR_ID" --agent support-bot --project support --end "$END_MS"
amc trace monitor history "$MONITOR_ID" --agent support-bot --project support
```

A check measures the overall cell of one completed, nonoverlapping window. The explicit endpoint and reporting delay make the check reproducible. Consecutive qualifying windows build the configured streak. A gap or insufficient window resets the streak; existing open state persists. Thresholds use strict greater-than for `above` and strict less-than for `below`. Equality counts toward measured recovery. Rechecking a recorded end time returns the signed original, including after restart. Each new result indicates its transition, the owner via its pinned monitor definition, both revision IDs, its measured window, evidence references and the prior record digest. Local persistence failure fails the command. Monitor history accepts up to 1,024 windows per revision.

The evidence-bearing local history is the current delivery destination. Evaluation runs when the operator invokes the check. A recurring observation requires a scheduler invocation. External notification destinations have separate delivery requirements. The history verifies signatures and internal links. Independent detection of tail truncation needs an external checkpoint or exported witness.

Issue ranking groups execution errors by semantic kind inside the selected project, agent and population. The fingerprint is versioned. Results show frequency, distinct lease/trace pairs, last receipt time and up to five recent source references. These are recurring symptoms. A specific cause, impact, adjudication or link to a corrected release requires separate review. Cases with unavailable or conflicting source rows carry an incomplete result.

## Local research and reproducible comparison tables

`amc trace research` runs a bounded local read. Specify a project, agent, receipt-time interval, traffic class and maximum receipts. Triage groups execution errors and cites specific verified events. Coverage checks the expected semantic span kinds and distinguishes observed kinds from those absent in the window. Evaluator health needs a signed online job owned or readable by the tracked operator, in the same project and traffic class. Supply its ID with `--online-job` and the private approvals session file with `--session-token-file`. It reports counts for the selected receipt window and cites matching verified spans. The job and source digests identify its evidence. These checks charge zero provider cost. Ctrl-C cancels a scan, and a budget smaller than the eligible candidate population returns an explicit exhausted state without partial findings.

```sh
amc trace research coverage --project support --agent support-bot --traffic synthetic_example \
  --from "$START_MS" --until "$END_MS" --max-receipts 32 --expected-kinds AGENT,LLM,TOOL
amc bench harness-table --directory "$RUN_DIR" --report-sha256 "$TRUSTED_REPORT_DIGEST" --tsv
```

The second command operates on an existing local harness comparison output directory. Supply the SHA-256 of its exact `report.json` obtained through an independent trusted handoff. It verifies the retained manifest, checks declared target/task/repetition slots and artifact hashes and reconciles executable trial receipts with their oracle verdicts. The local table includes lane kind, unknown model usage, unavailable slots, inconclusive trials and observed pass/fail counts. JSON output includes the report, manifest and canonical table digests for another operator to compare. Table generation executes zero adapters and submits zero model requests. Source commits remain declarations supplied in the manifest. Publication, representative performance qualification and a paid head-to-head comparison require separate evidence.

### Dedicated project reader over MCP stdio

Give a dedicated local account only the `VIEWER` role and issue its time-limited [project and agent grant](PROJECT_TRACE_ACCESS.md). From that workspace, use `amc approvals login --username trace-reader --token-file "$PRIVATE_SESSION_FILE" --ttl-minutes 15` to create the private viewer login. Configure the MCP host to launch:

```sh
amc mcp serve --research --workspace "$WORKSPACE" --research-agent support-bot \
  --research-project support --session-token-file "$PRIVATE_SESSION_FILE"
```

The profile exposes one tool, `amc_project_trace_research`. Supply `job` (`triage` or `coverage`), `fromMs`, `untilMs`, `traffic`, `maxReceipts` and the `expectedKinds` for coverage. The host fixes the workspace, project and agent. The profile admits one call at a time and checks the same tracked login and exact signed grant before reading and before releasing findings. Revoking either stops reads. Restart with a fresh login after expiry. The login file is a normal viewer credential. Keep it under the trusted launcher's control, outside the assistant's readable files, and give the assistant access through stdio.

A request can examine up to 256 candidate receipts over seven days. The dedicated reader supports an inline local SQLite history up to 64 MiB and 5,000 rows each in the evidence and outcome tables. A larger history, provider-bound ledger or receipt signing, encrypted evidence, a blob-backed or retained chain head, or a selected legacy V1 session seal returns `budget_exhausted` with `limit: workspace_chain`. Use the local operator research command for those histories.

For acknowledgment, finite silence, workspace-local delivery and linking signed reviewed cases to a monitor breach, see the [incident workflow](PROJECT_TRACE_INCIDENTS.md).

## Read the same metric in Studio and CI

Select **View project metrics** in the scoped trace investigation. Open a saved definition to see the exact revision, half-open receipt interval, measured and unknown denominators, and links to the affected spans. The visual meter and the table use the same measurement. The JSON link preserves the revision and window end for CI or another authorized reader. The equivalent API is `GET /api/v1/trace-projections/metric` with `agent`, `project`, `revision` and `end` query fields. Each request checks the viewer's current project and agent authorization.

## Schedule local research and review proposals

`amc trace research-schedule create definition.json --session-token-file session` pins a named human, one project and agent, a fixed sequence of receipt-time windows and a scan budget. This example selects two hourly triage windows with up to 64 candidate receipts each. Set the first start to the desired Unix millisecond time.

```json
{"agentId":"default","projectId":"support","job":"triage","traffic":"synthetic_example","firstWindowStartMs":1764547200000,"windowMs":3600000,"maxWindows":2,"maxReceipts":64}
```

A timer can invoke `amc trace research-schedule run-due <id> --max-windows 1 --session-token-file session`. It reads only elapsed windows and writes a signed observation for each, including the tool, creator, UTC interval, report digest, examined count and cited findings. Work is local and incurs zero provider spend. An operator can target an exact window with `tick <id> --window-end <ms>`. Repeating that tick returns its original observation. Missing, incomplete and over-budget windows carry explicit states. `cancel <id>` ends future processing and preserves existing receipts. Each operation requires the current tracked session and a current scope grant or the workspace owner role. Only the creator runs new windows.

| Job | Definition additions | Proposal |
|---|---|---|
| triage | Select synthetic or unclassified traffic | Investigate the error groups cited in the observed window. |
| dataset-coverage | An owner supplies `dataset`, its immutable `revision`, and `expectedKinds` | Review cited spans missing from the selected revision. Per kind, AMC checks up to five representative source receipts and verifies matching reviewed examples. |
| evaluator-health | Add the pinned `onlineJobId` | Inspect unscored outcomes from that job with citations in the selected window. |
| cost-anomaly | Select `traffic: "all-recorded"` and optionally set `increasePercent`; an owner creates and runs the schedule | Investigate contributors only when the two charge-time windows have sufficient billing evidence. |

Read the proposal inbox for a schedule with `status <id>`. An owner records `accept <id> <proposal> --reason <text>` or `dismiss <id> <proposal> --reason <text>`, always with `--session-token-file`. Decisions bind the actor, time, exact proposal and cited finding to the signed schedule. Acceptance records the review decision. Editing a dataset, changing a price or deploying a prompt continues through its own authorized workflow. The workspace retains at most 32 windows per schedule. Host-level rollback protection and hosted timers depend on the chosen deployment.

## Run research through Studio

In the scoped trace investigation, expand **Run trace research**, select the window and budget, then choose **Open JSON report**. The same operation accepts a signed-in GET to `/api/v1/trace-projections/research` under the workspace URL. For example, append `?project=support&agent=support-bot&job=coverage&from=1000&until=61000&maxReceipts=32&traffic=unclassified&expectedKinds=TOOL,LLM`. Times are UTC milliseconds on the receipt clock. Choose `triage` to count observed execution errors, or `coverage` with the expected span kinds. The maximum window is seven days and the receipt budget is at most 256. Evidence that exceeds the bounded verification profile returns a budget-exhausted report. The response includes scope, counts, evidence citations and zero external cost. One research read can run per workspace at a time. A local viewer or host member needs a current exact project and agent grant. A local workspace owner can use their existing access.

Research schedules keep a host control checkpoint for each signed snapshot. Back up the workspace and the independent host checkpoint root together. After an interrupted publication, retry the original schedule mutation to recover the exact staged bytes. An older restored snapshot cannot reopen a cancelled window or replace an existing proposal decision. A historical snapshot without a host checkpoint requires a new schedule with a new first window.
