/**
 * OTLP/HTTP receiver (Watch): `POST /v1/traces`, `/v1/logs` and `/v1/metrics` on Studio, so an agent runtime that
 * exports OpenTelemetry connects by setting a few variables (`amc connect --print-env --runtime <runtime>`). OTLP
 * export is a POST from the agent (OTLP 1.11.1, "OTLP/HTTP", https://opentelemetry.io/docs/specs/otlp/, read
 * 2026-11-16); nothing here pulls.
 *
 * Loopback by default. Remote traces require TLS at a named proxy and a dedicated project lease.
 * All requests require a `hook:observe` lease covering the appropriate `/hooks/otlp` path (the lease is a signed
 * token, checked by signature, never by string comparison), rate-limited per lease. Every failed check answers 401
 * with no detail. Limits are applied before anything is stored: body size (also after gzip is inflated), records per
 * request, attributes per record and string length; over a limit answers 413 and stores nothing of the request.
 * Records per minute have counters of their own (hookIntake.ts TELEMETRY_LIMITS). An exporter drops a batch it cannot
 * deliver, so every request refused for its size, form or rate leaves a signed row that says so (recordRefusedTelemetry,
 * the intake summary for records per minute); a lease over its requests per minute leaves one such row a minute.
 * What arrives is what the runtime says about itself, so every row is SELF_REPORTED: AMC did not see the call. The
 * agent is always the lease's own; the ledger runtime is always "unknown"; the runtime the request names is kept only
 * as `reportedBy`. Privacy: digests only. Numbers, booleans and a short list of names (model, tool, event, status, ids)
 * are kept only when the value is a plain token (letters, digits and `._:/@-`, no spaces, at most 64 characters); every
 * other value, and any name that is not such a token, is stored as its SHA-256 and length, never its text. The session id
 * is stored as the digest the hook observations use (`<runtime>\0<session id>`), so rows join on session, prompt id
 * and tool_use_id. Encodings: JSON on every path, and protobuf on `/v1/traces` (otlpProtobuf.ts decodes it into the
 * object the JSON mapping gives, after the lease and size checks, so both encodings share every check below). This
 * receiver answers a protobuf request in protobuf; the answers Studio gives before it is reached (for example shutdown, host and
 * client address checks, Studio's write limit) are JSON. Structured trace enrollments, logs and metrics read JSON only (415).
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { verifyBridgeLease } from "../bridge/bridgeAuth.js";
import { consumeObservedHookRateLimit } from "../bridge/hookIngress.js";
import { recordRefusedTelemetry } from "../bridge/claudeCodeObservations.js";
import { IntakeCounters, TELEMETRY_BATCH_RECORDS } from "../bridge/hookIntake.js";
import { HookControlError } from "../bridge/hookProviders.js";
import { recordLeasedObservation } from "../bridge/leasedObservation.js";
import { openLedger, type AppendEvidenceInput } from "../ledger/ledger.js";
import { assertStorageAdmission } from "../residency/checkEgress.js";
import type { LeasePayload } from "../leases/leaseSchema.js";
import { decodeOtlpTraceRequest, encodeRpcStatus, OtlpProtobufError } from "./otlpProtobuf.js";
import { isStructuredRetriever, structuredRetrievalAttribute } from "./retrievalRanks.js";
import { sessionAttributes, sourceSessionLinker } from "./traceSessionLink.js";
import { minimizeTraceSpan, projectionEventId, projectionEnrollment, validProjectionRegion, provisionProjectionCursorKey, TRACE_PROJECTION_POLICY_SHA256, type ProjectionBody } from "./traceProjection.js";
import { directLocalOtlp, type OtlpIngress } from "../studio/otlpIngress.js";
import { readCappedBytes } from "../standards/acs/acsGuardianHttp.js";
import { sha256Hex } from "../utils/hash.js";
import { assertNoDuplicateJsonKeys, canonicalize } from "../utils/json.js";

type OtlpSignal = "traces" | "logs" | "metrics";
/** The nested lists of an export request that hold its records. */
const LISTS = {
  traces: ["resourceSpans", "scopeSpans", "spans"], logs: ["resourceLogs", "scopeLogs", "logRecords"], metrics: ["resourceMetrics", "scopeMetrics", "metrics"]
} as const;
const SIGNALS: Readonly<Record<string, OtlpSignal>> = { "/v1/traces": "traces", "/v1/logs": "logs", "/v1/metrics": "metrics" };
/** The lease route OTLP requests are checked against; a lease whose route list holds `/hooks` or `/hooks/otlp` covers it. */
export const OTLP_LEASE_ROUTE = "/hooks/otlp";
// Records per request: the batch OpenTelemetry's exporters send unless told otherwise. 4 MiB is 8 KiB for each of them, and
// the largest message OpenTelemetry's own Collector takes over gRPC by default.
// Depth (the request is 0; each object and array adds one): 16 admits a flat list of scalars in the attributes of resources,
// scopes, spans, span events, links, log records and metric data points, not exemplars (its members sit at 13 on a span or
// log record, 15 on an event or link, 16 on a metric data point, 18 on an exemplar) and a flat key-value list on spans,
// events, links and log records; a list of key-value lists on a span (17) stays refused.
export const OTLP_LIMITS = Object.freeze({ bodyBytes: 4_194_304, records: TELEMETRY_BATCH_RECORDS, attributesPerRecord: 128, stringBytes: 16_384, depth: 16 });
export const isOtlpPath = (pathname: string): boolean => Object.hasOwn(SIGNALS, pathname);
/** OTLP/HTTP's binary encoding; the answer to such a request is binary too, chosen from this header alone. */
const PROTOBUF_TYPE = /^application\/x-protobuf\s*(;|$)/i;
type Receiver = "otlp-http-json" | "otlp-http-protobuf";

/** Runtimes AMC names from the prefix of their own event, span and metric names (a label only: the request says so). */
const RUNTIME_PREFIXES: ReadonlyArray<readonly [string, string]> = [["claude_code.", "claude-code"], ["codex.", "codex"], ["gemini_cli.", "gemini-cli"]];
/** String attributes kept as sent when they are short printable text: names and ids, never content. */
const CLEAR_KEYS = new Set([
  "event.name", "prompt.id", "prompt_id", "tool_use_id", "tool_name", "decision", "source", "success", "status", "status_code", "type", "model",
  "agent_id", "parent_agent_id", "app.version", "terminal.type", "service.name", "service.version", "error.type",
  "gen_ai.operation.name", "gen_ai.provider.name", "gen_ai.system", "gen_ai.request.model", "gen_ai.response.model", "gen_ai.tool.name",
  "gen_ai.tool.call.id", "gen_ai.token.type",
]);
/** Counts and durations some runtimes send as text: kept when the text is a plain number. */
const NUMERIC_KEY = /(tokens|_count|_ms|_usd|_length|\.sequence)$/;
/** A value kept as sent: a plain token (no spaces, at most 64 characters). Anything else is stored as its SHA-256 and length. */
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,63}$/;
const UNIT = /^\{?[A-Za-z0-9._/%-]{1,32}\}?$/;
const SAFE_KEY = /^[A-Za-z0-9_.-]{1,128}$/;
const PLAIN_NUMBER = /^-?\d{1,18}(\.\d{1,9})?$/;

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
const text = (value: unknown): string | null => (typeof value === "string" && TOKEN.test(value) ? value : null);
const digestOf = (value: string): { sha256: string; length: number } => ({ sha256: sha256Hex(value), length: Buffer.byteLength(value, "utf8") });
/** A short text field (severity, unit): kept when it matches `pattern`, else its digest; null when absent. */
const tokenOrDigest = (value: unknown, pattern = TOKEN) => (typeof value !== "string" ? null : pattern.test(value) ? value : digestOf(value));

/** One OTLP AnyValue as AMC stores it: typed numbers and booleans, allow-listed names, and a digest for everything else. */
function reported(key: string, raw: unknown): unknown {
  const value = object(raw);
  if (typeof value.boolValue === "boolean") return value.boolValue;
  if (value.intValue !== undefined || value.doubleValue !== undefined) {
    const number = Number(value.intValue ?? value.doubleValue);
    return Number.isFinite(number) ? number : null;
  }
  if (typeof value.stringValue === "string") {
    if (CLEAR_KEYS.has(key) && TOKEN.test(value.stringValue)) return value.stringValue;
    if (NUMERIC_KEY.test(key) && PLAIN_NUMBER.test(value.stringValue)) return Number(value.stringValue);
    return digestOf(value.stringValue);
  }
  return digestOf(canonicalize(raw ?? null));
}

/** OTLP `attributes` as a flat map of raw AnyValues; a key that is not a plain dotted name is counted, never stored. */
function rawAttributes(...lists: unknown[]): { attrs: Map<string, unknown>; unreadableKeys: number } {
  const attrs = new Map<string, unknown>();
  let unreadableKeys = 0;
  for (const item of lists.flatMap(list)) {
    if (typeof item.key === "string" && SAFE_KEY.test(item.key)) attrs.set(item.key, item.value);
    else unreadableKeys += 1;
  }
  return { attrs, unreadableKeys };
}

interface OtlpRow {
  signal: OtlpSignal;
  name: string;
  /** The runtime the request names by its event prefix: what it says about itself, never a trust input. */
  reportedBy: string;
  sessionSha256: string | null;
  promptId: string | null;
  toolUseId: string | null;
  body: Json;
}

/** A log body that is an event name (`claude_code.user_prompt`): used to name the row only in that strict form, never as free text. */
const EVENT_NAME_BODY = /^(claude_code|codex|gemini_cli)\.[a-z0-9_.]{1,96}$/;

function row(signal: OtlpSignal, names: unknown[], attributeLists: unknown[], extra: Json, body?: unknown): OtlpRow {
  const { attrs, unreadableKeys } = rawAttributes(...attributeLists);
  const hint = typeof body === "string" && EVENT_NAME_BODY.test(body) ? [body] : [];
  const sent = names.filter((name): name is string => typeof name === "string" && name.length > 0);
  const candidates = [...hint, ...sent.filter((name) => TOKEN.test(name))];
  // A name that is not a plain token ("chat my-model", free text) is kept only as `sha256:<digest>`.
  const known = RUNTIME_PREFIXES.flatMap(([prefix, runtime]) => {
    const name = candidates.find((candidate) => candidate.startsWith(prefix));
    return name ? [{ name, reportedBy: runtime }] : [];
  })[0] ?? { name: candidates[0] ?? (sent[0] === undefined ? "unreadable" : `sha256:${sha256Hex(sent[0])}`), reportedBy: "unknown" };
  const stringOf = (key: string): string | null => text(object(attrs.get(key)).stringValue);
  const session = sessionAttributes.map((key) => object(attrs.get(key)).stringValue).find((value): value is string => typeof value === "string" && value.length > 0);
  const attributes = Object.fromEntries([...attrs].filter(([key]) => !sessionAttributes.includes(key)).map(([key, value]) => [key, reported(key, value)]));
  const joins = { sessionSha256: session ? sha256Hex(`${known.reportedBy}\0${session}`) : null, promptId: stringOf("prompt.id") ?? stringOf("prompt_id"),
    toolUseId: stringOf("tool_use_id") ?? stringOf("gen_ai.tool.call.id") };
  return { signal, ...known, ...joins, body: { type: "OTLP_RECEIVED", claim: "self-reported", signal, name: known.name, reportedBy: known.reportedBy,
    ...joins, ...extra, attributes, ...(unreadableKeys > 0 ? { unreadableKeys } : {}) } };
}

const nanos = (value: unknown): string | null => (typeof value === "string" || typeof value === "number" ? text(String(value)) : null);

/** The records of one request in OTLP's nesting: one per span, log record or metric data point, with its resource. */
function records(signal: OtlpSignal, request: unknown): Array<{ record: Json; resource: Json; metric?: Json; kind?: string }> {
  const top = object(request);
  const out: Array<{ record: Json; resource: Json; metric?: Json; kind?: string }> = [];
  const [resources, scopes, items] = LISTS[signal];
  for (const resource of list(top[resources])) for (const scope of list(resource[scopes])) for (const item of list(scope[items])) {
    if (signal !== "metrics") { out.push({ record: item, resource }); continue; }
    const kind = ["sum", "gauge", "histogram", "exponentialHistogram", "summary"].find((key) => item[key] !== undefined) ?? "unknown";
    for (const point of list(object(item[kind]).dataPoints)) out.push({ record: point, resource, metric: item, kind });
  }
  return out;
}

/** Why the request is over a limit (strings and depth anywhere in it, attributes per record, record count), or null. */
function otlpLimitBreach(signal: OtlpSignal, request: unknown, structuredRanks = false): string | null {
  const structuredRecords = structuredRanks && signal === "traces" ? records(signal, request) : null;
  if (structuredRecords && structuredRecords.length > OTLP_LIMITS.records) return `more than ${OTLP_LIMITS.records} records`;
  const documentValues = new WeakSet<object>();
  for (const { record } of structuredRecords ?? []) {
    const attributes = list(record.attributes);
    if (attributes.length > OTLP_LIMITS.attributesPerRecord || !isStructuredRetriever(attributes)) continue;
    for (const field of attributes) {
      const wire = object(field.value);
      if (field.key === structuredRetrievalAttribute && Object.keys(wire).length === 1 && Array.isArray(object(wire.arrayValue).values)) {
        documentValues.add(wire);
      }
    }
  }
  const stack: Array<[unknown, number, number]> = [[request, 0, OTLP_LIMITS.depth]];
  while (stack.length > 0) {
    const [value, depth, limit] = stack.pop()!;
    if (depth > limit) return `nesting deeper than ${limit}`;
    if (typeof value === "string" && Buffer.byteLength(value, "utf8") > OTLP_LIMITS.stringBytes) return `a string longer than ${OTLP_LIMITS.stringBytes} bytes`;
    if (value !== null && typeof value === "object") {
      // Native OTLP represents one document score inside nested array, kvlist and AnyValue containers.
      const childLimit = documentValues.has(value) ? depth + 12 : limit;
      for (const item of Object.values(value)) stack.push([item, depth + 1, childLimit]);
    }
  }
  const found = structuredRecords ?? records(signal, request);
  if (found.length > OTLP_LIMITS.records) return `more than ${OTLP_LIMITS.records} records`;
  const tooMany = found.some(({ record, resource }) => list(record.attributes).length + list(object(resource.resource).attributes).length > OTLP_LIMITS.attributesPerRecord);
  return tooMany ? `a record with more than ${OTLP_LIMITS.attributesPerRecord} attributes` : null;
}

const requestLimitRows = new IntakeCounters({ lease: 1, windowMs: 60_000, maxEntries: 4_096, summaryIds: 0 });
const TOO_LARGE = `The OTLP request is larger than ${OTLP_LIMITS.bodyBytes / 1_048_576} MiB; lower the exporter's batch size.`;

/** The 413 sentence for a limit breach: batch-size advice only where a smaller batch helps. */
function limitRefusal(breach: string): string {
  const advice = breach.startsWith("more than ") ? "Lower the exporter's batch size."
    : breach.startsWith("nesting ") ? "An attribute value nests deeper than AMC reads where it sits: AMC always reads scalars, lists of scalars (not on exemplars) and "
      + "key-value lists of scalars (not on metric data points or exemplars), and reads a value nested more deeply only where it stays within that limit."
      : "A smaller batch does not help: the exporter must send shorter values or fewer attributes on that record.";
  return `The OTLP request has ${breach}; nothing was recorded. ${advice}`;
}

/** The rows of one OTLP/HTTP JSON export request: one per span, log record or metric data point. Call otlpLimitBreach first. */
function otlpRows(signal: OtlpSignal, request: unknown): OtlpRow[] {
  return records(signal, request).map(({ record, resource, metric, kind }) => {
    const resourceAttrs = object(resource.resource).attributes;
    if (signal === "traces") {
      return row(signal, [record.name], [resourceAttrs, record.attributes], { traceId: text(record.traceId), spanId: text(record.spanId),
        parentSpanId: text(record.parentSpanId), startTimeUnixNano: nanos(record.startTimeUnixNano), endTimeUnixNano: nanos(record.endTimeUnixNano),
        statusCode: typeof object(record.status).code === "number" ? object(record.status).code : null });
    }
    if (signal === "logs") {
      const body = object(record.body).stringValue;
      const eventName = list(record.attributes).find((item) => item.key === "event.name");
      return row(signal, [record.eventName, object(eventName?.value).stringValue],[resourceAttrs, record.attributes], { timeUnixNano: nanos(record.timeUnixNano),
        severityText: tokenOrDigest(record.severityText), bodyDigest: typeof body === "string" ? digestOf(body) : null }, body);
    }
    const value = Number(record.asInt ?? record.asDouble ?? record.sum);
    const count = Number(record.count);
    return row(signal, [metric!.name], [resourceAttrs, record.attributes], { metricKind: kind, unit: tokenOrDigest(metric!.unit, UNIT),
      value: Number.isFinite(value) ? value : null, count: Number.isFinite(count) && record.count !== undefined ? count : null, timeUnixNano: nanos(record.timeUnixNano) });
  });
}

type ReceiverRecord = Pick<AppendEvidenceInput, "ts" | "meta"> & { id: string; payload: string };

function writeSealedExport(workspace: string, records: ReceiverRecord[], strictProjection: boolean): number {
  const ledger = openLedger(workspace, process.env.AMC_NO_SIGN === "1" ? { store: "unsigned" } : {});
  try {
    let publish = () => {};
    const recorded = ledger.db.transaction(() => {
      const exists = ledger.db.prepare("SELECT 1 FROM evidence_events WHERE id = ?");
      const byId = new Map(records.map(record => [record.id, record]));
      const fresh = [...byId.values()].filter(record => !exists.get(record.id));
      if (!fresh.length) return 0;
      if (strictProjection) provisionProjectionCursorKey(workspace);
      const sessionId = `otlp-receiver-${randomUUID()}`;
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc-otlp-receiver", binarySha256: sha256Hex("amc-otlp-receiver") });
      ledger.appendEvidenceBatch(fresh.map(record => ({
        ...record, sessionId, runtime: "unknown", eventType: "metric", inline: true, payloadExt: "json",
      })), { autoLink: !strictProjection, deferSpanExport: effect => { publish = effect; } });
      ledger.sealSession(sessionId);
      return fresh.length;
    }).immediate();
    publish();
    return recorded;
  } finally { ledger.close(); }
}

/** A retry uses the original receiver IDs. Keep the batch and its seal together under capacity pressure. */
function recordOtlpRows(input: { workspace: string; agentId: string; leaseId: string; claimKind?: "synthetic_example"; rows: OtlpRow[]; receiver: Receiver; now?: number }): { recorded: number; duplicates: number } {
  const recorded = writeSealedExport(input.workspace, input.rows.map(item => ({
    id: `otlp_${sha256Hex(canonicalize([input.agentId, item.body])).slice(0, 44)}`, ts: input.now, payload: JSON.stringify(item.body),
    meta: { auditType: "OTLP_RECEIVED", trustTier: "SELF_REPORTED", claim: "self-reported", receiver: input.receiver, agentId: input.agentId,
      leaseId: input.leaseId, ...(input.claimKind ? { claimKind: input.claimKind } : {}), signal: item.signal, name: item.name,
      reportedBy: item.reportedBy, sessionSha256: item.sessionSha256, promptId: item.promptId, toolUseId: item.toolUseId, rawPayloadStored: false },
  })), false);
  return { recorded, duplicates: input.rows.length - recorded };
}

/** Strict enrollment uses a sealed, scoped source row as its own rebuildable projection. */
function recordProjectedSpans(workspace: string, lease: LeasePayload, projectId: string, spans: ProjectionBody[], receiver: Receiver, routingRegion?: string): number {
  assertStorageAdmission(workspace);
  if (process.env.AMC_NO_SIGN === "1") throw new Error("Signed projection storage unavailable.");
  return writeSealedExport(workspace, spans.map(body => ({
    id: projectionEventId(body), payload: canonicalize(body),
    meta: { auditType: "OTLP_RECEIVED", trustTier: "SELF_REPORTED", claim: "self-reported", receiver,
      rawPayloadStored: false, signal: "traces", workspaceId: lease.workspaceId, agentId: lease.agentId,
      projectId, leaseId: lease.leaseId, ...(lease.claimKind ? { claimKind: lease.claimKind } : {}),
      ...(body.sourceSession ? { sourceSessionPolicy: body.sourceSession.policySha256 } : {}),
      ...(body.errorCause ? { errorCategoryPolicy: body.errorCause.policySha256 } : {}),
      ...(body.retrieval ? { retrievalRankPolicy: body.retrieval.policySha256 } : {}),
      ...(routingRegion === undefined ? {} : { routingRegion }), projectionPolicySha256: TRACE_PROJECTION_POLICY_SHA256 },
  })), true);
}

function answer(res: ServerResponse, status: number, body: Json): true {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
  return true;
}

/** A protobuf answer: an empty ExportTraceServiceResponse (zero bytes) on success, a google.rpc.Status otherwise. */
function answerProtobuf(res: ServerResponse, status: number, body: Buffer): true {
  res.writeHead(status, { "content-type": "application/x-protobuf", "cache-control": "no-store" });
  res.end(body);
  return true;
}

/** The request body, at most `max` bytes as read and (for gzip) after inflating; null when over. */
async function readBody(req: IncomingMessage, max: number, gzipped: boolean): Promise<Buffer | null> {
  const raw = await readCappedBytes(req, max);
  if (raw === null || !gzipped) return raw;
  try {
    return await promisify(gunzip)(raw, { maxOutputLength: max });
  } catch (error) {
    if (error instanceof RangeError || (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") return null;
    throw Object.assign(new Error("not gzip"), { status: 400 });
  }
}

/**
 * Answer one OTLP/HTTP export request on Studio. Errors are JSON `{ code, message }`, or a protobuf google.rpc.Status
 * with the same message when the request's content type is protobuf; 429 and 503 are retryable, as OTLP defines.
 * Nothing is stored unless every check and limit passed.
 */
export async function handleOtlpHttp(options: { workspace: string; req: IncomingMessage; res: ServerResponse; url: URL; pathname: string; ingress?: OtlpIngress }): Promise<true> {
  const { req, res, workspace } = options;
  const signal = SIGNALS[options.pathname]!;
  const type = String(req.headers["content-type"] ?? "");
  const protobuf = PROTOBUF_TYPE.test(type);
  const refuse = (status: number, message: string): true => (protobuf ? answerProtobuf(res, status, encodeRpcStatus(message)) : answer(res, status, { code: status, message }));
  const ingress = options.ingress ?? (directLocalOtlp(req) ? "local" : "denied");
  if (ingress === "denied" || (ingress === "remote-traces" && signal !== "traces")) {
    return refuse(403, "This OTLP signal is unavailable from this connection.");
  }
  const auth = verifyBridgeLease({ workspace, requestUrl: options.url, headers: req.headers, routePath: `${OTLP_LEASE_ROUTE}${options.pathname}`, requiredScope: "hook:observe" });
  if (!auth.ok || !auth.payload) return refuse(401, "Unauthorized");
  if ((req.method ?? "GET").toUpperCase() !== "POST") return refuse(405, "OTLP export is a POST; AMC's receiver answers nothing else on this path.");
  const lease = auth.payload;
  let enrollment: ReturnType<typeof projectionEnrollment>;
  try { enrollment = projectionEnrollment(lease); }
  catch { return refuse(403, "Invalid project or region binding for this lease."); }
  if (ingress === "remote-traces" && (!enrollment || lease.scopes.length !== 1 || lease.routeAllowlist.length !== 2 ||
      !lease.routeAllowlist.includes(OTLP_LEASE_ROUTE + "/v1/traces") || lease.expiresTs - lease.issuedTs > 600_000)) {
    return refuse(403, "Remote export requires a dedicated project trace lease valid for at most ten minutes.");
  }
  const configuredRegion = process.env.AMC_OTLP_RECEIVER_REGION;
  if (configuredRegion !== undefined && !validProjectionRegion(configuredRegion)) return refuse(503, "Receiver region configuration is invalid.");
  if (enrollment?.region !== configuredRegion) return refuse(403, "Lease does not match this receiver's routing region.");
  if (enrollment && signal !== "traces") return refuse(403, "This lease admits strict project trace projections only.");
  const structuredRanks = enrollment?.retrievalRanks === "structured";
  /** Refuse a request whose records may now be lost: say it in one signed row, then answer. */
  const drop = (status: number, reason: string, held: number | null = null): true => {
    try { recordRefusedTelemetry({ workspace, agentId: lease.agentId, leaseId: lease.leaseId, status, reason, records: held }); }
    catch { process.stderr.write("[amc] OTLP receiver refused a request and could not record that.\n"); }
    return refuse(status, reason);
  };
  try {
    const limit = consumeObservedHookRateLimit({ workspace, leaseId: auth.payload.leaseId, authenticatedAgentId: auth.payload.agentId,
      maxRequestsPerMinute: auth.payload.maxRequestsPerMinute, routePath: OTLP_LEASE_ROUTE });
    if (!limit.allowed) {
      res.setHeader("retry-after", String(limit.retryAfterSeconds));
      const first = requestLimitRows.admit({ workspace, lease: lease.leaseId, session: "" }, Date.now()) === null;
      return (first ? drop : refuse)(429, "Too many OTLP requests for this lease; the exporter may retry later.");
    }
    if (protobuf && signal !== "traces") {
      return drop(415, "AMC's OTLP receiver: traces may be sent as protobuf; logs and metrics are read as JSON only. Send them as http/json, or turn them off.");
    }
    if (protobuf && (structuredRanks || enrollment?.errorCategories)) {
      return drop(415, "This lease's structured trace enrollment reads JSON only. Send its traces through the Collector recipe (amc observe otel-setup collector-config), which delivers JSON.");
    }
    if (!protobuf && !/^application\/json\b/i.test(type)) {
      return drop(415, "AMC's OTLP receiver reads JSON, or protobuf for traces. Set OTEL_EXPORTER_OTLP_PROTOCOL=http/json (or http/protobuf for traces only) in the agent's environment.");
    }
    const encoding = String(req.headers["content-encoding"] ?? "identity").toLowerCase();
    if (encoding !== "identity" && encoding !== "gzip") return drop(415, "AMC's OTLP receiver reads plain or gzip bodies only.");
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > OTLP_LIMITS.bodyBytes) return drop(413, TOO_LARGE);
    let raw: Buffer | null;
    try { raw = await readBody(req, OTLP_LIMITS.bodyBytes, encoding === "gzip"); } catch { return drop(400, "The OTLP request body is not valid gzip."); }
    if (raw === null) return drop(413, TOO_LARGE);
    let parsed: unknown;
    if (protobuf) {
      try { parsed = decodeOtlpTraceRequest(raw, OTLP_LIMITS); }
      catch (error) {
        if (!(error instanceof OtlpProtobufError)) throw error;
        return error.status === 413 ? drop(413, limitRefusal(error.message)) : drop(400, `The OTLP request body is not a valid protobuf export request: ${error.message}.`);
      }
    } else {
      const rawText = raw.toString("utf8");
      try { parsed = JSON.parse(rawText); } catch { return drop(400, "The OTLP request body is not JSON."); }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return drop(400, "The OTLP request body is not an export request.");
      const [outer] = LISTS[signal];
      if (Object.keys(parsed).length > 0 && !Object.hasOwn(parsed, outer)) return drop(400, `The OTLP request body has no ${outer} list; nothing was recorded.`);
      if (structuredRanks || enrollment?.errorCategories || enrollment?.sessionKeyId) {
        try { assertNoDuplicateJsonKeys(rawText); }
        catch { return drop(400, "Structured trace JSON must use unique object member names."); }
      }
    }
    const receiver: Receiver = protobuf ? "otlp-http-protobuf" : "otlp-http-json";
    const breach = otlpLimitBreach(signal, parsed, structuredRanks);
    const held = records(signal, parsed).length;
    if (breach) return drop(413, limitRefusal(breach), held);
    if (enrollment) {
      const {projectId, region} = enrollment;
      const link = sourceSessionLinker(workspace, lease, enrollment);
      const admitted: ProjectionBody[] = [];
      for (const { record, resource } of records("traces", parsed)) {
        const span = minimizeTraceSpan(record, lease, enrollment);
        if (!span) return drop(400, "A trace, span or parent ID was invalid. No spans were recorded.", held);
        const sourceSession = link?.(object(resource.resource).attributes, record.attributes);
        if (sourceSession === null) return drop(400, "Conflicting or invalid conversation identifiers. No spans were recorded.", held);
        admitted.push(sourceSession ? { ...span, sourceSession } : span);
      }
      const recorded = recordLeasedObservation({ workspace, agentId: lease.agentId, leaseId: lease.leaseId, sessionId: "otlp", provider: "otlp", count: admitted.length },
        "the OTLP trace projection", () => recordProjectedSpans(workspace, lease, projectId, admitted, receiver, region));
      res.setHeader("x-amc-otlp-submitted", admitted.length);
      res.setHeader("x-amc-otlp-recorded", recorded);
      res.setHeader("x-amc-otlp-duplicates", admitted.length - recorded);
      return protobuf ? answerProtobuf(res, 200, Buffer.alloc(0)) : answer(res, 200, {});
    }
    const rows = otlpRows(signal, parsed);
    const { agentId, leaseId, claimKind } = lease;
    recordLeasedObservation({ workspace, agentId, leaseId, sessionId: "otlp", provider: "otlp", count: rows.length }, "the OTLP request",
      () => (rows.length > 0 ? recordOtlpRows({ workspace, agentId, leaseId, claimKind, rows, receiver }) : null));
    return protobuf ? answerProtobuf(res, 200, Buffer.alloc(0)) : answer(res, 200, {});
  } catch (error) {
    if (error instanceof HookControlError && error.statusCode === 429) {
      res.setHeader("retry-after", "60");
      return refuse(429, "This agent sent more telemetry than AMC records in a minute; nothing of this request was recorded. The exporter may retry later.");
    }
    if (error instanceof HookControlError) return refuse(503, error.message);
    process.stderr.write("[amc] OTLP receiver failed to record an observation.\n");
    return refuse(503, "AMC could not record this OTLP request; the exporter may retry.");
  }
}
