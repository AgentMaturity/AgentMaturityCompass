import { sourceSessionPolicy } from "../watch/traceSessionLink.js";
import { traceErrorCategories, traceErrorPolicy } from "../watch/traceErrorCategory.js";
import { decisionReadComponents, decisionReadEndpoints } from "./decisionReadOpenapi.js";
import { retrievalRankPolicy, structuredRetrievalRankPolicy } from "../watch/retrievalRanks.js";
import type { OpenApiOperation } from "./openapiTypes.js";

const string = { type: "string", minLength: 1 };
const project = { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,62}$" };
const digest = { type: "string", pattern: "^[a-f0-9]{64}$" };
const traceId = { type: "string", pattern: "^(?!0{32}$)[a-f0-9]{32}$" };
const spanId = { type: "string", pattern: "^(?!0{16}$)[a-f0-9]{16}$" };
const integer = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const cursor = { type: "string", maxLength: 8192 };
const kind = {
  type: "string",
  enum: [
    "LLM",
    "CHAIN",
    "TOOL",
    "RETRIEVER",
    "RERANKER",
    "EMBEDDING",
    "AGENT",
    "GUARDRAIL",
    "EVALUATOR",
    "PROMPT",
    "DECISION",
    "UNKNOWN",
  ],
};
const status = { type: "string", enum: ["ok", "error", "unset"] };
const nullable = (schema: { type: string }) => ({ ...schema, type: [schema.type, "null"] });
const ref = (name: string) => ({ $ref: "#/components/schemas/ProjectTrace" + name });
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  required: Object.keys(properties),
  additionalProperties: false,
  properties,
});
const json = (description: string, schema: Record<string, unknown>) => ({
  description,
  content: { "application/json": { schema } },
});
const error = (description: string) => json(description, ref("Error"));
const session = [{ sessionCookie: [] }];
const scope =
  "Require a tracked local human workspace OWNER, or a VIEWER, AUDITOR or OPERATOR with a current signed grant for this exact project and agent. A host reader needs a current workspace membership, its matching live host and workspace sessions and a separate expiring host identity grant for the exact scope. Access is rechecked before returning data.";
export { scope as projectTraceReadScope };
const grantScope = {
  subjectUserId: { ...string, maxLength: 255 },
  projectId: project,
  agentId: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,255}$" },
};

export function projectTraceSchemas(): Record<string, Record<string, unknown>> {
  const span = {
    schema: { type: "string", const: "amc.trace-projection/v1" },
    workspaceId: string,
    projectId: project,
    agentId: string,
    leaseId: string,
    policySha256: digest,
    traceId,
    spanId,
    parentSpanId: nullable(spanId),
    kind,
    status,
    transportKind: {
      type: ["string", "null"],
      enum: ["unspecified", "internal", "server", "client", "producer", "consumer", null],
    },
    inputTokens: nullable(integer),
    outputTokens: nullable(integer),
    reportedTotalTokens: nullable(integer),
    observedMs: nullable(integer),
    endMs: nullable(integer),
    trafficClass: { type: "string", enum: ["synthetic_example", "unclassified"] },
    eventId: string,
    eventHash: digest,
    payloadSha256: digest,
    sessionId: string,
    receivedMs: integer,
    trustTier: { type: "string", const: "SELF_REPORTED" },
  };
  const spanObject = (required: Record<string, unknown>) => ({
    ...object(required),
    properties: {
      ...required,
      sourceSession: object({ digest, policySha256: { type: "string", const: sourceSessionPolicy } }),
      errorCause: object({category:{type:"string", enum:traceErrorCategories}, policySha256:{type:"string", const:traceErrorPolicy}}),
      retrieval: object({
        policySha256: {type: "string", enum: [retrievalRankPolicy, structuredRetrievalRankPolicy]},
        truncated: {type: "boolean"},
        documents: {type: "array", maxItems: 32, items: object({
          rank: {type: "integer", minimum: 1, maximum: 1000000}, score: nullable({type: "number"}),
        })},
      }),
    },
  });
  const citation = object({ projectId: project, agentId: string, leaseId: string, eventId: string, eventHash: digest, traceId, spanId });
  const citations = { type: "array", maxItems: 5, items: citation };
  const finding = { oneOf: [
    object({ kind, errorObservations: integer, citations }),
    object({ kind, count: integer, state: { type: "string", enum: ["observed","unresolved","absent_in_window"] }, citations }),
  ] };
  const research = object({
    tool: { type: "string", const: "amc.trace.research/v1" }, workspaceId: string, projectId: project, agentId: string,
    job: { type: "string", enum: ["triage","coverage"] }, disposition: { type: "string", const: "read-only" },
    clock: { type: "string", const: "receipt" }, traffic: { type: "string", enum: ["synthetic_example","unclassified"] },
    fromMs: integer, untilMs: integer, maxReceipts: { ...integer, maximum: 256 }, externalCostUsd: { type: "number", const: 0 },
    examined: integer, state: { type: "string", enum: ["complete","incomplete","budget_exhausted","cancelled"] },
    findings: { type: "array", maxItems: 12, items: finding },
  });
  return {
    ProjectTraceResearch: { ...research, properties: { ...research.properties, unavailable: integer, excluded: integer, retained: integer,
      limit: { type: "string", const: "workspace_chain" } } },
    ProjectTraceMetricDefinition: {
      ...object({
        agentId: string,
        projectId: project,
        schema: { type: "string", const: "amc.project-trace-metric/v1" },
        name: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$" },
        operation: { type: "string", enum: ["count", "error_rate", "mean_duration_ms"] },
        groupBy: { type: "string", enum: ["none", "kind", "status"] },
        traffic: { type: "string", enum: ["synthetic_example", "unclassified", "all"] },
        kind,
        windowMs: { type: "integer", minimum: 1, maximum: 604800000 },
        minimum: { type: "integer", minimum: 1, maximum: 256 },
      }),
      required: ["agentId", "projectId", "schema", "name", "operation", "groupBy", "traffic", "windowMs", "minimum"],
    },
    ProjectTraceMetricCell: object({
      group: string,
      status: { type: "string", enum: ["measured", "empty", "insufficient", "incomplete"] },
      value: nullable({ type: "number" }),
      spanCount: integer,
      measured: integer,
      unknown: integer,
    }),
    ProjectTraceMetricIssue: object({
      fingerprint: digest,
      kind,
      status: { type: "string", const: "error" },
      count: integer,
      traceCount: integer,
      lastReceivedMs: integer,
      examples: { type: "array", maxItems: 5, items: object({ eventId: string, leaseId: string, traceId, spanId }) },
    }),
    ProjectTraceMetricSample: object({
      startMs: integer,
      endMs: integer,
      clock: { type: "string", const: "receipt" },
      definition: ref("MetricDefinition"),
      unit: { type: "string", enum: ["spans", "fraction", "milliseconds"] },
      candidates: { ...integer, maximum: 256 },
      unavailable: integer,
      conflicts: integer,
      excluded: integer,
      overall: ref("MetricCell"),
      groups: { type: "array", items: ref("MetricCell") },
      evidence: {
        type: "array",
        maxItems: 256,
        items: object({ eventId: string, eventHash: digest, payloadSha256: digest }),
      },
      evidenceSha256: digest,
      issues: { type: "array", items: ref("MetricIssue") },
    }),
    ...decisionReadComponents(),
    ProjectTraceSpan: spanObject(span),
    ProjectTraceListItem: spanObject({
      ...span,
      displayParentSpanId: nullable(spanId),
      displayParentEventId: nullable(string),
      parentState: { type: "string", enum: ["root", "present", "unavailable", "ambiguous", "cycle"] },
    }),
    ProjectTracePage: object({
      spans: { type: "array", maxItems: 100, items: ref("ListItem") },
      nextCursor: nullable(cursor),
      previousCursor: nullable(cursor),
    }),
    ProjectTraceGrantChange: {
      oneOf: [
        object({
          ...grantScope,
          action: { type: "string", const: "issue" },
          expiresMs: {
            ...integer,
            minimum: 1,
            description: "UTC epoch milliseconds, after the request time and at most seven days ahead.",
          },
        }),
        object({ ...grantScope, action: { type: "string", const: "revoke" } }),
      ],
    },
    ProjectTraceGrantResult: object({
      action: { type: "string", enum: ["issue", "revoke"] },
      revision: integer,
      changed: { type: "boolean" },
    }),
    ProjectTraceError: object({ error: string }),
  };
}

const parameter = (
  name: string,
  schema: Record<string, unknown>,
  description: string,
  required = false,
  location = "query"
) => ({ name, in: location, required, schema, description });
const scopeParams = [
  parameter("agent", string, "Exact admitted agent ID.", true),
  parameter("project", project, "Exact admitted project ID.", true),
];
const pageParams = [
  ...scopeParams,
  parameter("lease", string, "Restrict the result to this lease."),
  parameter("trace", traceId, "Nonzero lowercase hexadecimal trace ID."),
  parameter("conversation", digest, "Project-scoped digest from a reported conversation. Only explicitly linked spans can match."),
  parameter("kind", kind, "Semantic span kind."),
  parameter("status", status, "Reported execution status."),
  parameter("from", integer, "Inclusive reported start in UTC epoch milliseconds."),
  parameter("until", integer, "Exclusive reported start, greater than from."),
  parameter("limit", { type: "integer", minimum: 1, maximum: 100, default: 25 }, "Maximum returned spans."),
  parameter(
    "cursor",
    cursor,
    "Opaque cursor for the same scope, filters, limit and snapshot. Start a new query after cursor rejection."
  ),
];
function read(name: "spans" | "span" | "export"): OpenApiOperation {
  const detail = name === "span";
  const response = json(
    detail
      ? "Reverified source span and receipt metadata."
      : "A bounded page in ledger arrival order. Absent measurements are null.",
    ref(detail ? "Span" : "Page")
  );
  const headers: Record<string, unknown> = {
    "X-AMC-Workspace-Id": { schema: string },
    "Cache-Control": { schema: { type: "string", const: "private, no-store" } },
  };
  if (name === "export")
    headers["Content-Disposition"] = { schema: { type: "string", const: 'attachment; filename="trace-page.json"' } };
  return {
    summary: {
      spans: "List scoped trace projections",
      span: "Open a verified trace source",
      export: "Download the current trace page",
    }[name],
    description:
      scope +
      " The workspace-wide Studio pilot supports up to 5,000 evidence rows. Unknown and repeated query fields are rejected.",
    tags: ["Studio"],
    security: session,
    parameters: detail
      ? [
          ...scopeParams,
          parameter("lease", string, "Exact source lease.", true),
          parameter("event", string, "Exact evidence event ID.", true),
        ]
      : pageParams,
    responses: {
      "200": { ...response, headers },
      "400": error("Invalid scope, filters, time range or cursor."),
      "403": error("Current tracked human identity, role, origin or exact project grant check failed."),
      ...(detail ? { "404": error("The exact verified source is unavailable in this scope.") } : {}),
      "405": error("Use GET."),
      "503": error("Workspace exceeds 5,000 evidence rows or verified evidence is unavailable."),
    },
  };
}

export const traceFilterSchemas = Object.fromEntries(pageParams.map(({ name, schema }) => [name, schema]));

export function projectTraceEndpoints(): Record<string, Record<string, OpenApiOperation>> {
  const base = "/api/v1/trace-projections/";
  return {
    ...decisionReadEndpoints(),
    [base + "spans"]: { get: read("spans") },
    [base + "span"]: { get: read("span") },
    [base + "export"]: { get: read("export") },
    [base + "research"]: { get: {
      summary: "Run a scoped triage or coverage read", description: scope + " Reads one receipt window of up to seven days. Only one research read can run at once per workspace. Coverage requires expectedKinds.",
      tags: ["Studio"], security: session,
      parameters: [...scopeParams, parameter("job",{type:"string",enum:["triage","coverage"]},"Research operation.",true),
        parameter("from",integer,"Inclusive receipt time in UTC milliseconds.",true),
        parameter("until",integer,"Exclusive receipt time in UTC milliseconds.",true),
        parameter("maxReceipts",{...integer,maximum:256},"Maximum eligible receipts.",true),
        parameter("traffic",{type:"string",enum:["synthetic_example","unclassified"]},"Exact traffic class.",true),
        parameter("expectedKinds",string,"Comma-separated expected semantic kinds for coverage.")],
      responses: { "200": json("Read-only report with bounded evidence citations.",ref("Research")),
        "400":error("Invalid scope or research window."), "403":error("Current identity or grant missing."),
        "405":error("Use GET."), "429":error("Another research read is running."), "503":error("Verified evidence unavailable or workspace pilot bound exceeded.") },
    } },
    [base + "metric"]: {
      get: {
        summary: "Sample a scoped trace metric revision",
        description:
          scope +
          " Uses the receipt-time window [end minus windowMs, end). The workspace pilot supports up to 5,000 evidence rows and the window may include at most 256 candidate receipts. Empty, insufficient and incomplete results have a null value.",
        tags: ["Studio"],
        security: session,
        parameters: [
          ...scopeParams,
          parameter("revision", digest, "Digest of the saved metric revision to sample.", true),
          parameter(
            "end",
            integer,
            "Exclusive UTC epoch millisecond end. Must be at least the configured window duration.",
            true
          ),
        ],
        responses: {
          "200": json("Bounded sample with measurements, unknown counts and source evidence.", ref("MetricSample")),
          "400": error("Invalid scope, metric revision selector or time window."),
          "403": error("Current local human role or exact project grant check failed."),
          "404": error("Metric revision unavailable in this scope."),
          "405": error("Use GET."),
          "503": error("Verified source unavailable or read bound exceeded."),
        },
      },
    },
    [base + "grants"]: {
      post: {
        summary: "Issue or revoke a project trace read grant",
        description:
          "A tracked local human OWNER may change grants in a writable workspace. Issuance requires an active local viewer, auditor or operator and an expiry within seven days. Up to 1,024 live grants are supported. An unchanged grant returns its current revision.",
        tags: ["Studio"],
        security: session,
        parameters: [
          parameter("Origin", string, "Configured same origin that matches Host.", true, "header"),
          parameter(
            "x-amc-native-intent",
            { type: "string", const: "task-workspace-v1" },
            "Explicit workspace mutation intent.",
            true,
            "header"
          ),
          parameter(
            "x-amc-native-csrf",
            digest,
            "Current session proof from /api/v1/native-tasks/options.",
            true,
            "header"
          ),
        ],
        requestBody: {
          required: true,
          description: "Strict JSON object, at most 4,096 bytes. No query parameters.",
          content: { "application/json": { schema: ref("GrantChange") } },
        },
        responses: {
          "200": json(
            "Signed grant journal result. Repeating the same change returns changed=false.",
            ref("GrantResult")
          ),
          "400": error("Invalid grant payload, query, subject, capacity or expiry."),
          "403": error("Current owner, writable workspace or same-origin session proof required."),
          "405": error("Use POST."),
          "413": error("Body exceeds 4,096 bytes."),
          "415": error("Content-Type must be application/json."),
          "503": error("The verified grant journal is unavailable."),
        },
      },
    },
  };
}
