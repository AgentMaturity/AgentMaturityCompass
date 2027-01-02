import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { approvalCallField } from "../src/evidence/sessionAudit.js";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import type { ApiRouteContext } from "../src/api/index.js";
import { handleStandingRoute } from "../src/api/standingRouter.js";
import { initApprovalPolicy, loadApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { inspectApprovalChainIntegrity, listApprovalDecisions, type ApprovalRequestRecord } from "../src/approvals/approvalChainStore.js";
import { listApprovalInbox } from "../src/approvals/approvalInbox.js";
import { approvalRequestBindingDigest } from "../src/approvals/approvalSchemas.js";
import { GIT_ABOVE } from "../src/rules/commandSites.js";
import { commandAsksEachTime, commandsRefusal, whyAgain, chatYesRefusal, EACH_TIME, endYesForChat, NO_FENCE, RULE, SENDS, standingYesNow, UNREAD } from "../src/approvals/standing/grant.js";
import { listStandingYes, standingDir, STANDING_YES_MS } from "../src/approvals/standing/record.js";
import { addUser, setUserRoles } from "../src/auth/authApi.js";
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
import * as mac from "../src/sandbox/seatbeltNativeShell.js";
import * as linux from "../src/sandbox/bwrapBackend.js";
import { loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { standingChats } from "./helpers/standingChats.js";

/**
 * "Yes, for this chat" with the real agent, the real approvals engine and a stand-in for the fence: the second time the
 * same command comes in the same chat, it runs on the signed yes of the first time, and nobody is asked.
 */
const ran: string[] = [];
const backend = { ready: true, run: async (argv: readonly string[], _cwd: string, policy: { writableRoots: readonly string[]; sourcePolicySha256?: string | null }) => {
  ran.push(argv.at(-1) ?? "");
  return { confined: true, backend: "bwrap", failure: null, exitCode: 0, timedOut: false, stdout: "done\n", stderr: "", writableRoots: policy.writableRoots, treeExitProven: true,
    enforcement: { boundary: "linux-bwrap", hostWrites: "declared-roots-only", reads: "workspace-ro-and-runtime", network: "denied", allowHosts: [], processLimit: null,
      readonlyRoots: [], privateWritableRoots: [], launcherStatus: "command-exited", sourcePolicySha256: policy.sourcePolicySha256 ?? null, limitations: ["A stand-in: no command ran."] } } as const;
} };
const available = () => backend.ready ? { ok: true } as const : { ok: false, reason: "no fence in this test" } as const;

const OWNER = { username: "ada", password: "standing-yes-fixture" };
const TEST = { command: "npm test" };
const originalCwd = process.cwd();
let root = "", workspace = "", outside = "";
beforeEach(() => {
  ran.length = 0; backend.ready = true;
  vi.spyOn(mac, "seatbeltNativeShell").mockReturnValue({ kind: "seatbelt", available, run: backend.run });
  vi.spyOn(linux, "bwrapBackend").mockReturnValue({ kind: "bwrap", available, run: backend.run });
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "standing-yes-fixture");
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-standing-yes-")));
  workspace = join(root, "chat");
  mkdirSync(workspace);
  outside = realpathSync(mkdtempSync(join(tmpdir(), "amc-standing-home-")));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(outside, "checkpoints"));
  initWorkspace({ workspacePath: workspace });
  applyStarterProfile(workspace, "coding", OWNER);
  mkdirSync(join(workspace, "app"));
  process.chdir(workspace);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  process.chdir(originalCwd);
  try { lockVault(workspace); } catch { /* not unlocked */ }
  for (const dir of [root, outside]) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const { requests, decisionsOf, answer, no, use } = standingChats(() => ({ workspace, outside }));
const step = (args: { command: string; description?: string; workdir?: string; timeoutMs?: number }, how?: Parameters<typeof use>[2]) => use("bash", args, how);
const begin = (args = TEST) => step(args, { person: request => answer(request, "chat") });

describe("a yes for the whole chat", () => {
  it("only the person whose chat asks to commit sees the offer to set a name", async () => {
    const owner = "3f0c2a52-6d1f-4c0a-9a53-0f3c5f1d2b77";
    const { asked } = await step({ command: "git commit -m notes" }, { person: request => {
      const view = (userId: string) => approvalCallField(workspace, { ...request, initiator: "session:LOCAL_USER:" + owner }, "PENDING",
        { isAdmin: false, roles: ["OWNER"], userId, sessionAuthSource: "LOCAL_USER" });
      expect(view(owner).needsName).toBe(true);
      expect(view("another").needsName).toBeUndefined();
      return no(request);
    } });
    expect(asked).toBe(1);
  });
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

  function terminal() {
    for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY"), prompts: string[] = [], logs: string[] = [];
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    onTestFinished(() => { if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY; });
    const choices: string[][] = [];
    const typing = (letter: string, event: { helper?: string; harnessCheck?: string } = {}) => async (request: ApprovalRequestRecord) => {
      const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: vi.fn(() => true) }) as unknown as ChildProcess;
      const log = (line: string) => { logs.push(line); };
      const replies = letter === "ry" ? ["r", "y"] : letter === "rn" ? ["r", "n", "n"] : letter === "c" ? ["?", "c", "n"] : letter === "f" ? ["?", "f", "y"] : ["?", letter];
      const called = prompts.length, logged = logs.length;
      const helper = createNativeInteractiveApprovals({ child, workspace, entry: "unused.js", question: async () => "", log, error: log,
        answer: async (prompt, _signal, letters) => { prompts.push(prompt); choices.push([...letters]); const reply = replies.shift(); return reply && letters.includes(reply) ? reply : null; } });
      child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId: request.intentId,
        approvalRequestId: request.approvalRequestId, call: askedStep(workspace, request)!.call, ...event });
      await vi.waitFor(() => expect(logs.slice(logged).join("\n")).toMatch(/Commands are allowed for this chat|Allowed for this chat|Refused\. Recorded|Signed for /), { timeout: 20_000 });
      await helper.close();
      if (letter === "ry" || letter === "rn") {
        expect(choices[called]).toContain("r");
        expect(prompts[called + 1]).toContain("Commands without a question for this chat?");
        expect(choices[called + 1]).toEqual(["y", "n"]);
        return;
      }
      const shown = [...prompts[called]!.matchAll(/(?:^| )([a-z]) \(/g)].map(match => match[1]);
      expect([...logs.slice(logged).join(" ").matchAll(/With ([a-z]),/g)].map(match => match[1])).toEqual(shown);
      expect(choices[called]).toEqual([...shown, "?"]);
    };
    return { typing, prompts, logs, choices };
  }

  it.each([
    [{ harnessCheck: "tests" }, "a", "t"],
    [{ helper: "reader" }, "t", "f"]
  ] as const)("help explains just the available letters for %j", async (event, yes, absent) => {
    const { typing, choices } = terminal();
    await step(TEST, { person: typing("n", event) });
    expect(choices[0]).toContain(yes);
    expect(choices[0]).not.toContain(absent);
  }, 240_000);

  it("f confirms in its first sentence that the command runs without another question", async () => {
    const { typing, logs } = terminal();
    const send = Object.getOwnPropertyDescriptor(process, "send"), connected = Object.getOwnPropertyDescriptor(process, "connected");
    const raised = vi.fn();
    Object.defineProperty(process, "send", { configurable: true, value: raised });
    Object.defineProperty(process, "connected", { configurable: true, value: true });
    onTestFinished(() => {
      if (send) Object.defineProperty(process, "send", send); else Reflect.deleteProperty(process, "send");
      if (connected) Object.defineProperty(process, "connected", connected); else Reflect.deleteProperty(process, "connected");
    });
    const command = "npm run check-notes";
    const signed = () => loadVerifiedToolsConfigSnapshot(workspace).config!.tools.allowedTools.find(tool => tool.name === "bash")!.questions?.skip ?? [];
    expect(signed()).not.toContain(command);
    const first = await step({ command }, { person: typing("f"), interactive: true });
    expect(first.asked).toBe(1);
    expect(raised).toHaveBeenCalledWith(expect.objectContaining({ type: "amc/native-approval-raised" }), expect.any(Function));
    expect(ran).toHaveLength(1);
    expect(signed()).toContain(command);
    const answer = logs.find(line => line.startsWith("Signed for "));
    expect(answer?.replace(/\s+/g, " ")).toMatch(/^Signed for .+?\. The agent goes on, and from now on this command runs here without a question\.$/);
  }, 240_000);

  it("help explains opening sites for a package install", async () => {
    const { typing, choices } = terminal();
    await step({ command: "npm install" }, { person: typing("n") });
    expect(choices[0]).toContain("w");
  }, 240_000);

  it("after c the terminal explains how to change or remove the commit name and asks again", async () => {
    const git = vi.spyOn(await import("../src/toolhub/personCommit.js"), "nameFromGit").mockResolvedValue({ name: "Pat", address: "pat@example.org" });
    const { typing, choices, logs } = terminal();
    try {
      await step({ command: "git commit -m notes" }, { person: typing("c") });
      expect(choices[0]).toContain("c");
      expect(choices[2]).not.toContain("c");
      expect(logs.join(" ").replace(/\s+/g, " ")).toContain("Commits in your chats carry this name now. You change it in Settings, under “Your name in commits of an AI”. To take it back, type in another terminal window: amc settings reset code.chat-name.");
    } finally { git.mockRestore(); }
  }, 240_000);

  it.each(["here", "above"])("the page and terminal ask about git status when Git begins %s", async where => {
    mkdirSync(join(where === "above" ? root : workspace, ".git"));
    const { typing, prompts, logs, choices } = terminal();
    const views: ReturnType<typeof approvalCallField>[] = [];
    const { asked } = await step({ command: "git status" }, { person: async request => {
      views.push(approvalCallField(workspace, request, "PENDING", { isAdmin: false, roles: ["OWNER"], userId: "ada", sessionAuthSource: "LOCAL_USER" }));
      await typing("n")(request);
    } });
    expect(asked).toBe(1);
    expect(views[0]?.call).toMatchObject({ approveHere: true });
    const warning = "Git begins in a folder above this one.";
    if (where === "above") {
      expect(views[0]?.gitAbove).toBe(true);
      expect(logs.join(" ")).toContain(warning + " The commands of an AI reach only this folder, so this step would fail. To let an AI use Git here, start AMC in that folder.");
      expect.soft(views[0]).not.toHaveProperty("chatYes");
      expect.soft(prompts[0]).toContain("Allow this once?");
      expect(choices[0]).not.toContain("a");
      expect(choices[0]).not.toContain("f");
    } else {
      expect(views[0]).not.toHaveProperty("gitAbove");
      expect(logs.join(" ")).not.toContain(warning);
      expect(views[0]?.chatYes).toBe(true);
      expect(choices[0]).toContain("a");
    }
  });

  it("is given at the terminal with a, which is offered only where the step can have one, and ended with /allowed", async () => {
    const { typing, prompts, logs } = terminal();
    const { chat } = await step(TEST, { person: typing("a") });
    expect(prompts).toEqual([expect.stringContaining("a (yes, in this chat), f (always, in this folder)"), prompts[0]]);
    expect(logs.join("\n")).toContain("this same command in this folder runs without a question until this chat ends, 8 hours at most.");
    expect((await step(TEST, { chat })).asked).toBe(0);
    logs.length = 0;
    await step({ command: "git push" }, { chat, person: typing("n") });
    expect(prompts[2]).toContain("Allow this once?");
    const said: string[] = [], say = (line: string) => { said.push(line); };
    const view = { workspace, sessionId: chat, copyWaits: false, say, log: say } as unknown as ChatCommandView;
    await allowed.run("", view);
    expect(said.slice(0, 2)).toEqual(["1 step runs without a question in this chat:", "1. npm test"]);
    await expect(allowed.run("end 2", view)).rejects.toThrow("This list has 1 line.");
    await expect(allowed.run("stop", view)).rejects.toThrow("Type /allowed");
    await allowed.run("end 1", view);
    expect(said.at(-1)).toBe("AMC asks again.");
    said.length = 0;
    await allowed.run("", view);
    expect(said).toEqual(["Nothing runs without a question in this chat."]);
    expect((await step(TEST, { chat })).asked).toBe(1);
  }, 180_000);

  const call = async (method: string, path: string, userId: string | null, roles: string[], over: Partial<ApiRouteContext> = {}) => {
      let status = 0, body = "";
      const res = { headersSent: false, setHeader: () => undefined, writeHead: (code: number) => { status = code; return res; }, end: (text?: string) => { body = text ?? ""; } };
      const context = { workspace, principal: "someone", roles: new Set(roles), revalidateAuthority: () => true,
        nativeTasks: { demo: false, admissionActor: { isAdmin: false, userId } }, ...over } as unknown as ApiRouteContext;
      await handleStandingRoute(path, method, { url: path } as never, Object.defineProperty(res, "statusCode", { set: (code: number) => { status = code; }, get: () => status }) as never, context);
      return { status, body: JSON.parse(body) as { data?: { steps?: { id: string; command: string; mine: boolean }[]; ended?: boolean; signed?: boolean } } };
    };

  it.each(["first", "n", "t", "r"])("one minute ends the %s question without signing an answer", async where => {
    terminal();
    const inbox = await import("../src/approvals/approvalInbox.js");
    const { asked } = await step(TEST, { person: async request => {
      const item = inbox.getApprovalInboxItem({ workspace, agentId: "default", approvalRequestId: request.approvalRequestId });
      const now = Date.now(), lines: string[] = [], prompts: string[] = [];
      const pending = vi.spyOn(inbox, "getApprovalInboxItem").mockReturnValue({ ...item, request: { ...item.request, createdTs: now - 59_900, expiresTs: now + 100 } });
      const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: vi.fn(() => true) }) as unknown as ChildProcess;
      const log = (line: string) => { lines.push(line); };
      // Only the terminal sees the last 100 ms of a minute-long question. The agent keeps its own clock.
      const helper = createNativeInteractiveApprovals({ child, workspace, entry: "unused.js", log, error: log,
        question: async prompt => { prompts.push(prompt); return new Promise<string>(() => {}); },
        answer: async (prompt, signal, letters) => {
          prompts.push(prompt);
          if (prompts.length === 1 && where !== "first") { expect(letters).toContain(where); return where; }
          return new Promise<null>(resolve => signal.addEventListener("abort", () => resolve(null), { once: true }));
        } });
      try {
        child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId: request.intentId,
          approvalRequestId: request.approvalRequestId, call: askedStep(workspace, request)!.call });
        await vi.waitFor(() => expect(lines.join(" ")).toContain("1 minute is over"), { timeout: 5_000 });
        expect(prompts).toHaveLength(where === "first" ? 1 : 2);
        expect(prompts.at(-1)).toContain(({ first: "Allow this", n: "Why not", t: "What should", r: "Commands without a question" } as Record<string, string>)[where]);
        expect(lines.join(" ")).toContain("1 minute is over, so AMC stopped. Nothing was allowed.");
        expect(decisionsOf(request)).toEqual([]);
        expect(listStandingYes(workspace)).toEqual([]);
      } finally { pending.mockRestore(); await helper.close(); }
      return no(request);
    } });
    expect(asked).toBe(1);
  }, 120_000);

  it("r followed by n returns to the command and grants nothing", async () => {
    const { typing, logs, prompts } = terminal();
    const { last } = await step(TEST, { person: typing("rn") });
    expect(logs.join(" ")).toContain("Nothing changed.");
    expect(prompts[2]).toEqual(prompts[0]);
    expect(decisionsOf(last).map(vote => vote.decision)).toEqual(["DENY"]);
    expect(listStandingYes(workspace)).toEqual([]);
    expect(ran).toEqual([]);
  }, 120_000);

  it("r followed by y covers another command with its own signed question and answer", async () => {
    const { typing } = terminal();
    const first = await step(TEST, { person: typing("ry") });
    const [held] = standingYesNow(workspace, first.chat);
    expect(held?.record.covers).toBe("commands");
    const reply = await call("GET", "/api/v1/approvals/standing", null, ["OWNER"]);
    expect(reply.body.data?.steps).toContainEqual(expect.objectContaining({ covers: "commands", sessionId: first.chat, id: held!.record.standingId }));
    const second = await step({ command: "npm run build" }, { chat: first.chat });
    expect(second.asked).toBe(0);
    expect(second.last.approvalRequestId).not.toBe(first.last.approvalRequestId);
    expect(decisionsOf(second.last)).toMatchObject([{ decision: "APPROVE_EXECUTE", standing: { record: held!.record.standingId } }]);
    for (const request of [first.last, second.last]) {
      expect(inspectApprovalChainIntegrity({ workspace, agentId: "default", approvalRequestId: request.approvalRequestId }).valid).toBe(true);
    }
    expect(whyAgain(workspace, second.last, { ...askedStep(workspace, second.last)!, background: true })).toContain("What runs on in the background asks each time.");
    expect(ran).toHaveLength(2);
  }, 180_000);

  it.each(["NATIVE_MCP_PROMPT", "TOOL_CALL_ALLOWED", "NATIVE_WEB_EGRESS"])("a command asks again after outside text from %s", async auditType => {
    const { typing } = terminal();
    if (auditType === "NATIVE_WEB_EGRESS") {
      const list = loadVerifiedToolsConfigSnapshot(workspace).config!;
      snapshots.initToolsConfig(workspace, { ...list, tools: { ...list.tools, allowedTools: list.tools.allowedTools.map(tool =>
        tool.name === "bash" ? { ...tool, nativeSandbox: { ...tool.nativeSandbox!, afterWeb: "usual" } } : tool) } });
      const signed = loadVerifiedToolsConfigSnapshot(workspace).config!;
      expect(snapshots.findToolDefinition(signed, "bash")!.nativeSandbox?.afterWeb).toBe("usual");
    }
    const { chat, last } = await step(TEST, { person: typing("ry") });
    const pending = askedStep(workspace, last)!, rows = sessions.readNativeSessionEvents(workspace, chat);
    expect(standingYesNow(workspace, chat)).toHaveLength(1);
    const source = vi.spyOn(sessions, "readNativeSessionEvents").mockReturnValue([...rows,
      { ...rows[0]!, ts: Date.now(), event_type: "audit", meta_json: JSON.stringify({ auditType, decision: "allow", toolName: "add_note", effectiveMode: "EXECUTE" }) }]);
    try {
      expect(standingYesNow(workspace, chat)).toEqual([]);
      expect(whyAgain(workspace, last, pending)).toBe(AFTER_YES);
    } finally { source.mockRestore(); }
  }, 120_000);

  it("a key in the command description keeps a separate question", async () => {
    const { asked } = await step(TEST, { person: async request => {
      const pending = askedStep(workspace, request)!;
      const call = { toolName: "bash", arguments: { ...TEST, description: "sk-" + "a".repeat(24) } };
      expect(commandsRefusal(workspace, boundTo(request, call), { ...pending, call }, { userId: request.initiator!, authentication: "terminal" }))
        .toBe("Something in this step looks like a key, so AMC asks each time.");
      return no(request);
    } });
    expect(asked).toBe(1);
  }, 120_000);

  it("command permission belongs to the one owner in their own ordinary folder and chat", async () => {
    const { asked } = await step(TEST, { person: request => {
      const pending = askedStep(workspace, request)!, giver = { userId: request.initiator!, authentication: "terminal" as const };
      const reason = () => commandsRefusal(workspace, request, pending, giver);
      expect(reason()).toBeNull();
      expect(commandsRefusal(workspace, request, { ...pending, mayStand: false }, giver)).toBe(RULE);
      expect(commandsRefusal(workspace, { ...request, requiredApprovals: 2 }, pending, giver)).toBe(EACH_TIME);
      expect(commandsRefusal(workspace, request, pending, { ...giver, userId: "someone-else" })).toContain("chat of your own");
      backend.ready = false;
      expect(reason()).toBe(NO_FENCE);
      backend.ready = true;
      addUser({ workspace, username: "ines", password: OWNER.password, roles: ["OWNER"] });
      expect(reason()).toContain("Only the one owner");
      mkdirSync(join(workspace, "amc-control-plans", "regulated-starter"), { recursive: true });
      expect(reason()).toContain("regulated work");
      return no(request);
    } });
    expect(asked).toBe(1);
    expect(listStandingYes(workspace)).toEqual([]);
  }, 120_000);

  it.each([["npm test ../other", "This command names a place outside this folder, so AMC asks each time."],
    ["npm test && rm notes.txt", SENDS],
    ["rm notes.txt", SENDS], ["git push", SENDS]])(
    "the terminal asks separately for %s", async (command, reason) => {
      const { asked } = await step({ command }, { person: request => {
        expect(commandsRefusal(workspace, request, askedStep(workspace, request)!, { userId: request.initiator!, authentication: "terminal" })).toBe(reason);
        return no(request);
      } });
      expect(asked).toBe(1);
    }, 120_000);

  it("fits a line with several commands that AMC reads whole", async () => {
    const { asked } = await step({ command: "npm test && npm run build" }, { person: request => {
      expect(commandsRefusal(workspace, request, askedStep(workspace, request)!, { userId: request.initiator!, authentication: "terminal" })).toBeNull();
      return no(request);
    } });
    expect(asked).toBe(1);
  }, 120_000);

  it("stands in the lists of the giver and of owners only, and each of them can end it", async () => {
    const { chat } = await begin();
    const second = await step(TEST, { chat }), [record] = listStandingYes(workspace);
    const events = readNativeTaskProjection(workspace, chat, "default").events;
    expect(events.filter(event => event.kind === "tool-update").map(event => event.allowed ?? null)).toEqual([null, { by: "ada", since: Date.parse(record!.from) }]);
    expect(second.asked).toBe(0);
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

  it("the offer for a script covers commands in this chat, including later lines", async () => {
    writeFileSync(join(workspace, "check.sh"), "pwd\n");
    const { typing, choices, logs } = terminal();
    const first = await step({ command: "sh check.sh" }, { person: typing("ry") });
    expect(choices[0]).toContain("r");
    expect(choices[0]).not.toContain("f");
    expect(choices[0]).not.toContain("a");
    expect(logs.join(" ")).toContain("also as one of several in a line");
    const next = await step({ command: "pwd && sh check.sh" }, { chat: first.chat });
    expect(next.asked).toBe(0);
    expect(decisionsOf(next.last)[0]?.standing?.record).toBe(listStandingYes(workspace)[0]?.standingId);
    expect((await step({ command: "pwd && rm notes.txt" }, { chat: first.chat })).asked).toBe(1);
  }, 120_000);

  for (const covers of ["step", "small-changes", "commands"] as const) {
    it.each(["agent", "folder"])("the first question explains the end of " + covers + " under new %s rules", async kind => {
      const first = covers === "step" ? await begin() : covers === "commands" ? await step(TEST, { person: terminal().typing("ry") })
        : await use("fs.write", { path: "notes.txt", content: "some words" }, { person: request => answer(request, "small-changes") });
      const [held] = standingYesNow(workspace, first.chat);
      expect(held?.record.covers).toBe(covers);
      const asked = askedStep(workspace, first.last)!;
      const why = (id: string, sessionId = first.chat) =>
        whyAgain(workspace, { ...first.last, approvalRequestId: id }, { ...asked, sessionId });
      expect(why("original")).toBeNull();

      if (kind === "folder") {
        const rows = sessions.readNativeSessionEvents(workspace, first.chat);
        for (const [sessionId, relation] of [
          ["copy", { parentSession: { sessionId: first.chat } }],
          ["short", { auditType: "HANDOFF_NOTE_ATTACHED", parentSessionId: first.chat }]
        ] as const) {
          const source = vi.spyOn(sessions, "readNativeSessionEvents").mockImplementation((_dir, id) =>
            id === sessionId ? [{ ...rows[0]!, event_type: sessionId === "copy" ? "session/open" : "audit", meta_json: JSON.stringify(relation) }, ...rows] : rows);
          expect(why("first", sessionId)).toBe("The new chat asks again.");
          expect(why("first", sessionId)).toBe("The new chat asks again.");
          expect(why("next", sessionId)).toBeNull();
          source.mockRestore();
        }
        const { initActionPolicy, loadActionPolicy } = await import("../src/governor/actionPolicyEngine.js");
        const policy = loadActionPolicy(workspace);
        initActionPolicy(workspace, { ...policy, actions: policy.actions.map(rule =>
          rule.actionClass === "READ_ONLY" ? { ...rule, sensitive: !rule.sensitive } : rule) });
      } else {
        const { saveAgentRules } = await import("../src/governor/agentRulesSave.js");
        await saveAgentRules({ workspace, checkOwner: () => undefined, ownerId: "ada", expected: null,
          wish: { agentId: first.last.agentId, actions: {}, dailyLimits: { WRITE_LOW: 10 }, folder: null } });
      }
      expect(standingYesNow(workspace, first.chat)).toEqual([]);
      expect(whyAgain(workspace, first.last, { ...asked, mayStand: false })).toBeNull();
      expect(whyAgain(workspace, { ...first.last, agentId: "reader" }, asked)).toBeNull();
      expect(why("first")).toBe("The rules of this folder changed, so AMC asks again.");
      expect(why("first")).toBe("The rules of this folder changed, so AMC asks again.");
      expect(why("next")).toBeNull();
    }, 120_000);
  }
});

it("a signed change to the House rules asks about the same command again", async () => {
  const { initActionPolicy, loadActionPolicy } = await import("../src/governor/actionPolicyEngine.js");
  const ids: string[] = [];
  const result = await step(TEST, { person: request => {
    ids.push(request.approvalRequestId);
    if (ids.length > 1) return no(request);
    const policy = loadActionPolicy(workspace);
    initActionPolicy(workspace, { ...policy, actions: policy.actions.map(rule =>
      rule.actionClass === "READ_ONLY" ? { ...rule, sensitive: !rule.sensitive } : rule) });
  } });
  expect(result.asked).toBe(2);
  expect(new Set(ids).size).toBe(2);
  expect(ran).toHaveLength(0);
}, 60_000);

import * as snapshots from "../src/toolhub/toolhubValidators.js";
import * as sessions from "../src/session/readNativeSessionEvents.js";
import { listVerifiedUsers } from "../src/auth/authApi.js";
import { appendOpsAuditEvent } from "../src/ops/audit.js";
import { AFTER_YES } from "../src/enforce/ownChatInput.js";
import { CLOSE_NAMES_FIRST } from "../src/rules/commandQuestions.js";
import { commandsHereRefusal } from "../src/approvals/standing/commands.js";

it("the page offers command consent to the owner who began the chat", async () => {
  const { asked } = await step(TEST, { person: request => {
    const userId = listVerifiedUsers(workspace).users.find(person => person.username === OWNER.username)!.userId;
    const viewer = { isAdmin: false, roles: ["OWNER"], userId, sessionAuthSource: "LOCAL_USER" };
    const field = (id: string) => approvalCallField(workspace, { ...request, initiator: "session:LOCAL_USER:" + id }, "PENDING", viewer);
    expect(field(userId)).toMatchObject({ chatYes: true, chatCommands: true });
    expect(field("another")).not.toHaveProperty("chatCommands");
    return no(request);
  } });
  expect(asked).toBe(1);
}, 120_000);

it("the command offer requires closed secret files, a closed home and no rule that always asks", async () => {
  const { asked } = await step(TEST, { person: request => {
    const snapshot = loadVerifiedToolsConfigSnapshot(workspace), list = snapshot.config!;
    const bash = snapshots.findToolDefinition(list, "bash")!, pending = askedStep(workspace, request)!;
    const spy = vi.spyOn(snapshots, "loadVerifiedToolsConfigSnapshot");
    const giver = { authentication: "terminal" as const, userId: request.initiator! };
    const change = (patch: Partial<typeof bash>) => spy.mockReturnValue({ ...snapshot, config: { ...list, tools: { ...list.tools,
      allowedTools: list.tools.allowedTools.map(tool => tool === bash ? { ...tool, ...patch } : tool) } } });
    try {
      change({ questions: { ...bash.questions, always: ["npm test"] } });
      expect(commandsRefusal(workspace, request, pending, giver)).toBe(RULE);
      change({ nativeSandbox: { ...bash.nativeSandbox!, hiddenNames: [] } });
      expect(commandsHereRefusal(workspace, request, pending.sessionId, giver)).toBe(CLOSE_NAMES_FIRST);
      if (process.platform === "darwin") {
        const { homeReading: _reading, ...sandbox } = bash.nativeSandbox!;
        change({ nativeSandbox: sandbox });
        expect(commandsHereRefusal(workspace, request, pending.sessionId, giver)).toContain("rest of your home folder");
      }
    } finally { spy.mockRestore(); }
    return no(request);
  } });
  expect(asked).toBe(1);
}, 120_000);

it.each(["waiting", "recurring"])("a %s message sent by AMC keeps its command question", async kind => {
  const { asked } = await step(TEST, { person: request => {
    const pending = askedStep(workspace, request)!, giver = { authentication: "terminal" as const, userId: request.initiator! };
    const reason = () => commandsRefusal(workspace, request, pending, giver);
    expect(reason()).toBeNull();
    appendOpsAuditEvent({ workspace, auditType: "CHAT_MESSAGE_WENT_BY_ITSELF", ...(kind === "waiting" && { subjectId: pending.sessionId }), payload: { kind } });
    expect(reason()).toContain("Nobody pressed for this message now");
    return no(request);
  } });
  expect(asked).toBe(1);
}, 120_000);

it.each(["native-validation", "native-verify-baseline", "native-goal-check"])("the source of the check matters for command permission (%s)", async kind => {
  const { asked } = await step(TEST, { person: request => {
    const pending = askedStep(workspace, request)!, rows = sessions.readNativeSessionEvents(workspace, pending.sessionId);
    const changed = rows.map(row => {
      if (row.event_type !== "tool/call") return row;
      const call = JSON.parse(row.meta_json) as { toolCallId: string };
      return { ...row, event_type: "audit" as const, meta_json: JSON.stringify({ kind, phase: "check-start", callId: call.toolCallId }) };
    });
    const source = vi.spyOn(sessions, "readNativeSessionEvents").mockReturnValue(changed);
    try {
      const why = commandsRefusal(workspace, request, pending, { authentication: "terminal", userId: request.initiator! });
      if (kind === "native-goal-check") expect(why).toContain("Nobody pressed");
      else expect(why).toBeNull();
    } finally { source.mockRestore(); }
    return no(request);
  } });
  expect(asked).toBe(1);
}, 120_000);

function boundTo(request: ApprovalRequestRecord, call: { toolName: string; arguments: object }): ApprovalRequestRecord {
  const { authorizationIntent: _intent, ...question } = request;
  return { ...question, toolName: call.toolName, boundHashes: { ...request.boundHashes, intentHash: sha256Hex(canonicalize(call)) } };
}

it.each([
  ["a key", "Something in this step looks like a key, so AMC asks each time."],
  ["a cut off preview", "AMC cannot show this step whole, so it asks each time."],
  ["two people", EACH_TIME],
  ["regulated work", "This folder is for regulated work, so AMC asks each time."]
])("a tool of a reviewed program asks each time for %s", async (caseName, reason) => {
  const { asked } = await step(TEST, { person: request => {
    const pending = askedStep(workspace, request)!;
    const snapshot = loadVerifiedToolsConfigSnapshot(workspace), list = snapshot.config!;
    const tool = { ...snapshots.findToolDefinition(list, "bash")!, name: "add_note", requireExecTicket: false,
      actionClass: "WRITE_LOW" as const, context: { kind: "mcp" as const, server: { id: "notes", name: "notes" } } };
    const spy = vi.spyOn(snapshots, "loadVerifiedToolsConfigSnapshot").mockReturnValue({ ...snapshot,
      config: { ...list, tools: { ...list.tools, allowedTools: [...list.tools.allowedTools, tool] } } });
    const refusal = (text: string, requiredApprovals = 1) => {
      const call = { toolName: tool.name, arguments: { text } };
      return chatYesRefusal(workspace, { ...boundTo(request, call), actionClass: tool.actionClass, requiredApprovals }, { ...pending, call }, true);
    };
    try {
      expect(refusal("milk")).toBeNull();
      if (caseName === "regulated work") mkdirSync(join(workspace, "amc-control-plans", "regulated-starter"), { recursive: true });
      const words = caseName === "a key" ? "sk-" + "a".repeat(24) : caseName === "a cut off preview" ? "x".repeat(501) : "milk";
      expect(refusal(words, caseName === "two people" ? 2 : 1)).toBe(reason);
    } finally { spy.mockRestore(); }
    return no(request);
  } });
  expect(asked).toBe(1);
}, 120_000);

it("the first command of a goal comes from the person and the separate goal check asks again", async () => {
  const config = snapshots.loadToolsConfig(workspace);
  snapshots.initToolsConfig(workspace, { ...config, tools: { ...config.tools,
    afterEdits: { checks: [{ id: "tests", title: "Tests", command: "npm test", timeoutMs: 20_000 }] } } });
  const questions: { session: string; why: string | null }[] = [];
  const result = await step({ command: "npm run build" }, { firstRound: true, person: request => {
    const pending = askedStep(workspace, request)!;
    questions.push({ session: pending.sessionId, why: commandsHereRefusal(workspace, request, pending.sessionId,
      { authentication: "terminal", userId: request.initiator! }) });
    return answer(request);
  } });
  expect(questions).toHaveLength(2);
  expect(questions[0]!.session).not.toBe(result.chat);
  expect(questions[0]!.why).toBeNull();
  expect(questions[1]).toEqual({ session: result.chat, why: expect.stringContaining("Nobody pressed") });
}, 120_000);

it("explains which commands need a fresh answer in every round", () => {
  const why = (command: string) => commandAsksEachTime(workspace, { toolName: "bash", arguments: { command } });
  expect(commandAsksEachTime(workspace, { toolName: "fs.read", arguments: { path: "a" } })).toContain("can have no yes for the whole chat");
  expect(why("npm test")).toBeNull();
  expect(why('npm test "$(cat names.txt)"')).toBe(UNREAD);
  expect(why("git push")).toBe(SENDS);
  mkdirSync(join(root, ".git"));
  expect(why("git status")).toBe(GIT_ABOVE);
  backend.ready = false;
  expect(why("npm test")).toBe(NO_FENCE);
  writeFileSync(join(workspace, ".amc", "tools.yaml"), "unsigned");
  expect(why("npm test")).toBe(RULE);
});

it("/allowed names a folder rule beside a chat yes and explains their different ends", async () => {
  const list = loadVerifiedToolsConfigSnapshot(workspace).config!;
  snapshots.initToolsConfig(workspace, { ...list, tools: { ...list.tools, version: 4, allowedTools: list.tools.allowedTools.map(tool =>
    tool.name === "bash" ? { ...tool, questions: { skip: ["npm run build"] } } : tool) } });
  const lines: string[] = [], say = (words: string) => { lines.push(words); };
  const show = async (sessionId: string | null, mode = "default", tools = "workspace", words = "") => {
    lines.length = 0;
    await allowed.run(words, { workspace, sessionId, tools, own: { asking: { mode } }, say, log: say } as unknown as ChatCommandView);
    return lines.join("\n");
  };
  const rule = "The rules of this folder let these run without a question: npm run build. /rules shows and changes them.";
  const empty = "Nothing runs without a question in this chat.";
  expect(await show(null)).toBe("You allowed nothing for this chat alone.\n" + rule);
  expect(await show(null, "untrusted")).toBe(empty);
  expect(await show(null, "default", "none")).toBe(empty);
  const { chat, last } = await begin(), asked = askedStep(workspace, last)!;
  const both = await show(chat);
  expect(both).toContain("1. npm test");
  expect(both).toContain(rule);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + STANDING_YES_MS });
  expect(await show(chat)).toBe("You allowed nothing for this chat alone.\n" + rule);
  expect(whyAgain(workspace, last, asked)).toBeNull();
  vi.useRealTimers();
  expect(await show(chat, "default", "workspace", "end 1")).toBe("AMC asks again.");
  expect(await show(chat)).toBe("You allowed nothing for this chat alone.\n" + rule);
  writeFileSync(join(workspace, ".amc", "tools.yaml"), "tools: broken\n");
  expect(await show(chat)).toBe(empty);
  expect(whyAgain(workspace, last, asked)).toBeNull();
}, 120_000);
