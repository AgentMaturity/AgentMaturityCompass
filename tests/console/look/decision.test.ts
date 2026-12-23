import { expect, test } from "vitest";
import { callFacts } from "../../../src/console/assets/approvals/call.js";
import { decisionView } from "../../../src/console/assets/approvals/decision.js";

const now = Date.now();
const me = { userId: "u", username: "Me", roles: ["OWNER"], nativeCsrfToken: "session" };
const id = "apprreq_one", agentId = "agent", valid = { valid: true };
const q = { id, agentId, kind: "call", you: "decide", askedBy: { you: false }, status: "PENDING",
  createdTs: now, expiresTs: now + 720000, rolesAllowed: ["OWNER"], required: 2, received: 0 };
const request = { ...q, approvalRequestId: id, initiator: "other", toolName: "fs.write", actionClass: "WRITE_HIGH", intentId: "apr_1" };
const call = { title: "Write", folder: "two  spaces", lines: ["<b>hello", ...Array(51).fill("x"), "last line"], digest: "c".repeat(64), complete: true, approveHere: true };
const record = { request, requestBindingDigestSha256: "b".repeat(64), requestDigestSha256: "a".repeat(64), call,
  status: "PENDING", quorum: { required: 2, received: 0 }, decisions: [], requestIntegrity: valid, chainIntegrity: valid, contextIntegrity: valid };
const waiting = { person: me, items: [q], sources: { approvals: "ok", projects: "ok", memory: "ok", evidence: "ok" } };
const state = { screen: "call", id, now, me, q, record, waiting, kill: { active: false, kills: [], unverifiable: 0 } };

test("the signed, complete call is visible to the last line before a yes, dry run or signature", () => {
  const shown = String(decisionView(state));
  for (const text of ["last line", "two  spaces", "&lt;b&gt;", "data-approve", "data-sim", 'data-sign-approve="1"', record.requestBindingDigestSha256])
    expect(shown).toContain(text);
  expect(shown.indexOf("last line")).toBeLessThan(shown.indexOf("data-approve"));
  expect(shown).not.toMatch(/<b>|undefined|NaN|null|\[object/);
  for (const broken of [undefined, { ...call, complete: false }, { ...call, approveHere: false }, { ...call, lines: [] },
    { ...call, unavailable: "changed" }, { ...call, withheld: ["secret"] }, { ...call, lines: ["abc\u202E"] }]) {
    const view = String(decisionView({ ...state, record: { ...record, call: broken } }));
    expect(view).not.toMatch(/data-approve|data-sim|data-sign-approve="1"/);
    expect(view).toContain("data-deny");
  }
});
test("a changed, stopped, closed, untrusted or unrelated request never gets a yes", () => {
  for (const patch of [{ requestIntegrity: {} }, { chainIntegrity: {} }, { contextIntegrity: {} },
    { status: "DENIED" }, { requestBindingDigestSha256: "" }, { request: { ...request, initiator: "LOCAL_USER:u" } },
    { request: { ...request, intentId: "a4-project" } }, { request: { ...request, expiresTs: now - 1 } }])
    expect(callFacts({ ...state, record: { ...record, ...patch } }).yes).toBeFalsy();
  for (const patch of [{ q: { ...q, stopped: true } }, { q: { ...q, askedBy: { you: true } } },
    { me: { ...me, userId: "bootstrap-admin" } }, { me: { ...me, roles: ["VIEWER"] } }, { q: undefined }])
    expect(callFacts({ ...state, ...patch }).yes).toBeFalsy();
});

const specDigest = "e".repeat(64);
const gate = { gateId: id, projectId: "project", stage: "adapt", gate: "direction", revisionNo: 4, bindingDigest: "d".repeat(64),
  intent: { specDigest, revisionNo: 4 }, status: "PENDING", excludedKeys: [], decisions: [], requestedByKey: "LOCAL_USER:someone", ts: now,
  expiresTs: q.expiresTs, quorum: { required: 2, approvals: 0 }, integrity: { bindingDigestValid: true, decisionsBound: true } };
const readiness = { gates: { direction: { ...gate, requestedSeq: 42, required: 2, approvals: 0 } }, integrity: valid,
  bindingDigest: "f".repeat(64), allowed: { decide: { allowed: true }, requestChanges: { allowed: true } } };
const plan = { ...state, screen: "gate", q: { ...q, kind: "gate", projectId: "project", revisionNo: 4 }, gate, readiness,
  head: { projectId: "project", revisionNo: 4, name: "<b>", hold: false }, revision: { revisionNo: 4, specDigest, projectId: "project",
    spec: { job: "Read every line" } }, trials: [] };
test("a gate requires its own sequence and both displayed fingerprints, with a mandatory reason", async () => {
  const { submission } = await import("../../../src/console/assets/approvals/actions.js");
  const shown = String(decisionView(plan));
  expect(shown).toContain("Read every line");
  expect(shown).toContain("Ask for a change");
  expect(String(decisionView({ ...plan, step: "yes" }))).toContain("required");
  expect(submission({ ...plan, step: "yes" }, "Read").body).toMatchObject({ reason: "Read", expectedGateSeq: 42,
    expectedRequestDigestSha256: gate.bindingDigest, expectedReadinessBindingDigest: readiness.bindingDigest });
  expect(submission({ ...plan, step: "change" }, "Edit").body).not.toHaveProperty("expectedRequestDigestSha256");
  for (const patch of [{ revision: null }, { revision: { ...plan.revision, specDigest: "a".repeat(64) } },
    { gate: { ...gate, excludedKeys: ["LOCAL_USER:u"] } }, { head: { ...plan.head, hold: true } },
    { readiness: { ...readiness, gates: {} } }]) expect(String(decisionView({ ...plan, ...patch }))).not.toContain("data-approve");
});

test("only a local owner may accept a pending visible note with the reviewed fingerprint", async () => {
  const { submission } = await import("../../../src/console/assets/approvals/actions.js");
  const item = { agentId, memoryId: "mem_1234567890abcdef", status: "pending", summary: "Do <b>this</b>.", allowedConsumers: ["native"],
    itemSha256: "a".repeat(64), createdAt: new Date(now).toISOString(), expiresAt: new Date(q.expiresTs).toISOString() };
  const s = { ...state, id: item.memoryId, agent: agentId, q: { ...q, id: item.memoryId, kind: "memory" }, item, screen: "memory", secure: true };
  expect(String(decisionView(s))).toContain("Do &lt;b&gt;this&lt;/b&gt;.");
  expect(submission({ ...s, step: "accept" }, "").body).toEqual({ memoryId: item.memoryId, agentId, itemSha256: item.itemSha256, decision: "accept" });
  expect(String(decisionView({ ...s, step: "reject" }))).toContain('type="password"');
  for (const patch of [{ secure: false }, { q: { ...s.q, you: "terminal" } }, { me: { ...me, roles: ["AUDITOR"] } },
    { item: { ...item, summary: "invisible\u200b" } }, { item: { ...item, status: "active" } }, { now: q.expiresTs }]) {
    expect(String(decisionView({ ...s, ...patch }))).not.toMatch(/data-val="accept"|--accept/);
  }
});

test("a receipt appears while AMC refreshes the list, without offering another decision", () => {
  for (const screen of [state, plan]) {
    const page = String(decisionView({ ...screen, result: { title: "You said yes.", step: "yes" }, waiting: null }));
    expect(page).toContain("You said yes.");
    expect(page).not.toContain("data-approve");
  }
});
