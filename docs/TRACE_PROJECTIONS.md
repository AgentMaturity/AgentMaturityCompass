# Project trace projections

Begin with a [local export](OBSERVABILITY_ONBOARDING.md). A [private HTTPS proxy](OTLP_REMOTE_TRACES.md) can receive traces for one workspace when the owner enables it.

An owner can give an application a direct v1 observation lease with two signed route entries. The first permits POST delivery on `/hooks/otlp/v1/traces`. The second, `/hooks/otlp/projects/support/projection-v1-operations`, binds the lease to the `support` project's strict field policy. The receiver matches the first against the request and interprets the second as a literal enrollment marker. Project names use 1–63 lowercase letters, digits and hyphens, beginning with a letter or digit. One lease can name one project. Existing ordinary leases continue to use their original receipt format.

### How a span gets its label

New leases issued by `amc observe otel-setup lease-file` include `-operations` on the profile, before the optional region. A declared OpenInference kind takes precedence. If that field is absent, AMC reads one `gen_ai.operation.name`. It recognizes `invoke_agent`, `execute_tool`, `chat`, `generate_content`, `text_completion`, `embeddings` and the `chain` value seen from LangSmith. A duplicate or unknown field at the chosen level leaves the kind unknown. The structured retrieval option keeps its own document check. See [OpenTelemetry’s operation values](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/registry/attributes/gen-ai.md) and the [local SDK check](OTEL_SDK_QUALIFICATION.md#direct-python-exports).

The receipt keeps the resulting kind within the existing field policy. Neither a span name nor a prompt is used to fill this field. An agent action reported as a chain remains a chain. A signed receipt proves what AMC recorded. The operation itself remains self-reported.

Upgrade the receiver before issuing new leases. An older receiver refuses the new marker. Existing leases without the suffix keep their earlier meaning and can retry without changing the receipt ID. Stored events keep their original labels.

### Follow a conversation across uploads

**Receiver session** identifies one sealed upload. It can include spans from many conversations. **Reported conversation digest** is an optional way to group spans from the same application conversation across uploads and credential renewals.

Owners can choose to link conversations when issuing a new project credential.

```sh
amc observe otel-setup lease-file --agent support-bot --project support \
  --link-sessions --synthetic --out "$HOME/support-check.lease"
```

Start with fictional activity. Keep the credential private and out of the repository. A source span or its resource can supply one consistent string using `session.id`, `gen_ai.conversation.id`, `conversation.id` or `langsmith.metadata.thread_id`. The identifier must have a non-space character and fit in 1,024 UTF-8 bytes. Repeating a key within one attribute list, supplying conflicting values or using a non-string ID rejects the whole enrolled upload. With no declared ID, the span stays unlinked. AMC does not infer a conversation from a title, prompt or parent. [OpenTelemetry's session field](https://opentelemetry.io/docs/specs/semconv/registry/attributes/session/) and [GenAI conversation field](https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/) depend on the producer.

Open a span in Studio's trace investigation and choose **Show this conversation**. Only linked spans in the same project and agent appear. The CLI accepts `--conversation <digest>` for `amc trace spans` and saved views. For SDK list and export calls use `conversationDigest`. The API query parameter is `conversation`. Supply only the digest shown on a linked receipt. A query can appear in browser or service logs.

AMC uses HMAC-SHA-256 and a private workspace key. Its input separates the policy, workspace ID, project, agent, region and synthetic traffic. The signed lease pins a fingerprint of the key. The retained projection contains `sourceSession.digest` and `sourceSession.policySha256`. A conversation identifier is never needed to verify the original receiver seal. If the key is lost or changed, old linking credentials stop working. Issue a new credential and expect a new group. Protect `.amc/trace-session-link.key` and any backup containing it as confidential. A restored copy with the same key and scope can recompute the same groups.

Treat the digest as linkable data. Review retention, access and [sensitive-data handling](https://opentelemetry.io/docs/security/handling-sensitive-data/) before enabling it. A producer can copy or misreport an ID. Grouping cannot prove who participated or that the actions occurred. Leases issued without `--link-sessions` keep the previous field set.

### Region-bound trace enrollment

On a dedicated regional receiver, set `AMC_OTLP_RECEIVER_REGION` in the Studio process environment before starting Studio. Choose a deployment region code of 1–63 lowercase letters, digits or hyphens beginning with a letter or digit. Issue its project lease with the same code.

```sh
amc observe otel-setup lease-file --agent support-bot --project support --region eu-west-1 --out private.lease
amc observe otel-setup probe --agent support-bot --project support --region eu-west-1
```

The issuer signs the region inside the project enrollment marker. A regional receiver admits only matching project trace credentials. It rejects ordinary telemetry leases, unbound project leases and mismatches before reading the request body. Removing the receiver setting restores ordinary and unbound telemetry admission. A region-bound lease requires an explicitly configured receiver. Request headers and resource attributes do not set routing authority. Each new regional receipt includes the admitted routing region in signed event metadata. Pass `--region` to `otel-setup verify` to select it. Existing evidence retains its original identity. This check attests agreement between the lease and the receiver’s configured route. Physical data location, backups and downstream copies require independent evidence.

Use the project's OTLP onboarding command to issue the scoped lease and send the fixture; copy the project and agent from that enrollment. An enrolled application sends OTLP/HTTP JSON or protobuf to Studio on loopback; an enrollment that reads structured retrieval ranks or error categories accepts JSON only. Nested fields are subject to the existing request size, depth and observation limits. Each span needs a nonzero 32-hex-digit trace ID and nonzero 16-hex-digit span ID. Omit the parent ID on a root. A malformed identifier rejects the complete request. This profile admits traces exclusively.

The operator can search the local workspace, then reopen a result by its four scope and identity fields.

```sh
amc trace spans --agent support-bot --project support --status error --kind TOOL --limit 20
amc trace span --agent support-bot --project support --lease "$LEASE_ID" --event "$EVENT_ID"
```

The list returns JSON. Use `--trace`, `--lease`, `--kind`, `--status`, `--from` or `--until` to filter it. Times filter the reported start in Unix milliseconds and include the lower boundary and exclude the upper one. Status values are `ok`, `error` and `unset`. The semantic kind is one of the retained uppercase enum values. Reading another page requires the same parameters, including the limit, and `--cursor` with the previous result's `nextCursor` or `previousCursor`. An authenticated cursor expires after 15 minutes and fixes the ingestion watermark. Refresh to see later arrivals. A sparse filter may return an empty page with a continuation, as the query examines at most 256 candidate arrivals per call.

The retained signed event contains normalized IDs, original parent, semantic and transport kinds, bounded reported times and token counts, workspace, agent, project, lease, traffic class and the policy digest. Unknown usage remains null and reported zero remains zero. The source event is self-reported. A signed synthetic claim on the lease marks demo traffic. Ordinary enrolled traffic has an unclassified origin. The raw source, attribute keys, names, prompts, outputs, model parameters, document bodies, tool arguments and arbitrary free text are omitted before the strict writer runs. The returned event hash and payload digest identify the signed minimized observation. The session ID identifies its seal.

The read service reopens the stored event, checks its bytes, signature, seal, policy and scope and omits archived or pruned observations. The same content retried under one lease resolves to the same event. A changed permitted field creates a new event. Distinct leases carry distinct origins, including after credential rotation. Tree links use the same lease, trace and watermark. A parent with different conversation linkage stays unavailable. Multiple candidate parents, detected cycles and an unresolvable parent have explicit display states. An original parent ID survives a missing parent; on a later query the display link can resolve when the parent has arrived.

These commands run with the local workspace operator's filesystem authority. The project selector constrains results; a user with direct access to the database already has workspace-level access. Studio checks authorization for the requested agent and project on every read. Region-specific storage admission follows the workspace's existing residency profile. Enroll only eligible projects in that workspace. Stop future submissions by revoking their ingress lease. Existing signed observations retain their normal verification and retention lifecycle. There is no second content-bearing index to purge or rebuild.

The current implementation supports the local SQLite ledger and direct leases. Pagination authenticates its cursor with a dedicated 32-byte local key provisioned during the first strict write. Include that private workspace file in a restore to continue existing cursors. Readers can paginate with signing disabled. Named local readers use [project grants](PROJECT_TRACE_ACCESS.md). Reviewed experiments export a [portable decision packet](REVIEWED_TRACE_DECISIONS.md). [Local load and recovery measurements](LOCAL_TRACE_RECOVERY.md) cover one machine. Cross-lease parent reconciliation and target-topology capacity qualification remain open.

## Inspect retrieval results

An issuer can add `--retrieval-ranks` to `amc observe otel-setup lease-file` for an application that emits indexed retrieval document attributes. This signed lease enables a separate allowlist on spans explicitly identified as `RETRIEVER`. Studio, the scoped JSON export and the offline investigation table show each reported position (one-based) and its numerical score. A missing, malformed or conflicting score appears as unavailable. Measured zero is shown as zero. Gaps in positions are preserved, and the first 32 reported positions are displayed with a truncation notice when needed. Document identifiers, bodies and metadata values are discarded. Each score or position change produces a distinct signed observation. Unbound applications keep their original projection contract.

For a new application that emits OpenTelemetry GenAI retrieval documents, issue a fresh lease using `amc observe otel-setup lease-file --structured-retrieval-ranks` with the normal project, agent and output options. This policy accepts a span explicitly marked `gen_ai.operation.name=retrieval` or `openinference.span.kind=RETRIEVER`. Conflicting markers withhold the document table. The source attribute `gen_ai.retrieval.documents` can contain an OTLP array of key-value lists or a JSON string encoding an array of objects. Each object's own numeric `score` is read in source order. Only the first 32 array positions are examined. Malformed elements leave gaps, and a document with no usable score shows “Unavailable”. Duplicate or malformed top-level lists yield no positions. The structured lease rejects the entire export with HTTP 400 if a JSON object repeats a member name on the wire. The HTTP receiver caps JSON text at 16 KiB. The structured parser caps it at 64 KiB when used directly. The receiver permits up to 12 nested levels inside an enrolled native document attribute. A native document with more than 64 fields has an unavailable score. When both collection formats are present, the structured list is authoritative. An absent structured attribute permits the prior indexed format. [OpenTelemetry GenAI retrieval document convention](https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/#gen-ai-retrieval-documents)

Existing indexed-only leases keep their original receipt policy and historical digests. The new lease records a separate policy digest. Both versions retain only position and numeric score. The presence of documents alone never assigns a retrieval span kind.

## Saved investigations and offline reading

Add `--columns parent,tokens,duration` to choose the order and contents of the result columns in Studio and the offline report. Span selection remains available in the first column. A view saved by an earlier build opens with the original columns. Save a named filter set, then use the returned content-derived ID to reopen it. Saving identical settings twice yields the same ID. Changed settings produce another ID. The saved record contains filter parameters. Opening the view queries and verifies current scoped receipts.

```sh
amc trace view save "Failed tools" --agent support-bot --project support --kind TOOL --status error
amc trace view list --agent support-bot --project support
amc trace view open "$VIEW_ID" --agent support-bot --project support
amc trace view open "$VIEW_ID" --agent support-bot --project support --html
```

The save command prints `id` and `studioPath`. Open the path relative to your workspace’s Studio root, or share the resulting URL with another authorized reader. The saved link reopens the named filter definition. Editing the filters in Studio starts a new search. Follow **Return to investigation results** from span or parent details to restore the page, filters and focused row. Downloading JSON uses the same filters and page cursor. A revoked grant prevents further reads from previously shared links.

HTML output is a self-contained page on standard output. If you choose to save it, keep the resulting local copy under the workspace's handling and retention rules. The table contains the same permitted data as the JSON page, with keyboard-operable details, UTC timestamps, measured duration and local links to displayed parents. Receipts show their event hash, payload digest, policy, lease, original parent and trust. An offline copy is a snapshot; reopening a saved view rechecks the evidence. Pass the report's previous or next cursor to `view open` to navigate the same snapshot. Strict HTTP responses expose per-request `x-amc-otlp-submitted`, `x-amc-otlp-recorded` and `x-amc-otlp-duplicates` counts.

## Studio and TypeScript

In Studio, open **Investigate project traces** from an agent's sessions or navigate to `/trace-investigation`. Enter the agent and project, then select a span or its verified parent. **From** and **Until** take a date and a time in the time zone of the computer that runs AMC, and the page names that zone. A link that carries epoch milliseconds keeps working. The link retains its scope. Every HTTP read checks the tracked human session. Workspace owners can open any scoped source. Viewers, operators and auditors need a signed grant for the precise agent and project. Anonymous, bootstrap admin, agent credentials and demo sessions cannot borrow a human role. Local workspace CLI access uses the filesystem authority described above. This page is capped at a workspace ledger of 5,000 events for the pilot.

The TypeScript reader calls the same data service as Studio. Studio requires a current authorized human session. Browser callers use their same-origin cookie. A Node caller can supply the tracked session cookie through `sessionCookie`.

```ts
import { createProjectTraceReader } from "agent-maturity-compass";

const reader = createProjectTraceReader({ baseUrl: "http://127.0.0.1:3212" });
const page = await reader.list({ agentId: "support-bot", projectId: "support", status: "error" });
if (page.spans.length) {
  const { agentId, projectId, eventId, leaseId } = page.spans[0];
  const source = await reader.open({ agentId, projectId, leaseId, eventId });
  console.log(source.eventHash);
}
```

The JSON endpoints are `GET /api/v1/trace-projections/spans` and `GET /api/v1/trace-projections/span`. Both take `project` and `agent`. The list uses the CLI filter names. Exact detail also requires `lease` and `event`. A stale cursor returns HTTP 400 and a fresh query starts a new snapshot. Cross-project or missing source handles return 404 to an authorized reader. Responses disable caching. The Studio download link and the SDK’s `exportPage` method return one verified page under the same filters, snapshot cursor and role checks. See [Project trace access](PROJECT_TRACE_ACCESS.md) for issuing, expiring and revoking grants.
