import { USER_ROLES } from "../auth/roles.js";
import { mutationHeaders } from "./nativeTaskOpenapi.js";
import { controlPaths, owners, readers } from "./controlOpenapi.js";
import { number, object, text, type Paths } from "./protectedOpenapi.js";

const decisionRoles = ["APPROVER", "OWNER", "AUDITOR"] as const;
const status = { ...text, enum: ["PENDING", "QUORUM_MET", "APPROVED", "DENIED", "EXPIRED", "CANCELLED", "CONSUMED"] };
const reason = { ...text, pattern: "\\S", minLength: 1, maxLength: 1000 };
const digest = { ...text, pattern: "^[a-f0-9]{64}$" };
const password = { ...text, format: "password", minLength: 1, writeOnly: true };
const signature = {
  ...object({ meaning: { ...text, minLength: 1, maxLength: 70 }, statementSha256: digest,
    password: { ...password, maxLength: 1024 } }, ["meaning", "statementSha256", "password"]),
  additionalProperties: false, description: "Requires a local user session over loopback or TLS and the digest of the request reviewed."
};
const decision = {
  ...object({ decision: { ...text, enum: ["APPROVE_EXECUTE", "APPROVE_SIMULATE", "DENY"] },
    mode: { ...text, enum: ["SIMULATE", "EXECUTE"] }, reason, expectedRequestDigestSha256: digest, esign: signature }),
  additionalProperties: false,
  allOf: [
    { if: { required: ["esign"] }, then: { required: ["expectedRequestDigestSha256"] } },
    ...["SIMULATE", "EXECUTE"].map(mode => ({
      if: { required: ["decision"], properties: { decision: { const: "APPROVE_" + mode } } },
      then: { properties: { mode: { const: mode } } }
    }))
  ]
};
const result = { $ref: "#/components/schemas/DecisionResponse" };
const access = {
  access: decisionRoles, headers: mutationHeaders, data: result,
  responses: {
    "400": { description: "Invalid decision or missing input." },
    "404": { description: "Approval request not found." },
    "409": { description: "The approval is no longer pending, a signature is required, or the statement changed." },
    "429": { description: "Too many failed password checks." }
  }
};
const authority = "A named reviewer must approve. The admin token can only deny. An electronic signature requires a local user session and the reviewed request digest.";
const roles = { type: "array", minItems: 1, items: { ...text, enum: [...USER_ROLES] } };
const account = object({ userId: text, username: text, roles, status: text, createdTs: number });
const owner = { access: owners, sessionOnly: true, data: object({ user: account }) };

export function accountAndApprovalOperations(): Paths {
  return controlPaths("Studio", [
    { method: "GET", path: "/users", summary: "List console accounts and their roles", access: owners,
      data: object({ users: { type: "array", items: account } }), responses: { "404": { description: "Create the first owner." } } },
    { method: "POST", path: "/users/add", summary: "Create a console account", ...owner,
      body: object({ username: text, password: { ...password, minLength: 12, description: "Choose a password different from the username." }, roles },
        ["username", "password", "roles"]) },
    { method: "POST", path: "/users/revoke", summary: "Revoke a console account", ...owner,
      body: object({ username: text }, ["username"]) },
    { method: "POST", path: "/users/roles", summary: "Replace the roles on an account", ...owner,
      body: object({ username: text, roles }, ["username", "roles"]) },
    { method: "GET", path: "/approvals", summary: "List approvals for one agent", access: readers,
      query: { agentId: text, status }, data: object({ agentId: text, approvals: { type: "array", items: object({}) } }) },
    { method: "GET", path: "/approvals/{id}", summary: "Check an approval and its delivery", access: readers,
      description: "This read can record expiry. Use /approvals/requests/{id}/view to read without changing the request.",
      data: object({ status, approvalDelivery: object({}) }), responses: { "404": { description: "Approval not found." } } },
    { method: "POST", path: "/approvals/requests/{id}/decide", summary: "Record a canonical approval decision", ...access,
      description: authority, body: { ...decision, required: ["decision"] } },
    { method: "POST", path: "/approvals/{id}/approve", summary: "Choose whether to simulate or execute a request", ...access,
      description: authority + " This older route also accepts an explicit mode in place of a decision.",
      body: { ...decision, anyOf: [{ required: ["decision"] }, { required: ["mode"] }] } },
    { method: "POST", path: "/approvals/{id}/deny", summary: "Deny a request", ...access, bodyOptional: true,
      body: { ...object({ reason }), additionalProperties: false } }
  ]);
}
