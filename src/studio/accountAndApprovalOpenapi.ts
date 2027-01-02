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
    mode: { ...text, enum: ["SIMULATE", "EXECUTE"] }, reason, expectedRequestDigestSha256: digest, esign: signature,
    lasts: { ...text, enum: ["chat", "small-changes", "commands"], description: "With APPROVE_EXECUTE. chat: the same command in the same folder, or the same tool of a tool program, runs without a question until this chat ends, 8 hours at most. small-changes: the same for every small change of files in this chat, where an owner allows it for the folder. commands: commands run without a question in this chat, for the one owner of a folder and only in a chat of their own. A command that deletes, moves or sends still asks, and so does one that AMC cannot read. Refused with 409 CHAT_YES_REFUSED before anything is written when the step needs more than that." },
    weaker: { const: true, description: "With small-changes: the signed-in owner also allows them for this folder, for everybody." } }),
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
export const chatYesProperties = {
  forChat: { ...object({ until: { type: ["string", "null"], format: "date-time" } }, ["until"]),
    description: "After a yes for the whole chat: until when it holds, or null when AMC could not keep it and asks again next time." }
};
/** Beside every answer to a question about a tool call: what a yes does, and what became of the call (approvals/approvalOutcome.ts). */
export const approvalOutcomeProperties = {
  afterYes: { type: ["string", "null"], enum: ["runs", "next_step", "simulated", "refused", "unknown", null],
    description: "What a complete yes leads to. next_step: the call is let through once when it is sent again. null: the question is closed. Absent when the question is not about a tool call." },
  happened: { ...text, enum: ["waiting", "allowed", "ran", "simulated", "unclear", "ended"], description: "What AMC's checked records say about the call now. Read the request again after a yes: the call runs later than the answer." },
  sentence: { ...text, description: "The same in one plain sentence, for the person who answers." }
};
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
const fullName = { ...text, minLength: 1, maxLength: 256 };
const account = object({ userId: text, username: text, fullName, roles, status: text, createdTs: number, namedTs: number,
  endsTs: { ...number, description: "The account ends at this moment." }, ended: { type: "boolean", description: "It has ended by its day. The status then reads REVOKED." },
  lent: { type: "object", description: "Roles beside the own ones, until when, and for whom." } }, ["userId","username","roles","status","createdTs"]);
const owner = { access: owners, sessionOnly: true, data: object({ user: account, auditEventId: { type: ["string","null"] } }) };

export function accountAndApprovalOperations(): Paths {
  return controlPaths("Studio", [
    { method: "GET", path: "/users", summary: "List console accounts and their roles", access: owners,
      data: object({ users: { type: "array", items: account } }), responses: { "404": { description: "Create the first owner." } } },
    { method: "POST", path: "/users/full-name", ...owner, access: readers, summary: "Set the name on your signatures once",
      body: object({ fullName }, ["fullName"]), responses: { "409": { description: "Name already set or taken." } } },
    { method: "POST", path: "/users/add", summary: "Create a console account", ...owner,
      responses: { "409": { description: "Name already taken." } },
      body: object({ username: text, fullName, password: { ...password, minLength: 12, description: "Choose a password different from the username." }, roles, endsTs: { ...number, description: "The account ends at this moment, within a year." } },
        ["username", "password", "roles"]) },
    { method: "POST", path: "/users/revoke", summary: "Revoke a console account", ...owner,
      body: object({ username: text }, ["username"]) },
    { method: "POST", path: "/users/roles", summary: "Replace the roles on an account", ...owner,
      description: "Rights that were lent to this person end with it.",
      data: object({ user: account, lentEnded: { type: "boolean", description: "True when lent rights ended." }, auditEventId: { type: ["string","null"] } }, ["user", "auditEventId"]),
      body: object({ username: text, roles }, ["username", "roles"]) },
    { method: "POST", path: "/users/password", summary: "Set a new password for somebody else", ...owner,
      description: "The owner who is signed in types a fresh code from their own authenticator. Every sign-in of the account ends. The person and the other owners read about it in /auth/me.",
      body: { ...object({ username: text, password: { ...password, minLength: 12, description: "Choose a password different from the username." },
        oneTimeCode: { ...text, minLength: 1, writeOnly: true, description: "The code that the authenticator of the signed-in owner shows now." } },
        ["username", "password", "oneTimeCode"]), additionalProperties: false },
      responses: { "400": { description: "A field is missing or the password is too short." }, "404": { description: "No account has that name." },
        "409": { description: "The account is switched off or your own, the accounts changed at the same moment, or this is a shared host. The error says which." },
        "429": { description: "Too many wrong codes. Retry-After says how many seconds to wait." } } },
    { method: "POST", path: "/users/notices/read", summary: "Say that you have read notices about accounts", access: readers, sessionOnly: true,
      description: "The notices stand in /auth/me. This takes only the person who is signed in out of them.",
      body: { ...object({ seen: { type: "array", items: { type: "integer" }, description: "The ts of each notice that was on the page." } }, ["seen"]), additionalProperties: false },
      data: object({ ok: { type: "boolean" } }), responses: { "409": { description: "The accounts changed at the same moment. Try again." } } },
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
