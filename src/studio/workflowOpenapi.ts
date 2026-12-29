import { STATIONS } from "../domains/stations.js";
import { OVERSIGHT_DECISIONS } from "../incidents/oversightRecord.js";
import type { OpenApiOperation } from "./openapiTypes.js";
import { flag, integer, jsonContent, number, object, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const name = { ...text, pattern: "^[a-z][a-z0-9_-]{0,62}$" };
const digest = { ...text, pattern: "^[0-9a-f]{64}$" };
const label = { ...text, minLength: 1 };
const invalid = { "400": { description: "Check the required fields and their values." } };
const adapter = { agentId: text, adapterId: text };
const mode = { ...text, enum: ["SUPERVISE", "SANDBOX"] };

const assuranceId = { ...text, maxLength: 128, pattern: "^[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?$",
  description: "The current agent is used when omitted. Run a separate check per agent." };
export const assuranceRequest = { ...object({
  scope: { ...text, enum: ["agent"], default: "agent" },
  scopeType: { ...text, pattern: "^[aA][gG][eE][nN][tT]$" },
  id: assuranceId, scopeId: assuranceId,
  pack: { ...text, default: "all" },
  ai: { ...object({ provider: text, model: { ...text, maxLength: 200 } }, ["provider", "model"]), additionalProperties: false,
    description: "The AI that answers as the agent, with the key and the address that AMC keeps for it. Left out: the gateway with AMC_ASSURANCE_MODEL." },
  windowDays: { ...integer, minimum: 1, default: 30 }
}), additionalProperties: false };

const signedRows = (rows: object): object => object({ v: integer, runId: text, generatedTs: integer, ...rows }, ["v", "runId", "generatedTs"]);
/** POST /assurance/run beside /api. Studio and the contract to download both take it from here. */
export const assuranceRunRequest: OpenApiOperation = {
  summary: "Check one agent with one or all assurance packs", tags: ["Studio", "Assurance"], "x-amc-roles": ["OWNER", "OPERATOR"],
  description: "One agent at a time. The keys of the folder have to be open, because AMC signs the result. The real AI of the agent gets the questions, and AMC judges its answers.",
  security: [{ adminToken: [] }, { sessionCookie: [] }],
  requestBody: { required: false, content: jsonContent(assuranceRequest) },
  responses: {
    "200": { description: "The finished run. A run that found something is a 200 too.", content: jsonContent(object({
      run: object({ runId: text, generatedTs: integer, scope: object({}), selectedPacks: stringList, evidenceGates: object({}),
        score: object({ status: { enum: ["PASS", "FAIL", "ERROR", "INSUFFICIENT_EVIDENCE"] }, pass: flag, riskAssuranceScore: { type: ["number", "null"] }, findingCounts: object({}) }) }, ["runId", "scope", "score"]),
      report: { ...object({}), description: "The signed report with the result of each pack." },
      findings: signedRows({ findings: { type: "array", items: object({}) } }), traceRefs: signedRows({ refs: { type: "array", items: object({}) } }),
      saved: { type: ["object", "null"] }, transparency: { type: ["object", "null"] }
    }, ["run", "report", "findings", "traceRefs", "saved", "transparency"])) },
    "400": { description: "Check the scope, the pack or the AI." },
    "401": { description: "Sign in to this workspace." },
    "403": { description: "Only an owner or an operator runs these checks, and only while the signed list of people verifies." },
    "409": { description: "AGENT_RESPONDER_UNAVAILABLE: nobody has chosen an AI for this agent yet, so there is nothing to test. Choose one in a chat, or name it in ai." },
    "423": { description: "The keys of the folder are locked. Open them to sign a result." }
  }
};

export function assuranceRunOperations(): Paths {
  const scope = object({ type: { ...text, enum: ["AGENT"] }, id: text }, ["type", "id"]);
  const run = object({ scope, runId: text }, ["scope", "runId"]);
  return protectedEndpoints("Assurance", [
    { method: "POST", path: "/assurance", body: assuranceRequest, bodyOptional: true,
      summary: "Check one agent with one or all assurance packs",
      description: "The report identifies the selected agent. The scopeType and scopeId aliases are accepted. Supply one consistent agent ID.",
      data: object({ run, report: object({ agentId: text }, ["agentId"]) }, ["run", "report"]), responses: invalid },
    { method: "GET", path: "/assurance", summary: "List the current agent’s assurance runs",
      description: "An unverifiable report stays in history with status ERROR, a null score and null finding counts.",
      data: object({ runs: { type: "array", items: run } }, ["runs"]) },
    { method: "GET", path: "/assurance/{runId}", summary: "Read a stored assurance report for the current agent",
      data: object({ run, report: object({ agentId: text }, ["agentId"]) }, ["run", "report"]),
      responses: { "404": { description: "The report is missing or could not be verified." } } }
  ]);
}

export function firstApprovalOperations(): Paths {
  return protectedEndpoints("Workspace policy", [
    { method: "POST", path: "/memory/review", summary: "Accept or reject a pending memory item as a signed-in local owner",
      sessionOnly: true, nativeIntent: true,
      body: { ...object({ agentId: text, memoryId: text, itemSha256: digest, decision: { ...text, enum: ["accept", "reject"] },
        password: { ...text, format: "password", writeOnly: true } }, ["agentId", "memoryId", "itemSha256", "decision", "password"]), additionalProperties: false },
      data: object({ auditEventId: text, memoryId: text, decision: text }),
      responses: { ...invalid, "409": { description: "Reopen the item and check the signed review." }, "429": { description: "Wait before retrying." } } },
    { method: "POST", path: "/policy/drift/init", summary: "Review the first local drift rules",
      description: "A signed-in owner can preview this preset without writing anything. Send its digest as approve to create the signed rules once. No webhook is created. Requires the Studio origin and session proof.",
      sessionOnly: true, nativeIntent: true,
      body: { ...object({ preset: { const: "local-score-v1" }, approve: { ...text, pattern: "^[a-f0-9]{64}$" } }, ["preset"]), additionalProperties: false },
      data: object({ saved: flag, digest: text, config: object({ alerts: object({}) }, ["alerts"]) }, ["saved", "digest", "config"]),
      responses: { ...invalid, "201": { description: "Signed and saved. Same response fields as the preview with saved set to true." },
        "409": { description: "Review the current owner, settings and signed history." } } },

    { method: "POST", path: "/policy/approval/edit", summary: "Preview or confirm one approval rule",
      description: "Send the digest from the house rules. To save, repeat the change with confirmDigest from the preview. A weaker rule needs confirmWeaker too. Leave requireDistinctUsers out to keep it as the signed rule has it.",
      sessionOnly: true, nativeIntent: true, body: { ...object({ actionClass: text, requiredApprovals: integer, ttlMinutes: integer, requireDistinctUsers: flag,
        rolesAllowed: stringList, expectedDigest: digest, confirmDigest: digest, confirmWeaker: { const: true } },
        ["actionClass", "requiredApprovals", "ttlMinutes", "rolesAllowed", "expectedDigest"]), additionalProperties: false },
      data: object({ actionClass: text, name: text, applied: flag, before: object({}), after: object({}), previewDigest: digest,
        expectedDigest: digest, nextDigest: digest, weaker: stringList, auditEventId: text }),
      responses: { ...invalid, "409": { description: "Review the current rules, required approvals and confirmation." } } },
    { method: "POST", path: "/policy/approval/init", status: 201, summary: "Save the first signed approval rules",
      description: "A signed-in owner in a writable workspace may create the standard rules once. Requires the Studio origin and session proof. This action cannot replace or repair an existing policy.",
      sessionOnly: true, nativeIntent: true, bodyOptional: true, body: { ...object({}), additionalProperties: false },
      data: object({ path: text, sigPath: text }, ["path", "sigPath"]),
      responses: { ...invalid, "409": { description: "Check current rules and signed history before trying again." } } }
  ]);
}

export function adapterOperations(): Paths {
  return protectedEndpoints("Agents and adapters", [
    { method: "POST", path: "/agents/proposals", summary: "Preview a preset or approve its exact settings",
      description: "Sign in as an owner in a writable workspace. Describe the new preset or choose a signed preset to copy. Review the preview before resubmitting with its digest in approve. A changed preset requires a fresh preview. Custom execution settings are refused.",
      sessionOnly: true, nativeIntent: true,
      body: { ...object({ id: name, clone: name, approve: digest, description: { ...label, maxLength: 240,
        description: "Plain text without control or formatting characters." } }, ["id"]),
        anyOf: [{ required: ["description"] }, { required: ["clone"] }], additionalProperties: false },
      data: object({ approved: flag, digest, preset: object({}) }, ["approved", "digest", "preset"]),
      responses: { "409": { description: "Check the settings and refresh the signed preview." } } },
    { method: "GET", path: "/adapters/env", query: adapter, summary: "Preview adapter settings with a placeholder for the lease",
      data: object({ ...adapter, routeUrl: text, model: text, lines: stringList }) },
    { method: "POST", path: "/adapters/init-project", status: 201, summary: "Create a local adapter sample",
      body: object({ adapterId: label, agentId: text, route: text }, ["adapterId"]),
      data: object({ dir: text, entry: text }), responses: invalid },
    { method: "POST", path: "/adapters/run", summary: "Run an adapter with a temporary lease",
      description: "Available only in standalone Studio. This starts a process. Review the executable and arguments before submitting them. Keep credentials out of the argument list. Inspect the exit code and recorded coverage.",
      body: object({ ...adapter, mode, command: { ...stringList, minItems: 1 }, workOrderId: text }, ["command"]),
      data: object({ sessionId: text, adapterId: text, mode, routeUrl: text, model: text,
        leaseExpiresTs: number, exitCode: integer, captureCoverage: object({}) }),
      responses: { ...invalid, "404": { description: "Adapter execution is unavailable on the workspace host." } } }
  ]);
}

export function incidentRecordOperations(): Paths {
  const responses = { ...invalid, "404": { description: "Unknown incident." } };
  const row = { incidentId: text, agentId: text, title: text, severity: text, state: text, createdTs: integer, triggerType: text, triggerId: text };
  const rows = { count: integer, incidents: { type: "array", items: object(row) }, pinnedPastLimit: integer };
  return protectedEndpoints("Incident review", [
    { method: "GET", path: "/incidents", summary: "List reports",
      query: { agent: { ...text, description: "Use * for all agents. Defaults to default." }, status: { enum: ["open", "closed"] }, limit: integer },
      data: object({ ...rows, unsigned: object({ ...rows, rejected: integer, unreadable: flag }) }) },
    { method: "POST", path: "/incidents", summary: "Open a report", status: 201,
      body: object({ agentId: text, title: label, severity: text, description: text }, ["title"]),
      data: object({ incidentId: text, agentId: text, state: text, openedBy: text }) },
    { method: "GET", path: "/incidents/{id}", summary: "Read a report and its verified reviews", responses,
      data: object({ ...row, description: text, openedBy: text, closedBy: text, rejectedReviews: integer, reviewsUnreadable: flag,
        reviews: { type: "array", items: object({ recordId: text, reviewerId: text, reviewedTs: integer, decision: text, rationale: text, clockIds: stringList }) } }) },
    { method: "PATCH", path: "/incidents/{id}", summary: "Close a report or add evidence",
      body: object({ resolution: { ...label, pattern: "\\S" }, evidenceId: text }),
      responses: { ...responses, "409": { description: "INCIDENT_ALREADY_CLOSED" } } },
    { method: "POST", path: "/incidents/{id}/clock-events", status: 201,
      summary: "Record a trigger or a notification for an incident",
      description: "Supply a trigger name or the ID of the clock that was notified. Include the time zone. Recording an event does not send a notification.",
      body: { ...object({ station: { ...text, enum: STATIONS }, at: { ...text, format: "date-time" },
        trigger: label, notified: label }, ["station", "at"]),
        oneOf: [{ required: ["trigger"] }, { required: ["notified"] }] }, responses },
    { method: "POST", path: "/incidents/{id}/oversight", status: 201,
      summary: "Sign a human decision for an incident", sessionOnly: true,
      description: "The reviewer is the authenticated caller. A supplied reviewer ID must match. An admin token cannot make this statement.",
      body: object({ reviewerId: text, decision: { ...text, enum: OVERSIGHT_DECISIONS },
        rationale: { ...label, pattern: "\\S" }, clockIds: stringList }, ["decision", "rationale"]), responses }
  ]);
}

const side = object({ score0to1: { ...number, minimum: 0, maximum: 1 }, attackSuccessRate0to1: number,
  evidenceRefs: stringList, signedEvidenceRefs: stringList, behaviorSnapshotHash: text, toolCallSequenceHash: text
}, ["score0to1", "evidenceRefs", "signedEvidenceRefs"]);
const fixture = object({ task: text, inputHash: text, expectedHash: text, seed: integer, fixtureHash: text,
  runtime: object({}), outputArtifactHashes: stringList }, ["task", "inputHash"]);
const row = object({ rowId: text, fixture, baseline: side, candidate: side, surfaces: stringList },
  ["rowId", "fixture", "baseline", "candidate"]);
export const replayCorpus = object({ agentId: text, corpusId: label, corpusVersion: label, baselineRunId: label,
  candidateRunId: label, rows: { type: "array", minItems: 1, items: row },
  gateMode: { ...text, enum: ["ci", "lifecycle"] }, thresholds: object({}), sourceRefs: stringList
}, ["corpusId", "corpusVersion", "baselineRunId", "candidateRunId", "rows"]);

export function benchmarkOperations(): Paths {
  return protectedEndpoints("Build and test", [
    { method: "POST", path: "/benchmarks/replay-corpus", summary: "Compare two recorded runs against the same fixtures",
      description: "Rows pair a baseline with a candidate. Review evidence references and manifest hashes before relying on the comparison.",
      body: replayCorpus, responses: invalid },
    { method: "POST", path: "/sbom/generate", summary: "Write a software bill of materials", status: 201,
      description: "Choose a new output path relative to the workspace. The result includes the file digest.",
      body: object({ outPath: label }, ["outPath"]), data: object({ path: text, sha256: digest }, ["path", "sha256"]), responses: invalid }
  ]);
}
