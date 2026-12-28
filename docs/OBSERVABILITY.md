# Observability: OpenTelemetry export, usage reports and session export

AMC's native agent writes every session as signed, hash-chained rows. This page covers the three ways those rows reach an operator: GenAI-shaped traces and metrics over OTLP/HTTP JSON, the cross-session `amc usage` report, and the self-contained `amc session export` viewer with its offline verifier. Everything here reads the recorded rows; nothing here invents a count or a cost the rows do not carry.

## OpenTelemetry export (OTLP/HTTP JSON, no SDK dependency)

Export is off until asked for. `AMC_OTEL_ENABLED=1` is the only on switch; `OTEL_SDK_DISABLED=true` wins over it.

| Variable | Meaning |
| --- | --- |
| `AMC_OTEL_ENABLED` | `1` turns export on. Nothing is exported without it. |
| `AMC_OTEL_EXPORTERS` | `otlp`, `jaeger`, `zipkin` (comma separated). Unset with an `OTEL_EXPORTER_OTLP_ENDPOINT` present: one OTLP target. |
| `AMC_OTEL_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_ENDPOINT` | Base URL; `/v1/traces`, `/v1/metrics`, `/v1/logs` are appended. The `AMC_` form wins. |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `..._METRICS_ENDPOINT`, `..._LOGS_ENDPOINT` | Signal-specific URLs, used verbatim. |
| `OTEL_EXPORTER_OTLP_HEADERS` | `key=value,key2=value2`, values percent-encoded. Sent on every request; never logged or shown by `otel-preview`. |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | Only `http/json` is served. `grpc` or `http/protobuf` disables export with a reason (shown by `otel-preview`); AMC adds no SDK or protobuf dependency. |
| `AMC_OTEL_SERVICE_NAME` / `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES` | Resource attributes. |
| `AMC_OTEL_MAX_BUFFER_SIZE`, `AMC_OTEL_FLUSH_TIMEOUT_MS`, `AMC_OTEL_FLUSH_MAX_RETRIES` | Buffer and dispatch bounds. |

Every POST passes the workspace's residency egress check before it is sent. Telemetry that cannot be sent (buffer cap, failed dispatch, exit budget, metric streams a Zipkin-only configuration cannot carry) is counted, and the count is written as a `TELEMETRY_DROPPED` audit row: by the next governed action in a long-lived process, and by the exit flush of a short command. A command run outside a workspace (no `.amc/evidence.sqlite`) creates no ledger for that row; it prints the count on stderr instead.

### Span tree

AMC's spans and metrics follow one declared vocabulary: the OpenTelemetry semantic conventions release 1.41.0 for generative AI (released names only). Every OTLP request carries `schemaUrl` `https://opentelemetry.io/schemas/1.41.0`. The GenAI conventions are still marked Development and have since moved to their own repository (https://github.com/open-telemetry/semantic-conventions-genai, no release yet, read 2026-11-16); AMC does not emit that repository's unreleased names. The deprecated `gen_ai.system` is no longer sent; use `gen_ai.provider.name`.

Native session rows fold into one trace per session (trace id derived from the session id, so a resumed session lands in the same trace):

- `invoke_agent <agentId>` (INTERNAL): one segment per writer, from `session/open` or `session/resume` to `session/release` or `session/close`. Attributes `gen_ai.operation.name`, `gen_ai.agent.name`, `gen_ai.conversation.id`, `amc.session.id`, `amc.session.segment` (`open`/`resume`), `amc.session.end`.
- `turn <n>` (INTERNAL): `amc.turn`, `amc.turn.trigger`, `amc.turn.reason`; status ERROR unless the turn ended `complete`.
- `chat <model>` (CLIENT): `gen_ai.provider.name` (the recorded provider id), `gen_ai.request.model`, `gen_ai.response.finish_reasons`, `http.response.status_code`, `error.type` on a failure, `amc.request.digest`, `amc.request.duration_ms`, `amc.usage.status`, `amc.cost.basis`. Token attributes `gen_ai.usage.input_tokens`, `.output_tokens`, `.cache_read.input_tokens`, `.cache_creation.input_tokens`, `.reasoning.output_tokens` appear only for a request whose provider reported them (`usage.status` complete or partial); `amc.cost.usd` only when the cost basis is `provider-reported` or `catalog-estimate`. The classification is the one `amc session show` prints for the same request, computed on its header and outcome rows.
- `execute_tool <name>` (INTERNAL): `gen_ai.tool.name`, `gen_ai.tool.call.id`, `gen_ai.tool.type=function`, `amc.tool.dispatch` (`native`/`code`), `amc.tool.args_sha256`, `amc.tool.outcome`, `amc.tool.exit_code`, `amc.tool.denied`; status ERROR unless the outcome was `OK`.
- `run_check <checkId>` (INTERNAL, under its turn): one check run, from its `check-start` audit row to its `check-result` row, for the row kinds `native-validation`, `native-verify-baseline` and `native-goal-check`, matched by the run's call id. Attributes `amc.check.id`, `amc.check.call_id`, `amc.check.kind`, `amc.check.round` (when the row has one), `amc.check.config_sha256`, `amc.check.args_sha256`, `amc.turn`, `amc.check.status`, `amc.check.exit_code`, `amc.check.timed_out`, `amc.check.reason`, `amc.check.duration_ms`. Status: `passed` is OK; `failed` is ERROR; a check that timed out (`timed_out`, reason `deadline-exceeded`) or was denied (reason `execution-denied`) is ERROR; any other outcome (`cancelled`, an unknown exit) is UNSET. A start with no result closes at its turn's end with `amc.check.status=unknown`; a result with no start is ignored. A check that was not run because a check in an earlier layer failed writes no check rows, so it has no span. The rows carry no layer, so the span has none. A re-export of a session recorded before this build gains these spans; its other spans are unchanged.
- `loop/retry` and `loop/cancel` rows become span events on the turn.

No prompt, tool argument, output or model text ever leaves the process: only digests, counts, names and durations. Spans still open when the exporter flushes (a crash, a `--keep-open` session, process exit) carry `amc.span.unterminated=true`; closers written by crash recovery carry `amc.span.interrupted=true`. Rows that are not native session rows keep the older per-row `amc.evidence.<type>` spans.

### Metrics

Delta temporality, one data point per (metric, attribute set) per flush:

- `gen_ai.client.token.usage` (`{token}`, histogram with the convention's token bounds, attribute `gen_ai.token.type` `input` or `output`): only provider-reported counts. A stub run, or a provider that reported nothing, produces no point: an absent count is never zero. Cache and reasoning counts have no token type in 1.41.0, so they appear only as span attributes.
- `amc.request.cost.usd` (`USD`, sum, attribute `amc.cost.basis`): only when the basis is known.
- `gen_ai.client.operation.duration` (`s`, histogram with the GenAI convention's bounds) per chat request; `amc.tool.duration` per tool call.

Attributes on every point: `gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model`. Collectors expecting cumulative temporality must convert.

### Checking without a collector

`amc observe otel-preview --session <id> [--json]` folds a recorded session and prints the span tree, the metric points and the exact OTLP request bodies, offline. Spans still open at the session's last row (a crashed or open session) appear in the tree with `amc.span.unterminated=true`, as the exporter would send them. Endpoints are shown as host only; header values are never shown. The preview folds even when export is disabled and says why export is off.

### Exit flush

When a command finishes, AMC tries to send any buffered telemetry if export is on. This includes `amc chat`, its longer form `amc agent-loop chat`, `amc agent-loop run "<prompt>"` and `amc eval suite run <suite>`. Closing or releasing a session also triggers a send.

The final send has a two-second budget and no retries. AMC waits for earlier sends to finish, so exit can take longer. If items were dropped, AMC tries to write the count in a `TELEMETRY_DROPPED` row in the existing workspace ledger. If the count remains unwritten, look for a warning on standard error.

### Limits

- What AMC sends is OTLP over `http/json` only; exporting gRPC and protobuf is deferred (D-02). This is about AMC's own exporter; what AMC's receiver reads is described in the next section.
- No W3C `traceparent` propagation into provider requests (D-03) and no span link from a delegated child session to its parent (D-15).
- Content capture (prompts, arguments, outputs) is not offered, even opt-in (D-01).
- Zipkin targets receive spans and the per-row evidence metrics and logs as pseudo-spans. The aggregated token, cost and duration streams have no Zipkin form: with only Zipkin targets configured they are counted as dropped, never reported as exported. Add an OTLP target to receive them.
- Metric streams are kept per workspace scope, so a process that records for two workspaces sends each workspace's points under its own residency check.

## Receiving OpenTelemetry from agent runtimes (OTLP/HTTP)

To inspect an application stack, connect a local collector and verify a retained project-scoped trace, follow the [first-trace onboarding guide](OBSERVABILITY_ONBOARDING.md).

Studio also receives telemetry that an agent runtime sends: `POST /v1/traces`, `/v1/logs` and `/v1/metrics` on Studio's
own address (direct loopback by default, with [optional remote project traces](OTLP_REMOTE_TRACES.md)), over OTLP/HTTP (OTLP 1.11.1, https://opentelemetry.io/docs/specs/otlp/, read
2026-11-16). AMC's receiver reads JSON on all three paths, and protobuf (`application/x-protobuf`) on `/v1/traces`, plain or
gzip; no protobuf library is involved. That is OTLP over HTTP with protobuf encoding, the value `http/protobuf` of
`OTEL_EXPORTER_OTLP_PROTOCOL`: an exporter set that way sends its traces to AMC without a Collector. The receiver answers a protobuf
request in protobuf: an empty export response on success, a `google.rpc.Status` carrying the message when it refuses
the request. Answers that Studio gives before a request reaches the receiver (for example while it shuts down, for a
host or client address it does not allow, or over its write limit, below) are JSON. Malformed or
ambiguous protobuf (a truncated value, a field that may occur only once occurring twice, a value with two members) is refused with 400 and nothing is
recorded; a field AMC does not know is skipped. Rows that arrived as protobuf carry `receiver: "otlp-http-protobuf"`. `amc connect --print-env --runtime claude-code` (or `gemini-cli`, `otel`) prints the variables to set, with a
new 8-hour observe lease in `OTEL_EXPORTER_OTLP_HEADERS`; it writes nothing to the agent's own settings. For `otel` it
prints traces-only lines for an exporter set to protobuf (`OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`, logs and
metrics off) and a comment naming the three variables that turn logs and metrics on for an exporter that can send
JSON. The exporter's own batch size can stay as it is: AMC takes the 512 records that a batch processor sends by default. For Codex it prints nothing: Codex's telemetry is set in `~/.codex/config.toml`, which AMC does not edit, and
observe hooks (`amc connect hooks install --provider codex --mode observe`) are the supported way to record a Codex
session.

- Every request needs that lease; without it, or with a lease for another purpose, the answer is 401 with no detail.
- Limits are checked before anything is stored: 4 MiB per request (also after gzip is inflated), 512 records, 128
  attributes per record, 16 KiB per string, and the lease's requests per minute. Over a limit the answer is 413 or 429
  and nothing of the request is recorded. Protobuf on `/v1/logs` and `/v1/metrics` is answered 415, and so are protobuf traces
  under a project lease that reads structured retrieval ranks or error categories: send those through the Collector
  recipe, which delivers JSON. gRPC is not received. A JSON body that names something but not the list of its path
  (`resourceSpans`, `resourceLogs` or `resourceMetrics`, spelled so) is answered 400; an empty export is accepted.
- Studio also limits the requests a minute from one client address: 600 for everything an agent's programs send with a
  lease (these three paths, everything under `/bridge/`, that is hooks and model calls, and tool calls under `/toolhub/`),
  and 180, counted apart, for every other write, such as the buttons of the console. So the work of a busy agent does not
  make a person's button fail. Programs that call other routes, such as `POST /api/v1/score/session`, share the 180 with
  the buttons. Every client on the same loopback address shares a count. Over it Studio answers 429 in JSON, with
  `retry-after`.
- What AMC refuses is not lost silently. Every request with a valid lease that is refused with 400, 413 or 415, and
  every request over the records per minute (below), leaves a signed row in the evidence ledger with the answer, its
  reason and how many records the request held (none when AMC refused it before it could count them). A lease over its
  requests per minute leaves one such row a minute. `amc observe otel-setup verify` lists the refused requests of the
  agent when it finds no receipt. A request without a valid lease (401), from an address or for a signal that is not
  allowed (403), over Studio's own limit, or while AMC cannot write (503) leaves no row.
- Nesting is limited to 16 levels, counted in the request's OTLP/JSON form whichever encoding it arrived in: the
  request is level 0, and each object and each list inside it adds one. A request with any value past level 16 is
  refused whole with 413 and a sentence that says so. Where a value sits decides how deep it may go:
  - On a span or log record attribute, a scalar reaches level 10, a list of scalars 13, a key-value list of scalars 14
    and a list of lists of scalars 16: all are read. A list of key-value lists reaches 17, and so does a list inside a
    key-value list: both are refused.
  - On a span event or link attribute, a list of scalars reaches 15 and a key-value list of scalars 16: both are read.
    A list of lists reaches 18 and is refused.
  - On a metric data point, a scalar attribute reaches 13 and a list of scalars 16: both are read. A key-value list
    reaches 17 and is refused, and so is a list of scalars on an exemplar (18).
  - Resource attributes, scope attributes and log bodies sit shallower: a list of key-value lists reaches 14 on a
    resource and 15 in a log body, and is read there.

  Whatever a list holds is stored as its SHA-256 and length, never its text.
- Each record also counts against telemetry's own limits a minute: 2,048 for one agent, which is four full batches, and
  8,192 for the workspace. Spans, log records and metric data points of one agent share its 2,048, whichever lease they
  come with. A request that does not fit into what is left is refused whole with 429: nothing of it is recorded, its
  signed row counts all of its records, and none of them use up the minute. Hook observations have limits of their own,
  so telemetry never refuses a hook's observation and never makes AMC deny a call. While AMC's hook writer is stopped after a failed write (see
  `amc connect hooks health`), every request is refused with 503.
- A lease expires: the one `amc connect --print-env` prints lasts 8 hours (600 requests per minute), the one
  `amc observe otel-setup lease-file` writes lasts 10 minutes (60 requests per minute). After that every request is
  answered 401; issue a new lease and restart the exporter with it.
- What the exporter does with each answer is OTLP's rule, not AMC's: it retries 429 and 503 (after `retry-after` when
  AMC sends it) and drops the batch on 400, 401, 413 and 415. The Collector configuration that
  `amc observe otel-setup collector-config` prints turns retry off, so behind it even a 429 drops the batch.
- What arrives is the runtime's own report: every row is self-reported, under the lease's agent. Prompt text, outputs
  and any value that is not a plain name or number (letters, digits and `._:/@-`, no spaces, at most 64 characters)
  are stored as SHA-256 and length only; a span, log or metric name that is not such a name is stored as `sha256:` and
  its digest. Rows join hook observations
  on the session digest, `prompt.id` and `tool_use_id`.

`amc watch connect --provider trace-query` (old name `otlp`) is something else: it polls a tracing backend's query API.

## `amc usage`: usage and cost across sessions

```
amc usage [--since 7d|12h|30m|<iso>] [--until <iso>] [--by day|session|model|provider|agent|project] [--agent <id>] [--utc] [--expect-monitor <sha256>] [--include-eval] [--json]
```

Reads every native row through the verified budget reader (chain, signatures, session envelopes and seals checked; `SQLite` plus the JSONL or Postgres session store). If the evidence does not verify the command exits 2 and prints no table. Folding is per request: each `request/header` is paired with its settlement and classified exactly as `amc session show` classifies it, then attributed by the header's timestamp to its bucket. A session that crosses midnight or switches model is split accordingly. Day buckets use the local calendar day budgets use (`--utc` switches).

`--by project` puts the requests under the project names that a person gave their own chats ([Your chats](CHATS.md#give-chats-a-project)). The names are marks of that person and not part of the signed record. Requests of all other chats stay out, and the report says how many in `ownChats.otherRequests`.

Each bucket reports request counts (reported, unreported, synthetic, failed, pending, invalid), per-field token totals as a number with the number of reporting requests, or as "not reported", cost as the reported subtotal and the catalog-estimate subtotal with the cost status, the number of requests with only a part of their cost and the number without a known cost, and latency p50/p95 (nearest rank) over measured requests. A bucket holding an invalid request withholds its totals. The stub provider's zero tokens are synthetic and never counted as observed. `--json` emits `amc.usage-report/v2`; `verification` says `signed-rows (anchored)` only when `--expect-monitor` pinned the key, otherwise `signed-rows (unanchored)` (internal consistency, not authorship).

Requests from sessions stamped as case executions (their rows carry `caseExecution`, as every session the experiments' trial runner opens does) are left out by default. The text report then says how many in one line, and `--json` carries `excluded: { requests, reason: "case-execution" }`; the count covers only requests inside the window and the `--agent` filter. `--include-eval` counts them, and `excluded.requests` is then 0. A store that holds only such sessions reports zero totals and the excluded count, not an error. Budgets read the same rows without this filter, so their counts include these requests, and so does the per-agent cost on the fleet page. Schema `amc.usage-report/v1` had no `excluded` field and counted these requests.

`--by model` adds one line for each model: how often people took its answer when two AIs answered the same question side by side in Chat. AMC signs each choice in the list of what people did, with the two chats and the names of the AIs and without any words. The line counts everybody in the workspace. Below five such questions it says `Too few to say`. When that list does not check out, it says so and gives no number. `--json` carries `taken` with `asked` and `taken` for each model, or `null` when the list does not check out. No line says which AI is better for others.

`amc costs show` is unchanged and reads imported external traces, not native sessions. `amc budgets status` keeps today's budget view with tool counts.

Web searches and pictures that a company charges for are not in the report. They have no `request/header`. The limit of a person for a month (`limit.month-usd`) and `/cost` of a chat count the searches.

Limit: the report scans every row (the verified path); an indexed path is deferred (D-05).

`amc usage --left [--json]` is a different question: what is left at your AI companies. It asks each company whose key AMC has. OpenRouter tells it for the key, DeepSeek for the account. For every other company AMC prints the company's own page, because the company does not tell AMC. AMC never works the number out from its own records, keeps no answer, and shows no number when the answer has another form than expected. The other options do not go with `--left`.

## `amc trace query`: fixed questions over session rows

```
amc trace query <name> [--since 7d|12h|30m|<iso>] [--agent <id>] [--include-eval] [--expect-monitor <sha256>] [--json]
```

Reads rows through the same verified reader as `amc usage`, with the same `--expect-monitor` pin (a store signed under another monitor key is refused, exit 1). If the signed rows do not verify (a changed or deleted row) the command exits 2; a store that cannot be read at all (a truncated database file) exits 1, as `amc usage` does; neither prints numbers. `--since` is read and refused as `amc usage` reads and refuses it, so a start after now is refused. There is no free-form filter. An unknown name is refused with the list of names. Each query prints its definition, every bucket with its n, and a separate `not recorded` bucket (n 0 when empty, never left out). A share is printed only for a bucket whose n is above 0. Names from rows (tools, models, guards, refusal kinds) are cut to 256 characters, then control, bidi and line-separator characters are shown as `\uXXXX`, in the table and in `--json`; a cut name carries `truncated: true` in `--json` and `(name cut)` in the table. Settled tool calls from sessions stamped as case executions are left out as in `amc usage` (the same predicate), with the count in one line, unless `--include-eval` is given. `--json` emits `amc.trace-query/v1` with `buckets`, `notRecorded` and `excluded: { calls, reason }`.

- `tool-errors-by-model`: failed tool calls (`TOOL_CALL_FAILED`) over all settled tool calls (allowed, denied or failed), by the provider and model on the `request/header` of the same session, turn and step (the header a response answered, when the step has more than one). A call with no such header, or with no recorded turn and step, is counted under not recorded. Calls a check run made (its call id is on a `check-start` row) are not counted.
- `denials-by-guard`: denied tool calls (`TOOL_CALL_DENIED`) by the guard and stage that denied them. The rule id is not a field of the row, so it is not reported. A denial with no guard name is counted under not recorded.
- `repeat-calls-by-tool`: settled tool calls by tool; a repeat is a call with the same tool name and arguments digest (`argsSha256`, from its `tool/call` row) as an earlier failed call in the same session, including one before the window. This is AMC's definition of a retry. A call with no `tool/call` digest is counted under not recorded. Calls a check run made are not counted.
- `edit-refusals-by-kind`: tool calls refused with an edit refusal kind (`editRefusal`), by kind. A failed `fs.edit` call with no kind is counted under not recorded.

## `amc session export`: a readable, verifiable session file

```
amc session export <id> --out s.html [--include-content [--decrypt-content]] [--json-out s.json]
amc session verify-export s.html --expect-monitor <sha256> [--accept-unverifiable-content] [--json]
```

The export embeds the session's rows (every signed field), its lifecycle record (seal included), the usage projection, and exactly one public key: the workspace's current ledger-row key. Every row and the seal must verify under that key at export time; a session signed by a rotated key is refused rather than exported with a key list anyone could extend. The key's fingerprint is printed for out-of-band sharing; the file never vouches for its own key.

By default the file carries digests only: no payload text. The signed row metadata (`meta_json`) is always embedded verbatim, because the verifier recomputes each row's hash over it and a redacted copy would not verify. That metadata is structured but not free of text: a `request/failure` row carries the provider's error message, an `approval/request` row carries the question shown to the operator (which quotes the agent's own description of a command and the recipient, destination or resource bindings drawn from the arguments), and an approval answer carries its reason. Treat a digests-only export as showing what the agent asked to do, not as content-free. `--include-content` embeds system prompts, messages, assistant text, tool arguments and tool outputs (including unified diffs from `fs.write`/`fs.edit`): each payload is checked against its committed digest, run through secret redaction, bounded at 256 KiB per payload and 16 MiB in total, and spilled tool output is read through the verified spill reader with its commitment digest. It is refused whenever the session falls under the ledger payload encryption regime (P2-09): the workspace policy enables `ledgerEncryptionEnabled`, or any inline payload is an encrypted field. The policy check covers every row, blobs included, and no flag overrides it. Payloads stored encrypted at rest outside that regime (encrypted blobs, which the default `blobEncryptionEnabled: true` makes of every non-inline payload, and v2 spills) are refused too unless `--decrypt-content` is also passed: exporting them writes plaintext into the file, so that is the operator's explicit choice. With it, the export carries them decrypted, redacted and bounded, the same bytes `amc session show` prints. In a default workspace, `--include-content` therefore needs `--decrypt-content`.

The HTML viewer renders the embedded JSON through DOM text nodes only, loads nothing (CSP `default-src 'none'`), escapes `<`, `>` and `&` inside the JSON so model or tool text cannot inject markup, and performs no verification: it says so and names the verifier.

`verify-export` is the authoritative check. It compares the embedded key against the pinned fingerprint and admits it through the same trust path as `session verify-proof` (distrust and revocation lists apply, P0-51), checks that the fingerprint the page displays is that key's, recomputes every row's hash and signature, checks the per-session sequence and chain, checks that a closed session's seal names the last row, checks that the embedded usage summary, cost figures included, equals the one recomputed from the rows at the recorded export instant (`exportedAt` fixes the catalog price freshness labels), and checks embedded content against each row's digest where it was neither redacted, truncated nor spilled. Content that was redacted, truncated or spilled cannot be checked against its digest, so it fails the verdict unless `--accept-unverifiable-content` is passed, and the output then says those entries were accepted as display-only. Every content entry, an "unavailable" marker included, must sit on a content row of this session; content attached to a row that carries none (lifecycle or request rows) is refused, and the page shows a fixed label for an unavailable entry rather than the marker's text. An entry holds exactly the exporter's fields: a non-empty marker alone, or text whose source (`inline`, `blob`, `spill`) and digest are its row's (the payload digest, or the signed spill commitment), so a digest the page prints for a truncated or spilled entry is the row's own. The document may hold exactly the exporter's fields: an unknown field is refused, since the page would carry text the verifier never looked at. The parser is chosen by the file extension, never by sniffing the bytes: `.html` / `.htm` is accepted only when the file is, byte for byte, the canonical rendering of its embedded document (a decoy JSON block, an edited page, an inserted comment, trailing bytes, or a JSON body saved under `.html` are refused), Viewer JSON must be byte for byte the `--json-out` form (an edited or reformatted copy is refused). `verify-export` also verifies the [sealed JSON bundle](SESSION_EXPORT.md) identified by its `amc.session-export` kind. Any other extension is refused. So what the verifier checks is exactly what the page shows. An open or released session verifies its rows but reports `tail unproven`: a truncated row list cannot be detected without a seal. Exit codes follow the other verify commands (0 trusted, 1 failed, 2 integrity-only).

Limits: the global ledger chain is not checked on a slice (use `amc session verify`); the export is a copy of signed rows, not a transparency anchor (`amc session anchor` / `proof` remain the anchoring path).

## Importing OpenInference observations

`amc watch connect --provider trace-query --endpoint <url>` polls a trace backend that serves OTLP-shaped JSON or the Jaeger query API. Watch recognizes OpenInference span kinds, including prompt rendering, evaluation, and decision steps. A recognized kind takes precedence over the operation name. Watch reads the model from `llm.model_name`, the provider from `llm.provider`, the tool from `tool.name`, and the reported USD total from `llm.cost.total`. Missing cost can be estimated when the model and both token counts are known. An explicitly reported zero is preserved.

Point this command at a compatible trace query backend. For pushing observations to AMC's lease-scoped OTLP receiver, use the receiver instructions above.

### Cost reports for imported traces

Pass `--agent` and `--project` to `amc watch connect` or `amc monitor live` to bind imports to an agent and a project. Configure distinct projects for accounts sharing a provider endpoint. The polling bridge writes the local billing history read by `amc costs show --agent <id> --json`. It identifies each attempt by its configured source, project, agent, session, trace and span. Replaying the same attempt preserves its charge. A new retry span counts separately. A later reported price can settle an estimate or an unknown amount. While polling, the bridge also revisits up to four outstanding trace IDs per source, including persisted outstanding attempts after a restart. Settlement depends on the source retaining and returning the trace.

Dollar and token amounts can arrive at different levels of a trace. Each signal uses its deepest measured spans. A complementary ancestor measurement is included once, and shared ancestor amounts stay attached to that ancestor. Budget and report totals expose known subtotals. Use `costComplete`, `tokenUsageComplete` and the budget’s `remainingWhenComplete` to determine whether a complete balance is available. Empty windows and incomplete denominators produce null averages or projections.

Older cost files may contain random record IDs and omit source or span identifiers. The report reconciles a unique matching historical observation in the same scope against the replay, retains the original disk row and counts the attempt once. When source identity or the matching attempt is ambiguous, the report separates the possible historical overlap under `unresolvedHistoricalCalls` and `unresolvedHistoricalUsd`. Historical rows without a matching replay continue to contribute their recorded amounts.
