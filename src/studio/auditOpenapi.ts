import { auditors, controlPaths, operators, owners, readers, type Control } from "./controlOpenapi.js";
import { flag, integer, jsonContent, object, stringList, text } from "./protectedOpenapi.js";
import { exportFilename } from "../audit/evidenceRequestSchema.js";
import { safeIdSchema } from "../utils/pathSafety.js";

const strict = (props: Record<string, object>, required: string[] = []) =>
  ({ ...object(props, required), additionalProperties: false });
const id = { ...text, pattern: safeIdSchema.toJSONSchema().pattern };
const digest = { ...text, pattern: "^[0-9a-fA-F]{64}$" };
const output = { ...text, pattern: exportFilename.toJSONSchema().pattern,
  description: "Omit to choose a new file inside this scope's export folder. Existing files are never replaced by Studio." };
const scope = { scopeType: { ...text, enum: ["WORKSPACE", "AGENT", "NODE"] }, scopeId: id };
const scoped = (fields = {}) => ({
  ...strict({ ...scope, ...fields }),
  if: { required: ["scopeType"], properties: { scopeType: { enum: ["AGENT", "NODE"] } } },
  then: { required: ["scopeId"], properties: { scopeId: { not: { const: "workspace" } } } },
  else: { properties: { scopeId: { const: "workspace" } } },
  allOf: [{ if: { required: ["scopeType"], properties: { scopeType: { const: "AGENT" } } },
    then: { properties: { scopeId: { pattern: "^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$" } } } }]
});
const items = { type: "array", minItems: 1, maxItems: 40, uniqueItems: true, items: { oneOf: [
  strict({ kind: { const: "CONTROL" }, controlId: id }, ["kind", "controlId"]),
  strict({ kind: { const: "PROOF" }, id: { ...text, pattern: "^inc_[a-f0-9]{16}$" } }, ["kind", "id"]),
  strict({ kind: { const: "ARTIFACT_HASH" }, id: { ...text, pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$" },
    sha256: digest }, ["kind", "id", "sha256"]),
  { ...text, pattern: "^(?:(?:control|CONTROL):[A-Za-z0-9][A-Za-z0-9._-]{0,127}|(?:proof|PROOF):inc_[a-f0-9]{16}|(?:artifact|ARTIFACT|artifact_hash|ARTIFACT_HASH):[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}@[0-9a-fA-F]{64})$" }
] } };
const signature = object({ valid: flag, signatureExists: flag, path: text, sigPath: text, reason: { type: ["string", "null"] } });
const saved = object({ path: text, sigPath: text, transparencyHash: digest });
const request = object({ requestId: id, createdTs: integer, scope: object({ type: scope.scopeType, id }),
  requestedItems: items, requesterUserIdHash: { type: ["string", "null"] }, controlMapSha256: digest,
  status: { ...text, enum: ["OPEN", "APPROVED", "REJECTED", "FULFILLED", "HELD"] },
  review: object({ state: { ...text, enum: ["NEEDS_OWNER", "PENDING", "READY", "CLOSED", "HELD"] },
    canReview: flag, approvalUsed: flag, received: integer, required: integer, requestSha256: digest, approvalDigestSha256: digest }) });
const checkCode = { ...text, pattern: "^AMC2-(?:[A-Z2-7]{4}-){12}[A-Z2-7]{3}[AQ]$" };
const reader = strict({ kind: { enum: ["board", "auditor", "authority"] },
  name: { ...text, minLength: 1, maxLength: 80 } }, ["kind", "name"]);
const omit = { type: "array", uniqueItems: true, maxItems: 6,
  items: { enum: ["agent", "job", "rules", "decisions", "tests", "actions"] } };
const period = { ...integer, minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const previewInput = { ...scoped({ reader, omit, externalShare: flag, fromTs: period, throughTs: period }),
  required: ["scopeType", "scopeId", "reader", "omit", "externalShare"],
  anyOf: [{ required: ["fromTs", "throughTs"] }, { not: { anyOf: [{ required: ["fromTs"] }, { required: ["throughTs"] }] } }] };
const reviewId = { ...text, pattern: "^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$" };
const confirmation = { reviewId, digest: { ...text, pattern: "^[a-f0-9]{64}$" }, externalShare: flag };
const csrf = [{ name: "x-amc-native-csrf", in: "header", required: true, schema: text }];
const member = { path: text, bytes: integer, sha256: digest };
const caseFile = object({ v: { const: 1 }, reader, fromTs: period, throughTs: period, preparedBy: object({ id, name: text }),
  example: { const: true }, papers: { type: "array", items: object({ ...member, kind: text }) },
  members: { type: "array", items: object(member) } });
const binder = object({ caseFile, terminal: text, v: { ...integer, enum: [1, 2] }, binderId: text, generatedTs: integer, scope: object({ type: text, idHash: text }),
  disclosure: object({ requestId: id, proofIds: stringList, controlIds: stringList }), sections: { type: "object" } });
const preview = object({ ...confirmation, binder, outFile: text, expiresTs: integer, requestDigestSha256: digest,
  papers: { type: "array", items: object({ kind: text, state: text, rows: { type: "array", items: { type: "object" } } }) },
  files: { type: "array", items: object({ ...member, contentBase64: text }) } });
const result = object({ binder, outFile: text, sha256: digest, checkCode });
const state = object({ enabled: flag });
const run = object({ binder, cache: saved, scheduler: state, transparencyHash: digest });
const verification = object({ ok: flag, ownKey: flag, keyNotice: text, code: text, parts: stringList, types: stringList, error: text, binder, report: object({ integrity: object({ status: text }), issuerAdmission: object({ status: text }) }) });
const validity = { "400": { description: "Check the selected scope, file and fields." },
  "409": { description: "The request, selected evidence, signed definitions or approval changed or are unavailable." } };

const policy: Control[] = [
  { method: "GET", path: "/audit/policy", access: readers, summary: "Read audit policy and its signature check",
    data: object({ policy: { type: "object" }, signature }) },
  { method: "POST", path: "/audit/policy/apply", access: owners, summary: "Sign and apply an audit policy",
    body: object({ policy: { type: "object" } }, ["policy"]), data: saved },
  { method: "GET", path: "/audit/map/active", access: readers, summary: "Read the active control map and its digest",
    data: object({ map: { type: "object" }, mapSha256: digest, signatures: object({ active: signature, builtin: signature }) }) },
  { method: "POST", path: "/audit/map/apply", access: owners, summary: "Sign and apply a control map",
    description: "Requests for controls pinned to a different digest need new review.",
    body: object({ map: { type: "object" } }, ["map"]), data: saved },
  { method: "GET", path: "/audit/map/verify", access: readers, summary: "Verify both control maps", data: object({ builtin: signature, active: signature }) }
];

const reports: Control[] = [
  { method: "POST", path: "/audit/binder/create", access: operators, summary: "Refresh the full signed working copy",
    body: scoped(), bodyOptional: true, data: run, responses: validity },
  { method: "POST", path: "/audit/binder/preview", access: owners, sessionOnly: true, headers: csrf,
    summary: "Read the papers and every public file before sealing",
    description: "Sign in directly on this computer. Supply both inclusive UTC millisecond bounds or neither. Confirm within 15 minutes.",
    body: previewInput, data: preview, responses: { ...validity, "404": { description: "Unknown agent or group." },
      "423": { description: "Unlock the vault." } } },
  { method: "GET", path: "/audit/binder/reviews/{approvalRequestId}", access: ["APPROVER", "AUDITOR", "OWNER"], sessionOnly: true,
    summary: "Read an exact draft as an eligible independent reviewer", data: preview, responses: validity },
  { method: "GET", path: "/audit/binders/{binderId}/file", access: auditors, sessionOnly: true,
    summary: "Save one complete case file", description: "Only a direct local owner may save without two approvals for these bytes. No query or range.",
    download: { "application/gzip": { schema: { type: "string", format: "binary" } } },
    responses: { ...validity, "403": { description: "Sign in or obtain approval for this file (SHARE_REQUIRED)." },
      "404": { description: "No readable file." }, "409": { description: "More than one file has this ID." } } },
  { method: "POST", path: "/audit/binder/export", access: owners, sessionOnly: true, headers: csrf, summary: "Save a full report or open or complete its sharing approval",
    description: "Sign in directly on this computer. Return the review ID, digest and sharing choice unchanged. Older exports lack download approval. External sharing requires a named owner session to request and save the report. With externalShare true, keep the approval ID and submit it alone after two other reviewers including an owner approve.",
    bodyOptional: true, body: { oneOf: [scoped({ outFile: output, externalShare: flag }),
      strict(confirmation, Object.keys(confirmation)), strict({ approvalRequestId: id }, ["approvalRequestId"])] }, data: result,
    responses: { ...validity, "202": { description: "External sharing awaits approval.",
      content: jsonContent(object({ requestId: id, approvalRequestId: id, intentId: text })) } } },
  { method: "GET", path: "/audit/binders", access: readers, summary: "List saved files and the verified working copy",
    description: "A held copy has no visible results. Verify a saved file before relying on its contents.",
    data: object({ unreadable: { type: "array", items: object({ ...scope, file: text }) },
      exports: { type: "array", items: object({ ...scope, file: text, binderId: text, generatedTs: integer, sha256: digest, checkCode }) },
      cache: object({ status: { ...text, enum: ["VERIFIED", "HELD", "MISSING"] }, workspace: { anyOf: [binder, { type: "null" }] } }) }) },
  { method: "GET", path: "/audit/binders/{binderId}/verify", access: readers, summary: "Check file integrity and whether the server trusts the signer",
    query: { file: { ...text, description: "Optional file inside the export directory. When provided, it overrides lookup by ID." } },
    data: verification, responses: { "400": validity["400"], "404": { description: "No matching export." },
      "422": { description: "Verification did not pass. Inspect integrity and issuer admission separately.", content: jsonContent(verification) } } }
];

const requests: Control[] = [
  { method: "POST", path: "/audit/requests/create", access: ["AUDITOR"], sessionOnly: true, status: 201,
    summary: "Ask for one to forty distinct checks, event proofs or recorded file hashes",
    description: "Use exactly one item list. Pin the signed control map digest shown to the requester. Only workspace and matching agent events can support proof or file selections.",
    body: { ...scoped({ expectedMapSha256: digest, requestedItems: items, items }),
      oneOf: [{ required: ["requestedItems"] }, { required: ["items"] }] },
    data: object({ request, path: text, sigPath: text }), responses: validity },
  { method: "GET", path: "/audit/requests", access: ["OWNER", "OPERATOR", "AUDITOR"], summary: "Read signed requests and review progress",
    description: "A damaged request is listed by file ID with HELD status. Its contents are withheld.",
    data: object({ requests: { type: "array", items: request } }) },
  { method: "POST", path: "/audit/requests/{requestId}/approve", access: owners, sessionOnly: true,
    summary: "Start the approval and record the independent owner's decision",
    description: "Use the hash of the request you reviewed. Repeating the call returns the existing flow. A second eligible reviewer uses the approval decision endpoint.",
    body: strict({ expectedEvidenceDigestSha256: digest, agentId: id, reason: { ...text, minLength: 1, maxLength: 4096 } }),
    bodyOptional: true, data: object({ approvalRequestId: id, intentId: text, created: flag }), responses: validity },
  { method: "POST", path: "/audit/requests/{requestId}/reject", access: owners, summary: "Close a request without exporting results",
    data: request, responses: validity },
  { method: "POST", path: "/audit/requests/{requestId}/fulfill", access: operators, summary: "Save only approved evidence to a new version 2 file",
    description: "The current approval must cover the exact items. A missing or ambiguous selection stops the export.",
    bodyOptional: true, body: strict({ outFile: output }), data: object({ request, approvalRequestId: id, export: result, consumption: { type: "object" } }),
    responses: validity }
];

export function auditOperations() {
  const entries: Control[] = [
    ...policy, ...reports, ...requests,
    { method: "GET", path: "/audit/scheduler/status", access: ["OWNER", "OPERATOR", "AUDITOR", "VIEWER"],
      summary: "Read scheduled report settings", data: object({ state }) },
    { method: "POST", path: "/audit/scheduler/run-now", access: operators, summary: "Collect the latest audit results",
      body: scoped(), bodyOptional: true, data: run, responses: validity },
    ...["enable", "disable"].map((action): Control => ({ method: "POST", path: "/audit/scheduler/" + action, access: operators,
      summary: action === "enable" ? "Enable scheduled audit reports" : "Pause scheduled audit reports",
      data: object({ state, path: text, sigPath: text }) }))
  ];
  return controlPaths("Audit and evidence requests", entries.map(entry => ({ ...entry,
    responses: { ...entry.responses, "503": { description: "Workspace evidence checks are unavailable." } }
  })));
}
