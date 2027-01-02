import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answerHere, atTerminal } from "../../src/approvals/answerCommand.js";
import { showAllowed } from "../../src/approvals/allowedCommand.js";
import { answerWaiting } from "../../src/approvals/answerLoop.js";
import { unanswered } from "../helpers/terminalAnswers.js";

const io = vi.hoisted(() => ({
  gate: vi.fn(), users: vi.fn(), login: vi.fn(), password: vi.fn(), close: vi.fn(), actor: vi.fn(), end: vi.fn(),
  question: vi.fn(), letter: vi.fn(), list: vi.fn(), item: vi.fn(), decide: vi.fn(), grant: vi.fn(), commands: vi.fn(), deliver: vi.fn(),
  chats: vi.fn(), others: vi.fn(), permission: vi.fn(), endRow: vi.fn(), finish: vi.fn()
}));
vi.mock("node:readline", () => ({ createInterface: () => Object.assign(new EventEmitter(), { question: io.question, close: io.close }) }));
vi.mock("inquirer", () => ({ default: { createPromptModule: () => async () => ({ name: " Ana " }) } }));
vi.mock("../../src/auth/authApi.js", () => ({ usersConfigPath: () => "users" }));
vi.mock("../../src/auth/ownerProofCli.js", () => ({ ownerCodeReader: () => undefined }));
vi.mock("../../src/cli/initPassphrase.js", () => ({ maskedPrompt: io.password }));
vi.mock("../../src/setup/nativeApprovalAnswer.js", () => ({ readApprovalAnswer: io.letter }));
vi.mock("../../src/studio/studioState.js", () => ({ readStudioState: () => ({ pid: 1 }), processRunning: () => true, studioProbeBase: () => "http://localhost" }));
vi.mock("../../src/utils/fs.js", () => ({ pathExists: io.users }));
vi.mock("../../src/vault/operatorContext.js", () => ({ interactiveOperator: io.gate, operatorRefusalText: () => "no terminal" }));
vi.mock("../../src/approvals/nativeApprovalLogin.js", () => ({ NativeApprovalLoginError: class extends Error {}, signInToAnswer: io.login }));
vi.mock("../../src/approvals/standing/list.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/approvals/standing/list.js")>(), chatRows: io.chats, otherRows: io.others, endRow: io.endRow, WIDE: { "small-changes": "Small changes to files", commands: "Commands" } }));
vi.mock("../../src/approvals/standing/smallChanges.js", () => ({ smallChangesPermission: io.permission, endSmallChanges: io.finish }));
vi.mock("../../src/approvals/standing/grant.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/approvals/standing/grant.js")>(),
  chatYesRefusal: () => null, commandsRefusal: io.commands, giveYesForChat: io.grant
}));
vi.mock("../../src/residency/aiReview.js", () => ({ AI_REVIEW_TOOL: "review" }));
vi.mock("../../src/evidence/sessionAudit.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/evidence/sessionAudit.js")>(), askedStep: () => ({ call: { toolName: "bash" } }) }));
vi.mock("../../src/setup/nativeApprovalPreview.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/setup/nativeApprovalPreview.js")>(), callMatchesRequest: () => true, describeReportedCall: () => ({ complete: true }) }));
vi.mock("../../src/setup/nativeInteractiveApprovals.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/setup/nativeInteractiveApprovals.js")>(), chatYesMeans: () => "this chat", COMMANDS_ASK: "Commands?", COMMANDS_MEAN: "commands run", describeAsk: () => ["Show files"], terminalMayDecide: () => true }));
vi.mock("../../src/approvals/approvalEligibility.js", () => ({ currentToolVotes: vi.fn() }));
vi.mock("../../src/approvals/approvalChainStore.js", () => ({ approvalRequestBindingDigest: () => "digest", listApprovalDecisions: () => [{ approvalDecisionId: "yes" }] }));
vi.mock("../../src/approvals/approvalDelivery.js", () => ({ deliverApprovalLifecycle: io.deliver }));
vi.mock("../../src/approvals/approvalEngine.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/approvals/approvalEngine.js")>(), cliInitiator: () => "local", decideApprovalForIntent: io.decide }));
vi.mock("../../src/approvals/approvalInbox.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/approvals/approvalInbox.js")>(), getApprovalInboxItem: io.item }));
vi.mock("../../src/approvals/approvalOutcome.js", () => ({ approvalOutcomeFields: () => ({ sentence: "Finished" }) }));
vi.mock("../../src/approvals/waitingList.js", () => ({ waitingList: io.list }));

const row = { kind: "call", agentId: "agent", agentName: "Agent", id: "ask", you: "decide" };
const valid = { valid: true };
const inbox = { request: { approvalRequestId: "ask", agentId: "agent", rolesAllowed: ["OWNER"] }, status: "PENDING",
  requestIntegrity: valid, contextIntegrity: valid, chainIntegrity: valid, requestDigestSha256: "first" };
let output = "", errors = "";
const exit = process.exitCode;
beforeEach(() => {
  vi.resetAllMocks();
  output = ""; errors = "";
  vi.spyOn(process.stdout, "write").mockImplementation(text => { output += String(text); return true; });
  vi.spyOn(process.stderr, "write").mockImplementation(text => { errors += String(text); return true; });
  io.commands.mockReturnValue("each time");
  io.gate.mockReturnValue({ ok: true });
  io.users.mockReturnValue(true);
  io.actor.mockReturnValue({ userId: "me", username: "Ana", roles: ["OWNER"] });
  io.login.mockImplementation(async (_workspace, _name, read) => { await read(); return { actor: io.actor, end: io.end }; });
  io.question.mockImplementation((_prompt, _opts, done) => done("1"));
  io.list.mockReturnValue({ items: [row] });
  io.item.mockReturnValue(inbox);
  io.decide.mockReturnValue({ approval: { lastDecisionId: "yes" } });
  io.deliver.mockResolvedValue(undefined);
  io.chats.mockReturnValue([]); io.others.mockReturnValue([]); io.permission.mockReturnValue(null);
});
afterEach(() => { process.exitCode = exit; vi.restoreAllMocks(); });

test("a refusal by the person who asked offers no yes and keeps the reason", async () => {
  io.list.mockReturnValue({ items: [{ ...row, you: "only_no" }, { ...row, id: "signed", needsSignature: true }] });
  io.letter.mockResolvedValueOnce(null).mockResolvedValue("n");
  io.question.mockImplementation((_prompt, _options, done) => done(" wait for review "));
  await answerHere("desk", false);
  expect(output).toContain("http://localhost/console/approvals");
  expect(output).toContain("Type one letter");
  expect(io.letter.mock.calls[0]?.[3]).toEqual(["n", "s", "q"]);
  expect(io.decide).toHaveBeenCalledWith(expect.objectContaining({ decision: "DENIED", reason: "wait for review", username: "Ana" }));
  expect(io.end).toHaveBeenCalledOnce();
  expect(io.close).toHaveBeenCalledOnce();
});

test("a changed question and an unverifiable question get no decision", async () => {
  io.letter.mockResolvedValue("y");
  io.item.mockReturnValueOnce(inbox).mockReturnValueOnce({ ...inbox, requestDigestSha256: "other" }).mockReturnValueOnce({ ...inbox, chainIntegrity: { valid: false } });
  await answerHere("desk", false);
  await answerHere("desk", false);
  expect(output).toContain("question changed");
  expect(output).toContain("cannot check this question");
  expect(io.decide).not.toHaveBeenCalled();
});

test("a chat approval records the decision even if the message cannot be delivered", async () => {
  io.users.mockReturnValue(false);
  io.letter.mockResolvedValue("a");
  io.grant.mockResolvedValue({ until: new Date().toISOString() });
  io.deliver.mockRejectedValue(new Error("offline"));
  await answerHere("desk", false);
  expect(io.decide).toHaveBeenCalledWith(expect.objectContaining({ decision: "APPROVED", reviewerAuthentication: "terminal" }));
  expect(output).toContain("counts for this chat");
  expect(output).toContain("could not send");
});

test("watching ends on cancellation while the list is empty", async () => {
  vi.useFakeTimers();
  try {
    io.list.mockReturnValue({ items: [] });
    const controller = new AbortController(), log = vi.fn();
    const watching = answerWaiting({ workspace: "desk", watch: true, page: null, signIn: null, io: { log, stop: controller.signal, words: vi.fn(), letter: vi.fn() } });
    controller.abort();
    await watching;
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Nothing new waits"));
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

test("a waiting list of allowed AIs is named here, and once more when another one takes its place", async () => {
  vi.useFakeTimers();
  try {
    const waits = (summary: string) => ({ items: [{ ...row, toolName: "review", summary }, { ...row, id: "signed", needsSignature: true }] });
    const first = "Allow OpenAI at old.example.org for every agent here", next = "Change where OpenAI may answer: OpenAI at new.example.org instead of old.example.org";
    io.list.mockReturnValueOnce(waits(first)).mockReturnValue(waits(next));
    const controller = new AbortController(), lines: string[] = [];
    const watching = answerWaiting({ workspace: "desk", watch: true, page: "http://localhost/console/approvals", signIn: null,
      io: { log: line => { lines.push(line); }, stop: controller.signal, words: vi.fn(), letter: vi.fn() } });
    await vi.advanceTimersByTimeAsync(6_500);
    controller.abort();
    await watching;
    expect(lines.filter(line => line.includes("on the page"))).toEqual([first, next].map(title =>
      "2 other things wait on the page: http://localhost/console/approvals\n" + title));
  } finally { vi.useRealTimers(); }
});

test.each(["SIGINT", "close"])("a terminal %s cancels an unanswered question and closes the sign-in", async event => {
  io.question.mockImplementation(() => undefined);
  const answers: (string | null)[] = [];
  await atTerminal("desk", "amc approvals", async ({ terminal, question, stop }) => {
    const pending = question("Which step?", stop);
    terminal.emit(event);
    answers.push(await pending, await question("Another?", stop));
  });
  expect(answers).toEqual([null, null]);
  expect(io.question).toHaveBeenCalledOnce();
  expect(io.end).toHaveBeenCalledOnce();
  expect(io.close).toHaveBeenCalledOnce();
});

test("an invalid number, a non-terminal and a failed sign-in never open the list", async () => {
  await showAllowed("desk", "0");
  io.gate.mockReturnValueOnce({ ok: false });
  await showAllowed("desk");
  io.login.mockRejectedValue(new Error("private"));
  await showAllowed("desk");
  expect(errors).toContain("Type the number");
  expect(errors).toContain("no terminal");
  expect(errors).not.toContain("private");
  expect(io.login).toHaveBeenCalledTimes(3);
  expect(io.chats).not.toHaveBeenCalled();
});

test("a password without an answer ends the sign-in, and nobody is asked for the name again", async () => {
  io.password.mockRejectedValueOnce(unanswered());
  await expect(answerHere("desk", false)).rejects.toMatchObject({ name: "ExitPromptError" });
  expect(io.login).toHaveBeenCalledOnce();
  expect(errors).toBe("");
  expect(io.list).not.toHaveBeenCalled();
});

test("the number shown identifies the permission to end and an unsigned end is visible", async () => {
  const when = new Date().toISOString();
  io.chats.mockReturnValue([{ ...row, covers: "step", tool: null, command: "pwd", folder: ".", from: when, until: when, mine: true }]);
  io.others.mockReturnValue([{ covers: "rule", words: "Read only", id: null }]);
  io.permission.mockReturnValue({ givenBy: { username: "Ana" } });
  io.endRow.mockResolvedValue({ signed: false });
  io.finish.mockResolvedValue(true);
  await showAllowed("desk");
  expect(io.endRow).toHaveBeenCalledWith("desk", expect.objectContaining({ userId: "me" }), "ask", "Ana");
  expect(output).toContain("1. pwd");
  expect(output).toContain("without a signature");
  await showAllowed("desk", "2");
  expect(output).toContain("A signed rule: Read only");
  await showAllowed("desk", "3");
  expect(io.finish).toHaveBeenCalledOnce();
  await showAllowed("desk", "4");
  expect(output).toContain("3 lines");
  expect(io.endRow).toHaveBeenCalledOnce();
});

test.each(["y", "n"])("the approvals terminal waits for confirmation after r (%s)", async confirm => {
  io.users.mockReturnValue(false);
  io.commands.mockReturnValue(null);
  io.letter.mockResolvedValueOnce("r").mockResolvedValueOnce(confirm).mockResolvedValue("q");
  io.grant.mockResolvedValue({ until: new Date(Date.now() + 60_000).toISOString() });
  await answerHere("desk", false);
  expect(io.letter.mock.calls[0]?.[3]).toContain("r");
  expect(io.letter.mock.calls[1]?.[3]).toEqual(["y", "n"]);
  expect(io.decide).toHaveBeenCalledTimes(confirm === "y" ? 1 : 0);
  if (confirm === "y") {
    expect(io.grant.mock.calls[0]?.at(-1)).toBe("commands");
    expect(output).toContain("Commands run without a question in this chat");
  } else expect(io.grant).not.toHaveBeenCalled();
});
