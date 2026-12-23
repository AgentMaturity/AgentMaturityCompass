import { auditors, controlPaths, operators, owners, readers, type Control } from "./controlOpenapi.js";
import { choice, docs, document, id, invalid, maybe, paths, rows, signature } from "./controlSchemas.js";
import { flag, integer, number, object, stringList, text } from "./protectedOpenapi.js";

const auditEventId = text;
const window = { ...text, default: "14d" };
const nodeType = choice("ENTERPRISE", "TEAM", "FUNCTION", "PROCESS", "ECOSYSTEM");
const assignment = { agentId: id, nodeId: id };
const change = object({ ...paths, auditEventId });
const runSummary = object({ orgRunId: text, status: text, goal: text, createdAt: text, roleCount: integer,
  heartbeatCount: integer, blockedGateCount: integer, roles: docs });
const missingNode = { "404": { description: "This node was not found." } };
const node = object({ nodeId: text, nodeType, name: text, parentId: maybe(text), agentIds: stringList, runRefs: stringList,
  diagnosticTimes: object({ earliest: integer, latest: integer }), membershipSha256: text });
const scorecard = object({ enterpriseId: text, enterpriseName: text, computedAt: integer, window: document,
  configTrusted: flag, nodes: rows(node), summary: document });

const organization: Control[] = [
  { method: "GET", path: "/org", access: readers, summary: "Read the organization and its hierarchy",
    data: object({ config: document, signature, tree: rows(object({ nodeId: text, nodeType, name: text, parentId: maybe(text), depth: integer })) }) },
  { method: "GET", path: "/org/roles", access: readers, summary: "List roles for an organization run", data: object({ roles: docs, total: integer }) },
  { method: "GET", path: "/org/runs", access: readers, summary: "Read up to 25 recent organization runs with sensitive details removed",
    data: object({ runs: docs, summaries: rows(runSummary), total: integer }) },
  { method: "POST", path: "/org/runs", access: operators, summary: "Run the selected organization roles", status: 201,
    bodyOptional: true, body: object({ roles: { oneOf: [{ ...text, description: "Comma-separated role IDs" }, stringList] },
      goal: text, orgRunId: text, heartbeatPolicy: object({ intervalMinutes: number, maxStaleMinutes: number, plateauAfterHeartbeats: integer }) }),
    data: object({ artifact: document, artifactPath: text, signaturePath: maybe(text), summary: runSummary, auditEventId }) },
  { method: "GET", path: "/org/runs/{orgRunId}", access: readers, summary: "Read an organization run and summary",
    data: object({ run: document, summary: runSummary }) },
  { method: "POST", path: "/org/nodes", access: owners, summary: "Add an organization node",
    body: object({ id, name: id, type: nodeType, parentId: maybe(text) }, ["id", "name", "type"]), data: change, responses: invalid },
  { method: "POST", path: "/org/assign", access: owners, summary: "Assign an agent to a node with a positive weight",
    body: object({ ...assignment, weight: { ...number, exclusiveMinimum: 0, default: 1 } }, ["agentId", "nodeId"]), data: change, responses: invalid },
  { method: "POST", path: "/org/unassign", access: owners, summary: "Remove an agent from a node",
    body: object(assignment, ["agentId", "nodeId"]), data: change, responses: invalid },
  { method: "GET", path: "/org/nodes/{nodeId}", access: readers, summary: "Read a node and its measured results",
    query: { window }, data: object({ node, orgNode: maybe(document) }), responses: missingNode },
  { method: "GET", path: "/org/nodes/{nodeId}/scorecard", access: readers, summary: "Read a scorecard or compare two nodes",
    query: { window, compareTo: text }, data: { oneOf: [object({ node, scorecard }, ["node", "scorecard"]),
      object({ node, comparison: object({ nodeA: node, nodeB: node, deltas: document }) }, ["node", "comparison"])] }, responses: missingNode },
  { method: "GET", path: "/org/scorecards/latest", access: readers, summary: "Read the latest stored organization scorecard",
    query: { empty: { const: "ok" } }, data: { anyOf: [scorecard, object({ empty: { const: true }, code: { const: "NO_SCORECARD" } })] },
    responses: { "404": { description: "Compute a scorecard first, or use empty=ok for an empty result." } } },
  { method: "POST", path: "/org/scorecards/recompute", access: operators, summary: "Compute and sign the organization scorecard",
    body: object({ window }), bodyOptional: true, data: object({ scorecard, latestPath: text, latestSigPath: text, historyPath: text,
      historySigPath: text, auditEventId }) },
  { method: "POST", path: "/org/commitments/generate", access: operators, summary: "Generate a learning, ownership or commitment plan",
    body: object({ nodeId: id, kind: { ...choice("learn", "own", "commit"), default: "commit" },
      days: { ...integer, enum: [14, 30, 90], default: 30 } }, ["nodeId"]), responses: invalid,
    data: object({ commitId: text, outPath: text, sigPath: text, markdown: text, auditEventId }) },
  { method: "GET", path: "/org/commitments/{nodeId}/{commitId}", access: readers, summary: "Read a saved commitment",
    data: object({ nodeId: text, commitId: text, content: text }),
    responses: { ...invalid, "404": { description: "This commitment was not found." } } }
];

const publication = { auditEventId, secondaryWarnings: docs };
function planOperations(base: string, subject: string): Control[] {
  const root = base + "/transform/";
  return [
    { method: "GET", path: root + "latest", access: readers, summary: "Read the latest improvement plan for " + subject,
      data: object({ plan: maybe(document), compact: maybe(document), signature }) },
    { method: "POST", path: root + "plan", access: operators, summary: "Preview or save an improvement plan for " + subject,
      bodyOptional: true, body: object({ to: { ...choice("targets", "excellence", "custom"), default: "targets" },
        window, preview: { ...flag, default: false }, targetOverride: { type: "object", additionalProperties: number } }),
      data: object({ plan: document, written: maybe(document), markdown: text, ...publication }) },
    { method: "POST", path: root + "track", access: operators, summary: "Measure progress against the plan for " + subject,
      bodyOptional: true, body: object({ window: text }),
      data: object({ before: document, after: document, changed: flag, written: document, snapshot: document,
        missingEvidence: stringList, ...publication }),
      responses: { "409": { description: "The saved plan does not pass its signature check, or it was made for another agent or team. Nothing was changed." } } },
    { method: "POST", path: root + "attest", access: auditors, summary: "Record a statement about an improvement task for " + subject,
      body: object({ taskId: id, statement: id, files: stringList, evidenceLinks: stringList }, ["taskId", "statement"]),
      data: object({ attestation: document, ...paths, ...publication }), responses: invalid }
  ];
}

export function orgControlOperations() {
  return { ...controlPaths("Organization", organization), ...controlPaths("Improvement plans", [
    { method: "GET", path: "/transform/map", access: readers, summary: "Read the improvement map", data: object({ map: document, signature }) },
    { method: "POST", path: "/transform/map/apply", access: owners, summary: "Apply the improvement map",
      body: object({ map: document }, ["map"]), data: object({ map: document, ...paths, ...publication }), responses: invalid },
    ...planOperations("/agents/{agentId}", "an agent"), ...planOperations("/org/nodes/{nodeId}", "a node")
  ]) };
}
