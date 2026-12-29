import { expect, test, vi } from "vitest";
import { handleStandingRoute } from "../../src/api/standingRouter.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { againMessage } from "../../src/approvals/again.js";
import { createApprovalExceptionAnswerer, describeApprovalException, exceptionAnswererName, parseApprovalExceptionNote, readExceptionAnswererName } from "../../src/approvals/seam/devProfileException.js";
import type { AnsweredQuestion } from "../../src/approvals/seam/approvalSeamTypes.js";
import { callRoute } from "../helpers/routeCall.js";

const data = vi.hoisted(() => {
  const now = Date.now(), until = new Date(now + 600000).toISOString();
  const record = { standingId: "chat", sessionId: "s", agentId: "a", givenBy: { userId: "else", username: "Sam" }, until };
  const rows = Array.from({ length: 8 }, (_, i) => ({
    approvalRequestId: String(i), toolName: "bash", createdTs: now - (i + 1) * 60000,
    userId: i > 4 ? "else" : "me", username: i > 4 ? "Sam" : "Ana", decision: i === 7 ? "DENY" : "APPROVE_EXECUTE",
    decisionTs: now - (i + 1) * 60000 + 100
  }));
  const step = (request: typeof rows[number]) => ({ call: { toolName: "bash", rawArguments: JSON.stringify({ command: request.approvalRequestId === "7" ? "ls" : "pwd" }) }, endedTs: request.createdTs, outcome: "OK" });
  return { now, until, record, rows, step, revoke: vi.fn(), end: vi.fn(), permission: { permissionId: "small", givenBy: record.givenBy } };
});
vi.mock("../../src/approvals/approvalChainStore.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/approvals/approvalChainStore.js")>(),
  loadApprovalRequestRecord: () => ({ approvalRequestId: "new", rolesAllowed: ["OWNER"] }),
  countedApprovalDecisions: (rows: unknown) => rows,
  inspectApprovalActivityInventory: ({ onVerified }: { onVerified: (rows: unknown) => void }) => {
    onVerified(data.rows);
    return { valid: true, requests: [...new Map(data.rows.map(row => [row.approvalRequestId, row])).values()] };
  }
}));
vi.mock("../../src/evidence/sessionAudit.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/evidence/sessionAudit.js")>(), askedCalls: () => data.step, earlierNo: () => null, askedStep: () => data.step(data.rows[0]!) }));
vi.mock("../../src/approvals/approvalStudioService.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/approvals/approvalStudioService.js")>(), askedBy: () => false }));
vi.mock("../../src/approvals/standing/grant.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/approvals/standing/grant.js")>(),
  standingYesNow: () => [{ record: data.record, request: data.rows[0] }], endYesForChat: data.end,
  shellStep: ({ rawArguments }: { rawArguments: string }) => ({ ...JSON.parse(rawArguments), workdir: "." })
}));
vi.mock("../../src/approvals/standing/smallChanges.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/approvals/standing/smallChanges.js")>(), smallChangesPermission: () => data.permission, allowSmallChanges: () => data.permission, endSmallChanges: () => true }));
vi.mock("../../src/studio/chatSmallChanges.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/studio/chatSmallChanges.js")>(), letSmallChangesRunIn: () => data.record }));
vi.mock("../../src/setup/nativeApprovalPreview.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/setup/nativeApprovalPreview.js")>(), callMatchesRequest: () => true }));
vi.mock("../../src/fleet/registry.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/fleet/registry.js")>(), listAgents: () => [], loadAgentConfig: () => ({ agentName: "Desk" }) }));
vi.mock("../../src/rules/commandQuestions.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/commandQuestions.js")>(), deletesOrSends: () => false, keepsQuestion: () => null, signedRuleFor: () => null }));
vi.mock("../../src/audit/insiderRisk.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/audit/insiderRisk.js")>(), getInsiderRiskConfig: () => ({ rubberStampThresholdMs: 1000, rubberStampApprovalRateThreshold: 0.9, rubberStampMinDecisions: 4 }) }));
vi.mock("../../src/auth/authApi.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/auth/authApi.js")>(), activeUserRecord: () => ({ username: "Ana" }) }));
vi.mock("../../src/governor/boundRecords.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/governor/boundRecords.js")>(), BoundRecordError: class extends Error {} }));
vi.mock("../../src/governor/scopedExceptions.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/governor/scopedExceptions.js")>(), revokeScopedException: data.revoke, scopedExceptionStatus: () => ({ honoured: [
  { exceptionId: "special", control: { controlId: "check" }, scope: { agentIds: ["a"], toolNames: ["pwd"], resourceIds: null }, window: { notAfter: data.until }, reason: "audit" }
] }) }));
vi.mock("../../src/governor/workingRules.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/governor/workingRules.js")>(), WHAT: { READ_ONLY: "Reading" } }));
vi.mock("../../src/keys/operationalLedgerReader.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/keys/operationalLedgerReader.js")>(), legacyLedgerRowKeys: vi.fn(), operationalEvidenceProblems: () => [] }));
vi.mock("../../src/ledger/encryption/ledgerCipher.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/ledger/encryption/ledgerCipher.js")>(), evidenceWithOpenedMetadata: (_w: string, r: unknown) => r, PROTECTED_META_FIELD: "private" }));
vi.mock("../../src/ledger/ledger.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/ledger/ledger.js")>(), openLedger: () => ({ close: vi.fn(), db: { prepare: () => ({ all: () => [{ session_id: "s" }] }) } }) }));
vi.mock("../../src/persistence/sessionStoreVerification.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/persistence/sessionStoreVerification.js")>(), verifyRowIntegrity: vi.fn() }));
vi.mock("../../src/session/approvalEventMeta.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/session/approvalEventMeta.js")>(), readApprovalAnswerMeta: () => ({ answeredBy: "answerer:adr5-exception:job (approved by Dee, expires " + data.until + ", classes READ_ONLY)" }) }));
vi.mock("../../src/rules/commandRules.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/commandRules.js")>(), commandRulesView: () => ({ skip: ["pwd"], asks: null }) }));
vi.mock("../../src/toolhub/toolhubValidators.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/toolhub/toolhubValidators.js")>(), loadVerifiedToolsConfigSnapshot: () => ({ config: {}, signatureValid: true }) }));
vi.mock("../../src/trust/trustContext.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/trust/trustContext.js")>(), workspaceSelfTrust: vi.fn() }));

const send = (path: string, owner = true, body?: object) => callRoute((p, m, req, res, workspace) => handleStandingRoute(p, m, req, res, {
  workspace, roles: new Set(owner ? ["OWNER"] : []), nativeTasks: { admissionActor: { userId: "me", isAdmin: false }, demo: false } as unknown as NativeTaskApiContext
}), "desk", body ? "POST" : "GET", "/api/v1/approvals/standing" + path, body);

test("an owner sees the command, the exception and the note, another person cannot end them", async () => {
  expect((await send("", false)).json?.data).toMatchObject({ steps: [], others: [] });
  const shown = (await send("")).json?.data;
  expect(shown.steps).toMatchObject([{ command: "pwd", agentName: "Desk", mine: false }]);
  expect(shown.others).toMatchObject([{ covers: "exception" }, { covers: "note", words: expect.stringContaining("Dee") }, { covers: "rule" }]);
  expect((await send("/chat/end", false, {})).status).toBe(404);
  expect(data.end).not.toHaveBeenCalled();
  data.end.mockResolvedValue(false);
  expect((await send("/chat/end", true, {})).json?.data).toEqual({ ended: true, signed: false });
  expect((await send("/special/end", true, {})).status).toBe(200);
  expect(data.revoke).toHaveBeenCalledOnce();
  expect((await send("/small-changes", false, { weaker: true })).status).toBe(403);
  expect((await send("/small-changes", true, { weaker: true })).json?.data.id).toBe("small");
  expect((await send("/small/end", true, {})).json?.data.signed).toBe(true);
  expect((await send("", true, { sessionId: "s" })).json?.data.id).toBe("chat");
});

test("earlier answers count only the same step and protect other people's names", async () => {
  const path = "/earlier?approvalRequestId=new";
  expect((await send(path, false)).json?.data.line).toBeNull();
  const line = (await send(path)).json?.data.line;
  expect(line).toContain("5 times");
  expect(line).toContain("Sam allowed it twice.");
  expect((await send("/earlier", false)).json?.data).toMatchObject({ ideas: null, answers: [{ who: null }] });
  expect((await send("/earlier")).json?.data).toMatchObject({
    ideas: { shown: [{ command: "pwd", mayRule: true }], others: 0 }, answers: [{ who: null, words: expect.stringContaining("Almost every") }, { who: "Sam" }]
  });
});

test("approval notes round trip the named classes and stop granting at expiry", async () => {
  expect(() => parseApprovalExceptionNote({ reason: "" })).toThrow(/exceptionId/);
  const note = parseApprovalExceptionNote({ exceptionId: "job", reason: "release", approvedBy: "Ana", expiresAt: data.until, actionClasses: ["READ_ONLY"] });
  expect(readExceptionAnswererName(exceptionAnswererName(note))).toMatchObject({ approvedBy: "Ana", actionClasses: ["READ_ONLY"] });
  expect(readExceptionAnswererName("Ana")).toBeNull();
  expect(describeApprovalException(note)).toContain("release");
  expect(() => createApprovalExceptionAnswerer(note, { now: () => 0 })).toThrow(/days out/);
  expect(() => createApprovalExceptionAnswerer(note, { now: () => Date.parse(data.until) })).toThrow(/expired/);
  const answer = createApprovalExceptionAnswerer(note);
  const question = { actionClass: "READ_ONLY" } as AnsweredQuestion;
  expect(await answer.answer(question)).toBe("allow");
  expect(await answer.answer({ ...question, actionClass: "DEPLOY" })).toBeNull();
  const onLapsed = vi.fn(), now = vi.fn().mockReturnValueOnce(data.now).mockReturnValue(Date.parse(data.until));
  const timed = createApprovalExceptionAnswerer(note, { now, onLapsed });
  expect(await timed.answer(question)).toBeNull();
  expect(await timed.answer(question)).toBeNull();
  expect(onLapsed).toHaveBeenCalledOnce();
});

test("retry prompts show only complete single-line steps", () => {
  expect(againMessage("bash", '{"command":"pwd"}')).toContain("pwd");
  expect(againMessage("fs.read", '{"path":"notes"}')).toContain("notes");
  for (const input of [null, "{", "[]", "null", "{}", '{"url":"a\u0060b"}', JSON.stringify({ path: "x".repeat(301) })]) {
    expect(againMessage("fs.read", input)).toContain("the step that did not get a yes");
  }
});

test("earlier approvals count each person once per question and name the terminal", async () => {
  const first = data.rows[0]!;
  const terminal = { ...first, username: "Alex", userId: "machine", authentication: "terminal" };
  const extra = ["Jo", "Pat", "Tim"].map(username => ({ ...first, username, userId: username }));
  const answers = [first, first, terminal, terminal, ...extra, ...data.rows.slice(5, 7)];
  const saved = data.rows.slice();
  try {
    data.rows.splice(0, saved.length, ...answers);
    const line = (await send("/earlier?approvalRequestId=new")).json?.data.line;
    expect(line).toMatch(/^You allowed this same command once .*Sam allowed it twice\. Alex, at the terminal of this computer, allowed it once\./);
    expect(line).toContain("Others allowed it too.");
    expect(line).not.toContain("Tim");
    expect((await send("/earlier")).json?.data.answers).toContainEqual(expect.objectContaining({ who: "Alex, at the terminal of this computer" }));
  } finally { data.rows.splice(0, data.rows.length, ...saved); }
});

test("the reader and a different account named You have separate counts", async () => {
  const others = data.rows.filter(row => row.userId === "else");
  try {
    for (const row of others) row.username = "You";
    const line = (await send("/earlier?approvalRequestId=new")).json?.data.line;
    expect(line).toContain("You allowed this same command 5 times");
    expect(line).toContain('The account "You" allowed it twice.');
  } finally {
    for (const row of others) row.username = "Sam";
  }
});
