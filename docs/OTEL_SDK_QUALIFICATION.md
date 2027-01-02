# OpenTelemetry SDK trace qualification

The 3 December 2026 local run reported that TypeScript, Go and Java exported synthetic spans to Collector core 0.143.0 over both OTLP/gRPC and OTLP/HTTP protobuf. The collector sent OTLP/HTTP JSON to AMC Studio on loopback. The run reported ten client exports and six distinct signed receipts, verified with the workspace monitor fingerprint captured before sending. The identifiers below document that run; they are not a stored signed receipt bundle or a CI qualification result.

The older run below used a Collector. A [separate local check](#direct-python-exports) exercised direct OTLP/HTTP Protobuf with three Python integrations.

| Client and runtime on macOS ARM64 | Trace implementation | Exports per transport | Receipts per transport |
|---|---|---:|---:|
| TypeScript, Node.js 22.23.0 | API 1.9.0, Node trace SDK 2.2.0, gRPC and protobuf exporters 0.208.0 | 2 | 1 |
| Go 1.25.6 | Trace SDK and both exporters 1.38.0 | 2 | 1 |
| OpenJDK 25.0.2 | Java agent 2.34.0, API 1.68.0 | 1 | 1 |

TypeScript and Go each resent the same finished SDK span. Java emitted once through its agent and flushed on process exit. Every projected span matched the SDK trace and span IDs, retained `TOOL`, `error` and an explicit zero input-token count, and kept absent output tokens unknown. Every matching receipt had a verified row signature and sealed session. Searching each identity under another project returned no receipt. This covers local synthetic trace intake. Logs, metrics, deployment, throughput and production traffic require separate measurements.

## Reproduce

Start local Studio and the pinned collector using the onboarding instructions. Issue the collector a ten-minute **synthetic** project lease. Only the collector process needs that credential. The examples below use its default ports of 4317 and 4318. Run the following commands from a copy of the source checkout. [Collector setup and credential commands](OBSERVABILITY_ONBOARDING.md) · [Collector 0.143.0 release](https://github.com/open-telemetry/opentelemetry-collector-releases/releases/tag/v0.143.0)

```sh
work=$(mktemp -d)
examples="$PWD/examples/otel-first-trace"
cp -R "$examples/typescript" "$work/ts"
(cd "$work/ts" && npm ci --ignore-scripts)
(cd "$examples/go" && go build -o "$work/send-go" .)
OTEL_FIXTURE_LIB=$("$examples/java/prepare.sh")
export OTEL_FIXTURE_LIB
for transport in grpc http-protobuf; do
  env -i PATH="$PATH" HOME="$HOME" NO_PROXY=127.0.0.1,localhost \
    node --experimental-strip-types "$work/ts/send-trace.mts" "$transport"
  env -i PATH="$PATH" HOME="$HOME" NO_PROXY=127.0.0.1,localhost \
    "$work/send-go" -transport "$transport"
  "$examples/java/send-trace.sh" "$transport"
done
```

The Java setup uses the JDK from `JAVA_HOME` or `PATH` and verifies the SHA-256 of all four pinned JARs before compilation. The TypeScript lockfile pins the measured SDK cohort. The registry currently marks the two 2.2.0 SDK packages deprecated. [Java agent releases](https://github.com/open-telemetry/opentelemetry-java-instrumentation/releases/tag/v2.34.0) · [JavaScript exporters](https://opentelemetry.io/docs/languages/js/exporters/) · [Go exporters](https://opentelemetry.io/docs/languages/go/exporters/)

Each sender prints JSON with `traceId`, `spanId` and `since` in milliseconds. From the initialized AMC workspace, substitute the values from one line, the signed project and agent IDs, and the monitor fingerprint you trust.

```sh
start=$(node -e 'console.log(new Date(Number(process.argv[1])).toISOString())' "$SINCE")
amc observe otel-setup verify --project "$PROJECT" --agent "$AGENT" --synthetic \
  --trace-id "$TRACE_ID" --span-id "$SPAN_ID" --since "$start" --fingerprint "$MONITOR_FINGERPRINT"
```

## Recorded receipts

Workspace `default`, project `multilang`, agent `sdk-qualification`. All rows used traffic class `synthetic_example` and trust tier `SELF_REPORTED`. Independently pinned monitor fingerprint `38df099b86add5186cba2aa0901ffa575779d957404121e0873e76797204133d`. Projection policy SHA-256 `d3c2537e1b3e089930cedd86ca060b0e1aa937daabfe419212e17e83f218b4b4`.

| SDK | Transport | UTC receipt time | Trace ID | Span ID |
|---|---|---|---|---|
| TypeScript | gRPC | 2026-12-03T15:24:04.225Z | `151c80424f8c3887eba04162a72b9006` | `2d3010ca19292bbe` |
| TypeScript | HTTP/protobuf | 2026-12-03T15:24:04.413Z | `a5407143ef2e424c221f70d02e4833c6` | `68cc4ae36c1dbb81` |
| Go | gRPC | 2026-12-03T15:24:05.242Z | `2bc281e05a018c899b76181d9fa509b9` | `364deccae5f4c8f0` |
| Go | HTTP/protobuf | 2026-12-03T15:24:05.516Z | `54b9e3cd1d8741409981836b1b8836b2` | `bea82834bc46de5f` |
| Java | gRPC | 2026-12-03T15:24:07.477Z | `84f70842d5117112cc550a7522d22431` | `e9fb5e8648cde3b3` |
| Java | HTTP/protobuf | 2026-12-03T15:24:08.701Z | `0e02382fcf765abc7fc985c0caa8ab3e` | `0f19c5c1d9aa7086` |

<details>
<summary>Full receipt identifiers and signed event hashes</summary>

| SDK and transport | Receipt ID | Signed event SHA-256 |
|---|---|---|
| TypeScript gRPC | `otlp_proj_4d47bb250737eea67c56f2bfa4f65f413644be3869ceb8b11212b99528a3e64f_5b4ae1623fcbf981f08d44e76f58746a8c8995cc3f28d212232c0d501b3b4921_8864555c4b62e78ec4b969cbd894dd503ffd010ca223bf39bc9109b2213b02de` | `3e75137c32aec644045401a86f10b7ea6bcc974c1d13c32140e612b340e81548` |
| TypeScript HTTP/protobuf | `otlp_proj_4d47bb250737eea67c56f2bfa4f65f413644be3869ceb8b11212b99528a3e64f_00b30be0a26201e20fa936255fcb4ea9c7b745da0e7e1e27292888bf9da30781_7b91207a5eecbf802dbc427da00f7176f2d1365c86ffd280705f9715e8e3f11e` | `8fdc6e5d455d3242342ff7724c9e1671a17c350b78d29e236123871ba782bdad` |
| Go gRPC | `otlp_proj_4d47bb250737eea67c56f2bfa4f65f413644be3869ceb8b11212b99528a3e64f_19defa5c8777a0cdc6fc304070c5a86a1ad03ac25f75a7771bf6d69c14ea9921_79f561dccb229c1e29fda20a2f7e75f4f28a89ad662323ce73bdfbdf231fa11a` | `f3f096bb77175eeba202244c1d054f27d3ec6fd83899c7918c667b47763e7706` |
| Go HTTP/protobuf | `otlp_proj_4d47bb250737eea67c56f2bfa4f65f413644be3869ceb8b11212b99528a3e64f_4ae4c64cca7b09be16c64c2814882ae75aff95ebe35970643664774963eea0f5_3d1a700815e24238d5206d8cf2ac5261163f2c8a1150a5dc31b838f87fbf5ec4` | `49101811895b2f8c9dae1eeda08c662ebd2e60db539b3e14cb3e4016b544f350` |
| Java gRPC | `otlp_proj_4d47bb250737eea67c56f2bfa4f65f413644be3869ceb8b11212b99528a3e64f_811602519ef1f322f71878a2a518e0f3d9f8fbdbba8e2b82e9665d8c82f32f2f_1f998a63c2aea3b59ad3f65ab6d97f98c250e0e61b1b95c732e24d8798601cdf` | `a22fc67cdcfb10fbc3b5e88764edd3cfbe012a1275540eaafcc26281f21c5813` |
| Java HTTP/protobuf | `otlp_proj_4d47bb250737eea67c56f2bfa4f65f413644be3869ceb8b11212b99528a3e64f_618137113bf14a1423c1fc2384b87238a7e00cf34883aad5e7160e952424f38c_ffd109016934277319e1733a2c9e9df7313169bcc2f32e6dd3500028e654de02` | `72e01fe1d50112792e71231280e5f1589a85a26b60c8f39a0092928dbf109cda` |

</details>

## Direct Python exports

On 15 December 2026, AMC revision `37bf59991` on macOS arm64 accepted three HTTP Protobuf POST requests using Python 3.12.14 and OpenTelemetry’s Python HTTP exporter 1.46.1. Each process used a separate ten-minute synthetic project lease. Each got HTTP 200. The eight SDK span IDs, trace IDs and parent relationships matched the stored projections. The reader verified each receipt against the monitor fingerprint captured before sending. All eight records remained self-reported.

| Client | Local exercise | Labels stored in AMC |
| --- | --- | --- |
| Strands Agents 1.69.0 | The [Strands exporter](https://strandsagents.com/docs/api/python/strands.telemetry.config/) sent an agent span with a tool child. | One agent, one tool |
| LangGraph 1.3.3 | A one-node graph called a local counting tool. LangSmith 0.16.12 exported to OpenTelemetry. | Two chains, one tool |
| OpenAI Agents 0.27.0 | A synthetic agent and function span ran under a trace with LangSmith’s OpenAI Agents processor. | Two chains, one tool |

All three used the stock OpenTelemetry exporter. Only the Strands exercise used the framework’s own OTLP setup method. The OpenAI Agents SDK normally sends traces to OpenAI. The test [replaced the tracing processors](https://openai.github.io/openai-agents-python/tracing/) before opening a trace. The two chain labels are what the processor reported. They do not establish an agent invocation. No cloud provider was called or billed in these exercises. They test transport and verification, without testing actual task quality.

### Private network check

On 15 December 2026 the same three fixtures sent eight spans through an HTTPS proxy on loopback. The proxy used a fixed test client address. The receiver ran the compiled code from `62d04e41b`. Every export negotiated TLS 1.3 and returned 200. A separate Linux arm64 exercise used three containers on an internal network for a sender, an HTTPS proxy and a single-workspace Studio API. The receiver used local image `43e124914` (image ID `sha256:b4a34f43b79db0f2a7aa85718d02bc700be284faa25af520813b1026610a033a`). Fourteen changed compiled files from `62d04e41b` were mounted read-only. The client sent a synthetic JSON tool span. Direct HTTP received 403. A lease-bearing request through the proxy received 403 with the option off. With the option on, a request missing its lease received 401. Two copies of the leased request each received 200 and left one signed self-reported span. The receipt was checked against the monitor key captured before delivery.

See [remote trace setup](OTLP_REMOTE_TRACES.md) for the boundary conditions. Production proxy configuration, real provider calls and the published image remain unverified by these fixtures.

### Repeat the conversation check

Use Node 22 and Python 3.12 in a disposable test account. Install the pinned clients before isolating the network. The runner uses the macOS sandbox for the Python process. On Linux, launch it inside a network namespace with only loopback. No model credential is required.

```sh
pnpm run build
work="$(mktemp -d)"
python3.12 -m venv "$work/client"
"$work/client/bin/python" -m pip install -r qualification/otel-agent-sdks/requirements.txt
node scripts/qualify-otel-agent-sdks.mjs "$work/client/bin/python"
```

The script prints the path to a private report. It starts a disposable local Studio, issues a synthetic lease for each project and compares the SDK records with receipts using a monitor key captured before delivery. Expect two Strands spans, three LangGraph spans and three OpenAI Agents spans. Each project should have one group and the three groups should differ, even with the same fictional ID. Keep the report private.

The [fixture](../qualification/otel-agent-sdks/record.py) supplies a single test session in each short-lived process. Strands receives `session.id` via the OpenTelemetry resource. LangGraph names a `thread_id` and OpenAI Agents names a `group_id`. In the tested versions LangSmith emits both in `langsmith.metadata.thread_id`. Setting `OTEL_RESOURCE_ATTRIBUTES` alone left both LangSmith paths unlinked. In a multi-user application give each conversation its own span metadata. A process-wide session value could group unrelated users together.

### Repeat the direct check

Use a disposable workspace and made-up data. For the client under test, set up a new signed project lease using the [onboarding guide](OBSERVABILITY_ONBOARDING.md). Add `--synthetic` to `amc observe otel-setup lease-file`. Pass the file only to the test process. Restrict its network access to the local Studio instance. Keep the token out of logs and command arguments.

1. In a fresh process, set `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` to the full local Studio URL ending in `/v1/traces`, and `OTEL_EXPORTER_OTLP_PROTOCOL` to `http/protobuf`. Set `OTEL_EXPORTER_OTLP_HEADERS` in memory to `x-amc-lease=` followed by the stripped contents of the lease file.
2. With Strands, call `StrandsTelemetry().setup_otlp_exporter()` before creating the tracer. Open an agent span, a tool child and then close both. With LangSmith, use `Client(tracing_mode="otel")` and `LANGSMITH_TRACING_MODE=otel` before enabling tracing. Confirm the OpenTelemetry exporter initialized. Pass that client to `LangChainTracer` for the graph, or to `OpenAIAgentsTracingProcessor` as the sole processor in `set_trace_processors` for the OpenAI SDK. Never add a second hosted exporter as part of this check.
3. Record only the trace ID, span ID, parent ID and operation locally with a span processor. Flush the framework and tracer provider before exit. Use the verification command above for each span, then compare the project trace with the source identifiers. Check the synthetic label and the self-reported evidence level separately.

This measured the package versions shown above. Review the exporter configuration before every upgrade. The [OpenTelemetry wire specification](https://opentelemetry.io/docs/specs/otlp/) distinguishes binary Protobuf from JSON and gRPC.
