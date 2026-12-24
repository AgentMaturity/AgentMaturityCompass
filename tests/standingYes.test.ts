import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AgentRunSummary } from "../src/agent/runReport.js";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import type { ApiRouteContext } from "../src/api/index.js";
import { handleStandingRoute } from "../src/api/standingRouter.js";
import { initApprovalPolicy, loadApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { inspectApprovalChainIntegrity, listApprovalDecisions, listApprovalRequests, type ApprovalRequestRecord } from "../src/approvals/approvalChainStore.js";
import { listApprovalInbox } from "../src/approvals/approvalInbox.js";
import { approvalRequestBindingDigest } from "../src/approvals/approvalSchemas.js";
import { decideApprovalInStudio } from "../src/approvals/approvalStudioService.js";
import { chatYesRefusal, EACH_TIME, endYesForChat, NO_FENCE, RULE, SENDS, standingYesNow, UNREAD } from "../src/approvals/standing/grant.js";
import { listStandingYes, standingDir, STANDING_YES_MS } from "../src/approvals/standing/record.js";
import { addUser, listVerifiedUsers, setUserRoles } from "../src/auth/authApi.js";
import { registerAgentCommands, type AgentLoopCliIo } from "../src/cli-agent-commands.js";
import { askedStep, sessionActions } from "../src/evidence/sessionAudit.js";
import { openLedger } from "../src/ledger/ledger.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import { allowed } from "../src/setup/chat-commands/allowed.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { createNativeInteractiveApprovals } from "../src/setup/nativeInteractiveApprovals.js";
import { isNativeStudioPath } from "../src/studio/nativeAdmission.js";
import { readNativeTaskProjection } from "../src/studio/nativeTaskProjection.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

/**
 * "Yes, for this chat" with the real agent, the real approvals engine and a stand-in for the fence: the second time the
 * same command comes in the same chat, it runs on the signed yes of the first time, and nobody is asked.
 */
const ran = vi.hoisted((): string[] => []);
const backend = vi.hoisted(() => ({ ready: true, run: async (argv: readonly string[], _cwd: string, policy: { writableRoots: readonly string[]; sourcePolicySha256?: string | null }) => {
  ran.push(argv.at(-1) ?? "");
  return { confined: true, backend: "bwrap", failure: null, exitCode: 0, timedOut: false, stdout: "done\n", stderr: "", writableRoots: policy.writableRoots, treeExitProven: true,
    enforcement: { boundary: "linux-bwrap", hostWrites: "declared-roots-only", reads: "workspace-ro-and-runtime", network: "denied", allowHosts: [], processLimit: null,
      readonlyRoots: [], privateWritableRoots: [], launcherStatus: "command-exited", sourcePolicySha256: policy.sourcePolicySha256 ?? null, limitations: ["A stand-in: no command ran."] } };
} }));
const available = () => backend.ready ? { ok: true } : { ok: false, reason: "no fence in this test" };
vi.mock("../src/sandbox/bwrapBackend.js", async original => ({
  ...await original<typeof import("../src/sandbox/bwrapBackend.js")>(), bwrapBackend: () => ({ kind: "bwrap", available, run: backend.run })
}));
vi.mock("../src/sandbox/seatbeltNativeShell.js", async original => ({
  ...await original<typeof import("../src/sandbox/seatbeltNativeShell.js")>(), seatbeltNativeShell: () => ({ kind: "seatbelt", available, run: backend.run })
}));

const OWNER = { username: "ada", password: "standing-yes-fixture" };
const TEST = { command: "npm test" };
const originalCwd = process.cwd();
let workspace = "", outside = "";
beforeEach(() => {
  ran.length = 0; backend.ready = true;
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "standing-yes-fixture");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-standing-yes-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "amc-standing-home-")));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(outside, "checkpoints"));
  initWorkspace({ workspacePath: workspace });
  applyStarterProfile(workspace, "coding", OWNER);
  mkdirSync(join(workspace, "app"));
  process.chdir(workspace);
});
afterEach(() => {
  vi.useRealTimers();
  process.chdir(originalCwd);
  try { lockVault(workspace); } catch { /* not unlocked */ }
  for (const dir of [workspace, outside]) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const requests = () => listApprovalRequests({ workspace, agentId: "default" });
const decisionsOf = (request: ApprovalRequestRecord) =>
  listApprovalDecisions({ workspace, agentId: "default", approvalRequestId: request.approvalRequestId, includeUncounted: true });

/** Answers the next question as Ada, signed in, through the service behind the page. */
function answer(request: ApprovalRequestRecord, lasts?: "chat") {
  const ada = listVerifiedUsers(workspace).users.find(user => user.username === OWNER.username)!;
  return decideApprovalInStudio({ workspace, agentId: "default", approvalRequestId: request.approvalRequestId, requireExplicitDecision: true,
    actor: { isAdmin: false, username: ada.username, userId: ada.userId, roles: ada.roles, authSource: "LOCAL_USER" },
    input: { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: approvalRequestBindingDigest(request), ...(lasts && { lasts }) },
    writeAudit: () => ({ eventId: "test", receiptId: "test" }) });
}
const no = (request: ApprovalRequestRecord) => decideApprovalForIntent({ workspace, agentId: "default", approvalId: request.approvalRequestId,
  decision: "DENIED", mode: "EXECUTE", reason: "not now", username: "grace", userId: "grace", userRoles: ["OWNER"], reviewerAuthentication: "authenticated" });

/** One message in a chat whose AI wants this command. `person` stands for whoever sits there, and is only called when AMC asks. */
async function step(args: { command: string; description?: string; workdir?: string; timeoutMs?: number },
  { chat, person = no, mode = "default" }: { chat?: string; person?: (request: ApprovalRequestRecord) => unknown; mode?: string } = {}) {
  const out: string[] = [], errors: string[] = [], known = new Set(requests().map(row => row.approvalRequestId));
  let failed = false, over = false, asked = 0;
  const io: AgentLoopCliIo = { log: line => out.push(line), error: line => errors.push(line), fail: () => { failed = true; } };
  const program = new Command().exitOverride();
  registerAgentCommands(program, io);
  const work = program.parseAsync(["agent-loop", "run", JSON.stringify({ tool: "bash", arguments: args }), "--provider", "stub", "--credentials-home", outside,
    "--tools", "workspace", "--json", "--keep-open", "--approval-mode", mode, ...(chat ? ["--session", chat] : [])], { from: "user" }).finally(() => { over = true; });
  const watch = (async () => {
    while (!over) {
      // A question that a yes for the chat answers is never seen waiting.
      const open = requests().find(row => !known.has(row.approvalRequestId) && row.status === "PENDING" && decisionsOf(row).length === 0);
      if (open) {
        await new Promise(done => setTimeout(done, 60));
        if (decisionsOf(open).length === 0) { known.add(open.approvalRequestId); asked += 1; await person(open); }
      }
      await new Promise(done => setTimeout(done, 15));
    }
  })();
  await Promise.all([work, watch]);
  expect(failed, errors.join("\n")).toBe(false);
  const summary = JSON.parse(out.at(-1)!) as AgentRunSummary;
  return { chat: summary.sessionId, asked, last: requests().sort((a, b) => b.createdTs - a.createdTs)[0]! };
}
const begin = (args = TEST) => step(args, { person: request => answer(request, "chat") });

describe("a yes for the whole chat", () => {
  it("runs the same command again without a question, and every record names the yes it stands on", async () => {
    const first = await begin();
    expect(first.asked).toBe(1);
    const [record] = listStandingYes(workspace);
    expect(record).toMatchObject({ sessionId: first.chat, agentId: "default", toolName: "bash", actionClass: "WRITE_HIGH", givenBy: { username: "ada", authentication: "authenticated" } });
    expect(Date.parse(record!.until) - Date.parse(record!.from)).toBe(STANDING_YES_MS);
    expect(readFileSync(join(standingDir(workspace), `${record!.standingId}.json`), "utf8")).not.toContain("npm");

    const second = await step({ ...TEST, description: "Check it once more", timeoutMs: 60_000 }, { chat: first.chat });
    expect(second).toMatchObject({ chat: first.chat, asked: 0 });
    expect(ran).toHaveLength(2);
    expect(ran[1]).toContain("npm test");
    expect(second.last.approvalRequestId).not.toBe(first.last.approvalRequestId);
    const [vote, ...more] = decisionsOf(second.last);
    expect(more).toEqual([]);
    expect(vote).toMatchObject({ decision: "APPROVE_EXECUTE", authentication: "self-asserted", username: "ada",
      standing: { record: record!.standingId, fingerprint: record!.stepSha256, since: Date.parse(record!.from) } });
    // An older AMC reads the answer without the new field, counts no yes, and the chain stays whole.
    expect(z.object({ v: z.literal(1), authentication: z.enum(["authenticated", "self-asserted", "terminal"]), username: z.string() }).parse(vote)).not.toHaveProperty("standing");
    expect(listApprovalDecisions({ workspace, agentId: "default", approvalRequestId: second.last.approvalRequestId })).toEqual([]);
    expect(inspectApprovalChainIntegrity({ workspace, agentId: "default", approvalRequestId: second.last.approvalRequestId }).valid).toBe(true);
    expect(requests().filter(row => row.status === "PENDING")).toEqual([]);

    const clock = new Date(record!.from).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    expect(sessionActions(workspace, "default", first.chat)!.map(action => action.approvedBy)).toEqual(["ada", `the yes of ada from ${clock}`]);
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const rows = ledger.getAllEvents(), audits = rows.map(row => row.meta_json).filter(text => text.includes("STANDING_YES_GIVEN"));
      expect(audits).toHaveLength(1);
      expect(audits[0]).not.toContain("npm");
      expect(rows.filter(row => row.meta_json.includes('"TOOL_CALL_ALLOWED"') && row.meta_json.includes('"EXECUTE"'))).toHaveLength(2);
    } finally { ledger.close(); }
  }, 120_000);

  it("asks again for another command, another folder and another chat, and after the end", async () => {
    const { chat } = await begin();
    for (const args of [{ command: "npm test " }, { command: "npm test && rm x" }, { ...TEST, workdir: "app" }]) expect((await step(args, { chat })).asked, JSON.stringify(args)).toBe(1);
    expect((await step(TEST)).asked).toBe(1);
    expect((await step(TEST, { chat })).asked).toBe(0);
    const [held] = standingYesNow(workspace, chat);
    // The end counts at once, also when AMC cannot sign it.
    lockVault(workspace); vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    expect(await endYesForChat(workspace, held!.record, "ada")).toBe(false);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "standing-yes-fixture");
    expect(standingYesNow(workspace)).toEqual([]);
    // What ran on it does not wait for an answer now.
    expect(listApprovalInbox({ workspace, agentId: "default", status: "PENDING" })).toEqual([]);
    expect((await step(TEST, { chat })).asked).toBe(1);
  }, 180_000);

  it("asks again when the record changed, and holds neither after eight hours nor under other rules", async () => {
    const { chat, last } = await begin(), [record] = listStandingYes(workspace), path = join(standingDir(workspace), `${record!.standingId}.json`);
    const bytes = readFileSync(path);
    writeFileSync(path, bytes.toString("utf8").replace(chat, `${chat} `));
    expect((await step(TEST, { chat })).asked).toBe(1);
    writeFileSync(path, bytes);
    expect((await step(TEST, { chat })).asked).toBe(0);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + STANDING_YES_MS });
    expect(standingYesNow(workspace)).toEqual([]);
    vi.useRealTimers();
    expect(standingYesNow(workspace)).toHaveLength(1);
    backend.ready = false;
    expect(chatYesRefusal(workspace, last, { sessionId: chat, call: { toolName: "bash", arguments: TEST }, mayStand: true }, false)).toBe(NO_FENCE);
    backend.ready = true;
    expect(chatYesRefusal(workspace, last, { sessionId: chat, call: { toolName: "bash", arguments: TEST }, mayStand: false }, false)).toBe(RULE);
    const policy = loadApprovalPolicy(workspace);
    policy.approvalPolicy.actionClasses.WRITE_HIGH!.ttlMinutes = 20;
    initApprovalPolicy(workspace, policy);
    expect(standingYesNow(workspace)).toEqual([]);
  }, 180_000);

  it("lets no answer through that only says it stands on one, and ends when the person loses the role", async () => {
    const { chat } = await begin(), [record] = listStandingYes(workspace);
    const forged = (request: ApprovalRequestRecord, standing: { record: string; fingerprint: string; since: number } | undefined, userId = record!.givenBy.userId) =>
      () => decideApprovalForIntent({ workspace, agentId: "default", approvalId: request.approvalRequestId, decision: "APPROVED", mode: "EXECUTE", reason: "test",
        username: "ada", userId, userRoles: ["OWNER"], reviewerAuthentication: "self-asserted", expectedRequestDigestSha256: approvalRequestBindingDigest(request),
        ...(standing && { standing }) });
    const right = { record: record!.standingId, fingerprint: record!.stepSha256, since: Date.parse(record!.from) };
    await step({ command: "npm run build" }, { chat, person: request => {
      expect(forged(request, undefined)).toThrow();
      expect(forged(request, { ...right, record: `syes_${"0".repeat(24)}` })).toThrow();
      expect(forged(request, { ...right, fingerprint: "0".repeat(64) })).toThrow();
      expect(forged(request, right, "grace")).toThrow();
      no(request);
    } });
    expect(standingYesNow(workspace)).toHaveLength(1);
    addUser({ workspace, username: "ines", password: "standing-yes-fixture", roles: ["OWNER"] });
    setUserRoles({ workspace, username: "ada", roles: ["VIEWER"] });
    expect(standingYesNow(workspace)).toEqual([]);
    expect((await step(TEST, { chat })).asked).toBe(1);
  }, 180_000);

  it("is refused before anything is written where one yes is not enough, and where the command deletes, sends or cannot be read", async () => {
    const refused = async (args: { command: string }, words: string) => {
      let said = "";
      await step(args, { person: async request => {
        await answer(request, "chat").catch((error: Error) => { said = error.message; });
        expect(decisionsOf(request)).toEqual([]);
        no(request);
      } });
      expect(said, args.command).toBe(words);
    };
    for (const command of ["rm notes.txt", "git push", "git reset --hard", "npm publish", "npm test && rm notes.txt", "env rm notes.txt", "npm run deploy"]) await refused({ command }, SENDS);
    await refused({ command: 'npm test "$(cat names.txt)"' }, UNREAD);
    initApprovalPolicy(workspace); // commands need two people again
    await refused(TEST, EACH_TIME);
    expect(listStandingYes(workspace)).toEqual([]);
    expect(existsSync(standingDir(workspace))).toBe(false);
  }, 240_000);

  it("is given at the terminal with a, which is offered only where the step can have one, and ended with /allowed", async () => {
    for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY"), prompts: string[] = [], logs: string[] = [];
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    const typing = (letter: string) => async (request: ApprovalRequestRecord) => {
      const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: vi.fn(() => true) }) as unknown as ChildProcess;
      const log = (line: string) => { logs.push(line); };
      const helper = createNativeInteractiveApprovals({ child, workspace, entry: "unused.js", question: async () => "", log, error: log,
        answer: async (prompt, _signal, letters) => { prompts.push(prompt); return letters.includes(letter) ? letter : null; } });
      child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId: request.intentId,
        approvalRequestId: request.approvalRequestId, call: askedStep(workspace, request)!.call });
      await vi.waitFor(() => expect(logs.join("\n")).toMatch(/Allowed for this chat|Refused\. Recorded/), { timeout: 20_000 });
      await helper.close();
    };
    try {
      const { chat } = await step(TEST, { person: typing("a") });
      expect(prompts).toEqual([expect.stringContaining("a (yes, for this chat)")]);
      expect(logs.join("\n")).toContain("this same command in this folder runs without a question until this chat ends, 8 hours at most.");
      expect((await step(TEST, { chat })).asked).toBe(0);
      logs.length = 0;
      await step({ command: "git push" }, { chat, person: typing("n") });
      expect(prompts[1]).toContain("Allow this once?");
      const said: string[] = [], say = (line: string) => { said.push(line); };
      const view = { workspace, sessionId: chat, copyWaits: false, say, log: say } as unknown as ChatCommandView;
      await allowed.run("", view);
      expect(said.slice(0, 2)).toEqual(["1 step runs without a question in this chat:", "1. npm test"]);
      await expect(allowed.run("end 2", view)).rejects.toThrow("This list has 1 line.");
      await expect(allowed.run("stop", view)).rejects.toThrow("Type /allowed");
      await allowed.run("end 1", view);
      expect(said.at(-1)).toBe("AMC asks again before this step.");
      said.length = 0;
      await allowed.run("", view);
      expect(said).toEqual(["Nothing runs without a question in this chat."]);
      expect((await step(TEST, { chat })).asked).toBe(1);
    } finally { if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY; }
  }, 180_000);

  it("stands in the lists of the giver and of owners only, and each of them can end it", async () => {
    const { chat } = await begin();
    const second = await step(TEST, { chat }), [record] = listStandingYes(workspace);
    const events = readNativeTaskProjection(workspace, chat, "default").events;
    expect(events.filter(event => event.kind === "tool-update").map(event => event.allowed ?? null)).toEqual([null, { by: "ada", since: Date.parse(record!.from) }]);
    expect(second.asked).toBe(0);
    const call = async (method: string, path: string, userId: string | null, roles: string[], over: Partial<ApiRouteContext> = {}) => {
      let status = 0, body = "";
      const res = { headersSent: false, setHeader: () => undefined, writeHead: (code: number) => { status = code; return res; }, end: (text?: string) => { body = text ?? ""; } };
      const context = { workspace, principal: "someone", roles: new Set(roles), revalidateAuthority: () => true,
        nativeTasks: { demo: false, admissionActor: { isAdmin: false, userId } }, ...over } as unknown as ApiRouteContext;
      await handleStandingRoute(path, method, { url: path } as never, Object.defineProperty(res, "statusCode", { set: (code: number) => { status = code; }, get: () => status }) as never, context);
      return { status, body: JSON.parse(body) as { data?: { steps?: { id: string; command: string; mine: boolean }[]; ended?: boolean; signed?: boolean } } };
    };
    const LIST = "/api/v1/approvals/standing", END = `${LIST}/${record!.standingId}/end`, giver = record!.givenBy.userId;
    expect((await call("GET", LIST, giver, ["APPROVER"])).body.data!.steps).toEqual([expect.objectContaining({ id: record!.standingId, command: "npm test", folder: ".", givenBy: "ada", mine: true })]);
    expect((await call("GET", LIST, "grace", ["OWNER"])).body.data!.steps).toEqual([expect.objectContaining({ mine: false })]);
    expect((await call("GET", LIST, "vera", ["APPROVER"])).body.data!.steps).toEqual([]);
    expect((await call("GET", LIST, giver, ["OWNER"], { nativeTasks: { demo: true, admissionActor: { isAdmin: false, userId: giver } } as never })).body.data!.steps).toEqual([]);
    expect((await call("POST", END, "vera", ["APPROVER"])).status).toBe(404);
    expect((await call("POST", END, giver, ["OWNER"], { nativeTasks: undefined })).status).toBe(503);
    expect(standingYesNow(workspace)).toHaveLength(1);
    expect((await call("POST", END, giver, ["APPROVER"])).body.data).toEqual({ ended: true, signed: true });
    expect(standingYesNow(workspace)).toEqual([]);
    expect((await call("POST", END, giver, ["APPROVER"])).status).toBe(404);
    // The browser's address, origin and session proof are checked before the router runs, for every signed-in role.
    expect([LIST, END].map(isNativeStudioPath)).toEqual([true, true]);
    expect(resolveApiRolePolicy(END, "POST").roles).toContain("VIEWER");
  }, 120_000);
});
