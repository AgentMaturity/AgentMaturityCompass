import { RECEIPT_STATES } from "../actions/receiptStates.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import { controlPaths, readers } from "./controlOpenapi.js";
import { flag, integer, number, object, stringList, text, type Paths } from "./protectedOpenapi.js";

const mode = { ...text, enum: ["SIMULATE", "EXECUTE"] };
const requested = { ...mode, default: "SIMULATE" };
const list = { type: "array", items: object({}) };
const check = { allowed: flag, effectiveMode: mode, reasons: stringList };
const approval = { approvalId: text, approvalRequestId: text };
const intent = object({ intentId: text, expiresTs: number, requiredExecTicket: flag,
  approvalRequired: flag, approvalStatus: text, ...approval, ...check });
const action = object({ executionId: text, state: { ...text, enum: [...RECEIPT_STATES] }, evidenceComplete: flag },
  ["executionId", "state", "evidenceComplete"]);
const execution = { executionId: text, agentId: text, result: object({ outcomeUnknown: flag }), ...check };
const receipt = object({ ok: flag, payload: { type: ["object", "null"] }, error: text });

export function toolControls(): Paths {
  return controlPaths("Tools and evidence", [
    { method: "POST", path: "/governor/check", summary: "Check permission before acting", access: "anyPrincipal",
      description: "A signed-in reader can check policy. Agents need governor:check and can only ask about their own actions. Check allowed and effectiveMode. This does not execute the action.",
      body: object({ agentId: text, actionClass: { ...text, enum: [...ACTION_CLASSES] }, mode: requested,
        riskTier: { ...text, enum: ["low", "med", "high", "critical"], default: "med" } }, ["actionClass"]),
      data: object({ ...check, matchedRuleId: text, conditionResults: list, requiredEvidence: stringList,
        requiredApprovals: stringList, requiredExecTicket: flag }) },
    { method: "POST", path: "/toolhub/intent", summary: "Request permission for one tool call", access: "lease",
      description: "Use the agent's toolhub:intent lease. A successful response can still require review, a ticket or simulation.",
      body: object({ agentId: text, toolName: text, args: object({}), requestedMode: requested, workOrderId: text }, ["toolName"]),
      data: intent },
    { method: "GET", path: "/toolhub/pending-intents", summary: "List pending tool requests", access: readers,
      data: object({ intents: list }) },
    { method: "GET", path: "/agent/approvals/{id}/status", summary: "Check a tool approval as the requesting agent", access: "lease",
      description: "Requires toolhub:execute for the agent on this request. Checking can record expiry.",
      data: object({ status: text, approvalDelivery: object({}) }), responses: { "404": { description: "Unknown approval." } } },
    { method: "POST", path: "/toolhub/execute", summary: "Submit an intent for a governed tool call", access: "lease",
      description: "Requires toolhub:execute on the same agent and an allowed action class. Include the required approval or ticket for this intent. Check allowed and effectiveMode for authorization. For journaled actions retain action.executionId. If action.state is outcome_unknown or result.outcomeUnknown is true, check the external effect before retrying. A false action.evidenceComplete means the evidence is incomplete even if the action finished.",
      body: object({ intentId: text, execTicket: text, ...approval }, ["intentId"]),
      data: object({ ...execution, action, actionReceipt: text, resultReceipt: text, approvalDelivery: object({}) }),
      responses: { "404": { description: "Unknown intent." } } },
    { method: "GET", path: "/toolhub/executions/{executionId}", summary: "Read a tool execution record", access: "agentOrAdmin",
      description: "Use an admin token or the executing agent's toolhub:execute or toolhub:intent permission.",
      data: object({ ...execution, ts: number, intentId: text, eventIds: stringList, toolName: text, requestedMode: mode }),
      responses: { "404": { description: "Execution not found." } } },
    { method: "POST", path: "/verify/receipt", summary: "Check one signed receipt against the workspace key history", access: "agentOrAdmin",
      description: "Requires receipt:verify. A valid signature checks origin and integrity. Assess the contents separately.",
      body: object({ receipt: text }, ["receipt"]), data: receipt,
      responses: { "400": { description: "The receipt did not verify.", content: { "application/json": { schema: receipt } } } } },
    { method: "POST", path: "/truthguard/validate", summary: "Check output claims and record a validation event", access: "anyPrincipal",
      description: "With no output field, Studio checks the submitted object itself. An agent's output must be bound to resolved evidence to receive the observed label.",
      bodyOptional: true, body: object({ output: {} }),
      data: object({ result: object({ status: text }), context: object({ evidenceBound: flag }),
        trustTier: { ...text, enum: ["OBSERVED", "SELF_REPORTED"] }, auditEventId: text }) },
    { method: "GET", path: "/shield/exploit-confirmation/scopes", summary: "List recorded review scopes", access: readers,
      data: object({ scopes: list, total: integer }) },
    { method: "GET", path: "/shield/exploit-confirmation/proofs", summary: "List confirmation records", access: readers,
      data: object({ proofs: list, total: integer }) }
  ]);
}
