import { flag, integer, jsonContent, number, object, protectedEndpoints, text, type Endpoint, type Paths } from "./protectedOpenapi.js";

const agentId = { ...text, default: "default" };

function evidenceRecords(name: string, plural: string, singular: string, limit = 25): Endpoint[] {
  const path = "/evidence/" + name;
  return [
    { method: "GET", path, summary: "List " + plural, query: { agentId, limit: { ...integer, default: limit } } },
    { method: "GET", path: path + "/{selector}", summary: "Read " + singular,
      query: name === "decisions" ? { agentId } : { agentId, redacted: {
        ...flag, default: false, description: "Request a redacted copy before sharing. Review it for private data." } },
      responses: { "404": { description: "No matching record." } } }
  ];
}

const nullableText = { type: ["string", "null"] };
const marks = { enum: ["made", "said", "seen", "told", "checked"] };
const kinds = { enum: ["chat", "decision", "action", "change", "other"] };
const chain = { anyOf: [{ type: "null" }, object({ checkedAt: integer, ok: { type: ["boolean", "null"] }, records: integer,
  texts: { enum: ["verified", "not-read"] }, end: { enum: ["fits", "newer", "not-checked"] }, why: { enum: ["quick", "no-note", "unread-note", "other-store", "fewer", null], description: "Why the end was not checked." }, newer: { type: ["integer", "null"] }, keyPinned: flag,
  problem: { anyOf: [{ type: "null" }, object({ recordId: nullableText, words: text })] } })] };
const record = object({ id: text, at: integer, type: text, kind: kinds, sentence: text, who: nullableText, agentId: nullableText,
  agentName: nullableText, strength: marks, fingerprint: text, signed: flag, also: { type: "array", items: text }, front: flag, activity: flag,
  subject: { anyOf: [{ type: "null" }, object({ page: text, id: nullableText, agentId: nullableText })] } });
const neighbour = { anyOf: [{ type: "null" }, object({ id: text, at: integer, sentence: text, strength: marks })] };
const recordErrors = { "400": { description: "Invalid record selection." }, "404": { description: "No such record in this workspace." },
  "503": { description: "Another program uses the records, or AMC cannot read them." } };

export function evidenceOperations(): Paths {
  return protectedEndpoints("Evidence", [
    { method: "GET", path: "/evidence/records", summary: "Read the newest records across agents",
      description: "Times are inclusive milliseconds. Total counts stored rows before grouping or filtering. Continue with the same filters while nextCursor is present. A null chain means no check has run. A null chain.ok means that the check came to no result or that a person must look. With chain.texts not-read, AMC did not read all stored texts. Only chain.ok true and chain.end fits mean that no record is missing. chain.newer counts the records after the last one that this computer noted.",
      query: { since: integer, until: integer, agentId: text, kind: { enum: [...kinds.enum, "refused"], description: "refused: steps and requests of agents that did not run, because the rules or a person said no." }, q: { ...text, maxLength: 200 },
        limit: { ...integer, default: 50, minimum: 1, maximum: 200 }, cursor: text },
      data: object({ total: integer, firstAgentRecordAt: { type: ["integer", "null"] }, nextCursor: nullableText,
        searchedTo: { type: ["integer", "null"] }, chain, elsewhere: flag, records: { type: "array", items: record } }),
      responses: { "400": { description: "Invalid search, range, limit or cursor." }, "503": recordErrors["503"] } },
    { method: "GET", path: "/evidence/records/{id}", summary: "Read one record and its neighbours",
      description: "Only owners and auditors may see stored text and metadata. Only owners may see account and sign-in details.",
      data: object({ record, facts: { type: "array", items: object({ name: text, value: text }) }, before: neighbour, after: neighbour,
        stored: object({ id: text, ts: integer, event_type: text, payload_sha256: text, prev_event_hash: text, event_hash: text, writer_sig: text }),
        signed: flag, signingKey: nullableText, text: { enum: ["kept", "removed", "locked", "missing", "changed"] },
        words: text, metadata: { type: "object" } }), responses: recordErrors },
    { method: "GET", path: "/evidence/records/{id}/check", summary: "Check one record and both links",
      description: "This does not check the full history or detect a cut at the end. A missing text check cannot give a positive result.",
      data: object({ checkedAt: integer, ok: flag, keyPinned: flag, seal: { enum: ["fits", "broken", "none"] },
        text: { enum: ["fits", "changed", "not-read"] }, before: { enum: ["fits", "broken", "first"] },
        after: { enum: ["fits", "broken", "last"] } }), responses: recordErrors },
    { method: "POST", path: "/evidence/check", summary: "Check the whole chain of records now",
      description: "It changes no record. A failure goes on the list of problems, as after amc verify. One check of a folder runs at a time, and who asks meanwhile gets the same answer. A large folder can take minutes.",
      data: object({ chain, total: integer }) },
    { method: "GET", path: "/evidence/sessions/{sessionId}/actions", summary: "Read all actions of one chat in order",
      query: { agentId }, data: object({ actions: { type: "array", items: object({ index: integer, tool: text,
        actionClass: nullableText, outcome: text, simulated: flag, askedAt: integer, answeredAt: integer, approvedBy: nullableText, at: integer }) } }),
      responses: { "400": { description: "Invalid selection." }, "404": { description: "No matching chat." },
        "409": { description: "AMC could not check the history." } } },
    ...evidenceRecords("episodes", "agent episodes", "an episode"),
    ...evidenceRecords("decisions", "decision receipts", "a decision receipt"),
    ...evidenceRecords("observability", "observability records", "an observability record"),
    ...evidenceRecords("finding-proofs", "evidence for findings", "one finding’s supporting evidence", 50),
    ...evidenceRecords("lifecycle-receipts", "lifecycle change receipts", "a lifecycle change receipt", 50),
    { method: "POST", path: "/evidence/decisions/observe", summary: "Apply a score run to open decision receipts from other runs",
      description: "Updates every unobserved decision receipt for this agent except those from the supplied run. Review the run and the agent before applying this bulk change.",
      body: object({ agentId, runId: text }, ["runId"]),
      data: object({ runId: text, scannedCount: integer, updatedCount: integer, updatedReceipts: { type: "array", items: {} } },
        ["runId", "scannedCount", "updatedCount", "updatedReceipts"]) },
    { method: "GET", path: "/evidence/sessions", summary: "List agent sessions after checking the workspace history",
      query: { agentId, limit: { ...integer, default: 20 }, cursor: text },
      data: object({ sessions: { type: "array", items: { type: "object" } }, total: integer, nextCursor: nullableText, chain }),
      responses: { "409": { description: "History verification failed. No session is listed." } } },
    { method: "GET", path: "/evidence/sessions/{sessionId}/export", summary: "Download a session for audit",
      description: "The attachment includes signed metadata which may contain private content. Choose JSON for independent verification or HTML to read the record. Review any X-AMC-Workspace-Notice before sharing. Keep a trusted key or digest separately for verification.",
      query: { format: { enum: ["json", "html"], default: "json" } },
      download: { ...jsonContent({ type: "object" }), "text/html": { schema: text } },
      responses: { "400": { description: "Choose json or html." }, "404": { description: "Session unavailable." },
        "409": { description: "The session could not be verified for export." } } }
  ]);
}

const reportReason = { ...text, minLength: 1 };
const reportStatus = { enum: ["confirmed", "rejected"] };
const packId = text;
export function assuranceOperations(): Paths {
  return protectedEndpoints("Assurance", [
    { method: "GET", path: "/assurance/policy", summary: "Read the workspace assurance policy" },
    { method: "GET", path: "/assurance/policy/default", summary: "Read the default assurance policy" },
    { method: "GET", path: "/assurance/policy/verify", summary: "Check the assurance policy signature" },
    { method: "POST", path: "/assurance/policy", summary: "Apply the assurance policy", body: object({ policy: { type: "object" } }, ["policy"]) },
    { method: "POST", path: "/assurance/patch", summary: "Apply a patch kit for an assurance run",
      body: object({ assuranceRunId: text, agentId: text }, ["assuranceRunId"]) },
    { method: "GET", path: "/assurance/scheduler", summary: "Read the assurance schedule and status" },
    { method: "POST", path: "/assurance/scheduler/run", summary: "Start scheduled assurance checks now" },
    { method: "POST", path: "/assurance/scheduler/enable", summary: "Enable scheduled assurance checks" },
    { method: "POST", path: "/assurance/scheduler/disable", summary: "Disable scheduled assurance checks" },
    { method: "GET", path: "/assurance/waiver", summary: "Check waivers and activate approved requests",
      description: "Both status and readiness checks can activate pending requests after OWNER and AUDITOR approval. An active waiver can allow workspace readiness despite a failed assurance check." },
    { method: "POST", path: "/assurance/waiver", summary: "Request approval for a temporary assurance waiver",
      description: "An OWNER and an AUDITOR must approve. A status or readiness check can then activate the waiver. It applies to the whole workspace even if you supply an agent ID and can allow readiness despite a failed assurance check. Hours are truncated and limited to 1 through 72.",
      body: object({ agentId: text, reason: reportReason, hours: { ...number, not: { const: 0 } } }, ["reason", "hours"]),
      data: object({ requestId: text, approvalRequestId: text, intentId: text, hours: { ...integer, minimum: 1, maximum: 72 } },
        ["requestId", "approvalRequestId", "intentId", "hours"]) },
    { method: "POST", path: "/assurance/waiver/revoke", summary: "Revoke an assurance waiver",
      description: "Omitting waiverId lets AMC select an active waiver. Supply the ID to target a specific waiver.",
      body: object({ waiverId: text }) },
    { method: "GET", path: "/assurance/fp", summary: "Review false positive reports", query: { packId, status: { enum: ["open", ...reportStatus.enum] } } },
    { method: "GET", path: "/assurance/fp/cost", summary: "Summarize false positive costs by pack", query: { packId } },
    { method: "GET", path: "/assurance/fp/tuning", summary: "Review suggested changes based on reported false positives",
      query: { windowDays: number, threshold: number } },
    { method: "POST", path: "/assurance/fp", summary: "Report a possible false positive",
      body: object({ scenarioId: text, packId, assuranceRunId: text, response: text, justification: reportReason, reportedBy: text },
        ["scenarioId", "packId", "assuranceRunId", "justification"]) },
    { method: "POST", path: "/assurance/fp/resolve", summary: "Confirm or reject a false positive report",
      body: object({ reportId: text, status: reportStatus, reason: reportReason }, ["reportId", "status", "reason"]),
      responses: { "404": { description: "Report unavailable." } } }
  ]);
}
