# Connect an application and verify its first trace

Run the following commands from the initialized AMC workspace. The application may be in a different directory. `inspect` reads bounded source and manifest files without executing the application. Its evidence paths show which files suggest a stack or tracer registration. Use `--app` again for an individual service if the first pass finds multiple stacks.

```sh
amc observe otel-setup inspect --app /path/to/service
amc observe otel-setup probe --project support --agent assistant
```

Start Studio in the same workspace before running the probe. A successful probe reports `status: received`, a trace and span ID, source and receipt times, a receipt ID and a signed, sealed local session. It records one synthetic span. Its trust tier is `SELF_REPORTED`, its traffic class is `synthetic_example`, and its default key check is local. Supply an independently known monitor fingerprint with `--fingerprint` to require that key. Save the returned trace ID and `since`. Repeating the probe with the same scope, `--trace-id` and `--since` returns `already-received` with the original receipt ID.

The probe demonstrates the local Studio route. To qualify an application, capture the start time, use its own tracer and select its actual source trace ID. A receipt from an ordinary lease has traffic class `unclassified`. The receipt attributes delivery to the authenticated workspace, project and agent. Application-level truth or the identity of the human running the SDK requires additional evidence.

## Connect an existing SDK through the local collector

The generated configuration targets OpenTelemetry Collector **core 0.143.0**. It receives gRPC on loopback port 4317 and OTLP HTTP on 4318, then delivers JSON to the local Studio traces route. Choose an unused port before starting an additional collector. Dedicate the fixture collector to one local trusted project and agent. Any process with access to its loopback listener can submit a trace under that credential. Do not share this loopback fixture on a multi-user host with untrusted local processes.

```sh
work=$(mktemp -d)
amc observe otel-setup collector-config > "$work/collector.yaml"
amc observe otel-setup lease-file --project support --agent assistant --out "$work/lease"
AMC_OTLP_LEASE="$(cat "$work/lease")" otelcol validate --config "$work/collector.yaml"
AMC_OTLP_LEASE="$(cat "$work/lease")" otelcol --config "$work/collector.yaml"
```

The new credential file is owner-readable and owner-writable. An existing path is refused. The ten-minute lease covers trace intake with the signed project binding. The generated configuration references the credential by environment variable. Run these shell commands with command tracing disabled. The example disables exporter queues and retries so the receipt check exposes delivery failures. Stop the collector after the run and remove its credential file.

Keep an existing SDK, provider and processor. Configure the current trace exporter to send gRPC to `127.0.0.1:4317` or HTTP/protobuf to `http://127.0.0.1:4318/v1/traces`. Check signal-specific environment variables as well as generic settings. An SDK may also send directly to Studio’s `/v1/traces` with the project trace credential as `x-amc-lease`, over HTTP/protobuf (`OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`) or HTTP/JSON; the Collector stays a supported path. A project credential that reads structured retrieval ranks or error categories accepts JSON only, so send its traces through the Collector. A [local SDK exercise](OTEL_SDK_QUALIFICATION.md#direct-python-exports) checked direct Protobuf on three Python integrations. To group related reports, read about [optional conversation links](TRACE_PROJECTIONS.md#follow-a-conversation-across-uploads). A gRPC SDK needs a gRPC receiver. The existing `amc connect --print-env --runtime ...` shell-output interface continues to print its own generic lease configuration. Its receipts lack the project binding required here.

### Limits the exporter meets

The receiver checks these limits before it stores anything. A request over a limit is refused whole: nothing of it is recorded except one signed row that says what AMC refused, why, and how many records the request held where AMC counted them. The receiver answers a protobuf request in protobuf; Studio's own limit on requests, and its other checks before a request reaches the receiver, answer in JSON and leave no row.

| Limit | Value | What the exporter sees |
|---|---|---|
| Records per request (spans) | 512, the batch that OpenTelemetry's exporters send by default | 413 |
| Body size, as sent and after gzip is inflated | 4 MiB | 413 |
| Records per minute | 2,048 for one agent (spans, log records and metric data points together, whichever lease they come with); 8,192 for the workspace. Hook observations are counted apart | 429 with `retry-after` |
| Requests per minute | the lease's own: 60 for `lease-file`, 600 for `amc connect --print-env` | 429 with `retry-after`; one signed row a minute |
| Requests per minute through Studio | 600 from one client address for telemetry, hooks and model calls together; every client on the same loopback address shares it. What a person does in the console is counted apart | 429 in JSON, with `retry-after` |
| Lease lifetime | 10 minutes for `lease-file`, 8 hours for `amc connect --print-env` | 401 once the lease has expired |

Under OTLP an exporter retries 429 and 503 and drops the batch on 400, 401, 413 and 415. The configuration above turns the Collector's retry off, so behind it even a 429 drops the batch. Issue a new lease before the old one expires.

Record a UTC timestamp before sending, call or flush the application as required by its SDK, then verify from the AMC workspace.

```sh
amc observe otel-setup verify --agent assistant --project support \
  --trace-id "$TRACE_ID" --span-id "$SPAN_ID" --since "$START_UTC"
```

A verified receipt exits 0. A valid search with no matching receipt exits 1 and reports `no-matching-receipt`; when AMC refused telemetry of this agent since `--since`, the output lists those requests under `refused`, newest first and at most 20, each with its time, answer, reason and number of records (`null` when AMC did not count them). An HTTP success on its own can acknowledge an empty export or an upstream hop. Check the clock, independent project/agent selection, SDK sampling, batching and actual exporter transport. Expired credentials require fresh issuance. A differing projection policy or a failed signature check makes the row ineligible. Local first-trace verification covers the signed SQLite receiver store.

## Reproduce the transport checks

From the source tree, install the pinned example requirements in a temporary Python environment. Use a **synthetic** lease by adding `--synthetic` to the lease-file command above and starting the collector with that lease. The sender creates one SDK span, captures it through a span processor and exports the same finished span twice. It prints only trace selectors, attempt count and the start time.

```sh
python3 -m venv "$work/venv"
"$work/venv/bin/pip" install -r examples/otel-first-trace/requirements.txt
"$work/venv/bin/python" examples/otel-first-trace/send_trace.py grpc
"$work/venv/bin/python" examples/otel-first-trace/send_trace.py http-protobuf
```

Verify each returned identity with the command above and add `--synthetic`. A search for the same IDs under another project returns no receipt. The committed [offline support trace](../examples/harness-comparison/support-trace/README.md) exercises a richer trace and independent answer checks.

These outcomes were reported for local fixture runs, not for the current release candidate in hosted CI.

| Qualification | Reported local outcome |
|---|---|
| Direct JSON synthetic probe into Studio | Scoped signed receipt. A repeated probe returned the same receipt. |
| Python 3.12, SDK 1.38.0, gRPC → Collector core 0.143.0 → AMC JSON | Two sends of one span. One durable receipt matched the source trace and span IDs. |
| Python 3.12, SDK 1.38.0, HTTP/protobuf → the same collector → AMC JSON | Two sends of one span. One durable receipt matched the source trace and span IDs. |
| TypeScript, Java, Go | All three sent real SDK spans over both gRPC and HTTP/protobuf. Six retained rows matched their source IDs and scope. [Per-runtime versions, commands and receipts](OTEL_SDK_QUALIFICATION.md) |
| Logs and metric data points | Generic intake has separate routes. This scoped onboarding workflow qualifies traces. |

The macOS ARM64 collector archive used in qualification had SHA-256 `bc79a445a7fd286d670ef425e593b7debde412fcceddd0c83d1e80c529cc6103`. Other operating systems require the digest for their binary. [Pinned collector release](https://github.com/open-telemetry/opentelemetry-collector-releases/releases/tag/v0.143.0) · [Collector exporter configuration](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.143.0/exporter/otlphttpexporter/README.md)

For a measured two-project intake and trusted snapshot restore, see the [local recovery run](LOCAL_TRACE_RECOVERY.md). To evaluate a reviewed example from a retained span, see [frozen reviewed casebooks](REVIEWED_CASEBOOKS.md).
