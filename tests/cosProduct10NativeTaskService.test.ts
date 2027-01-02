import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { lockVault } from "../src/vault/vault.js";
import { physicalPathWithMissingSuffix } from "../src/utils/pathSafety.js";
import { AMCNativeClient, AMCNativeRefusedError, AMCNativeUnresponsiveError, type AMCNativeTurn } from "../src/sdk/nativeAgentClient.js";
import { nativeFailureGuidance } from "../src/agent/nativeFailureGuidance.js";
import { TRUST_LIST_NEXT_STEP } from "../src/session/startRefusal.js";
import { nativeSdkLaunch, studioPersonWaitCheck, studioTurn } from "../src/sdk/nativeSdkLaunch.js";
import { NATIVE_TASK_STEERING_FD, NATIVE_TASK_STEERING_FD_ENV } from "../src/acp/acpRuntimeContracts.js";
import { chatDefaults } from "../src/setup/nativeChatDefaults.js";
import { createNativeTaskService } from "../src/studio/nativeTaskService.js";
import { trialContext, trialReview } from "../src/studio/nativeTrial.js";
import { NativeTaskDescriptors, nativeTaskId } from "../src/studio/nativeTaskDescriptors.js";
import * as projection from "../src/studio/nativeTaskProjection.js";
import * as profile from "../src/leases/regulatedProfile.js";
import * as approvalEngine from "../src/approvals/approvalEngine.js";
import { projectNativeRunUsage } from "../src/agent/nativeRunUsage.js";
import type { NativeTaskActor, NativeTaskInputPart, NativeTaskService, NativeTaskStartRequest } from "../src/studio/nativeTaskTypes.js";
import { IMAGE_PNG_BASE64 } from "./fixtures/nativeAcpImageRuntime.js";
import { wavBytes } from "./fixtures/nativeSignedAudio.js";
import { nativeClientFixture } from "./helpers/nativeClientFixture.js";
import * as leases from "../src/studio/nativeTaskLeases.js";
import * as revocations from "../src/leases/leaseStore.js";
const { capabilities, pending, clients, client } = nativeClientFixture;
let runtimeCapabilities: Readonly<Record<string, unknown>>;
// Control-flow unit tests: only the child client and history projection are doubles.
// Actual descriptor signing/deduplication is retained. These are NOT native runtime,
// writer-resume or evidence acceptance; real signed media projection is covered separately.
const actor: NativeTaskActor = { principalId: "p10:operator", agentId: "default", demo: false };
let root: string, home: string, current: projection.NativeTaskProjection, serial = 0;
const services: NativeTaskService[] = [];
function service(overrides: NodeJS.ProcessEnv = {}, credentialsFile = join(home, "credentials.yaml")): NativeTaskService {
  const result = createNativeTaskService({ workspace: root, credentialsHome: home, credentialsFile,
    environment: { HOME: home, PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: "p10-synthetic-only",
      GEMINI_API_KEY: "p10-fake-never-sent", OPENAI_API_KEY: "p10-unrelated-never-sent", ...overrides } });
  services.push(result); return result;
}
function input(parts: NativeTaskInputPart[] = [{ type: "audio", mimeType: "audio/wav", data: wavBytes().toString("base64") },
  { type: "text", text: "private original prompt  " }, { type: "image", mimeType: "image/png", data: IMAGE_PNG_BASE64 }]): NativeTaskStartRequest {
  return { clientRequestId: randomUUID(), agentId: "default", provider: "gemini-audio", model: "fixture-model", tools: "none",
    input: { format: "amc-audio-input@1", parts } };
}
async function finish(error?: Error): Promise<void> {
  if (!error) current = { ...current, ending: "complete", endingId: `synthetic-ending-${++serial}` };
  for (const task of pending) if (!task.settled) { task.settled = true; if (error) task.reject(error); else task.resolve(); }
  await Promise.resolve(); await Promise.resolve();
}
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "p10-synthetic-only"); vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  root = mkdtempSync(join(tmpdir(), "amc-p10-service-")); home = join(root, "operator-home"); mkdirSync(home, { mode: 0o700 }); // the credentials store refuses a group/other-readable home
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  runtimeCapabilities = structuredClone(capabilities); clients.length = 0; pending.length = 0; serial = 0;
  const { requestReports: _reports, issues, ...usage } = projectNativeRunUsage([], "p10-synthetic-session");
  current = { hosts: [], plans: [], usage: { ...usage, issueCount: issues.length }, history: { status: "authenticated", backend: "sqlite", headEventHash: "a".repeat(64), eventCount: 1,
      message: "Synthetic unit-test projection, not evidence acceptance" }, storeHeadEventHash: "a".repeat(64),
    validation: { status: "not-requested", turn: null, configSha256: null, checks: [] }, validationOutputs: [], events: [], messages: new Map(), writers: new Map(),
    nextCursor: 0, firstCursor: 1, droppedEvents: 0, ending: null, endingId: null, endingTurn: null, spentUsd: null, memory: { size: null, used: null, shortened: [], long: [], placed: null }, lastCheck: undefined, closed: false, approvals: [], approvalError: null };
  vi.spyOn(projection, "readNativeTaskProjection").mockImplementation(() => current);
  vi.spyOn(AMCNativeClient, "start").mockImplementation(async () => {
    const value = client(runtimeCapabilities); clients.push(value); return value as unknown as AMCNativeClient;
  });
});
afterEach(async () => {
  try { await finish(); for (const value of services.splice(0).reverse()) await value.close(); }
  finally { vi.restoreAllMocks(); lockVault(root); rmSync(root, { recursive: true, force: true }); vi.unstubAllEnvs(); }
});
describe("P10 native task media lifecycle", () => {
  test("C20 steers only the current turn owned by this Studio user and agent", async () => {
    const s = service(), started = await s.start(actor, input());
    const request = { expectedRevision: started.revision, text: "Update the ongoing task." };
    await expect(s.steer({ ...actor, principalId: "other-user" }, started.taskId, request)).rejects.toMatchObject({ code: "NATIVE_TASK_NOT_FOUND" });
    await expect(s.steer({ ...actor, agentId: "other-agent" }, started.taskId, request)).rejects.toMatchObject({ code: "NATIVE_TASK_NOT_FOUND" });
    await expect(s.steer(actor, started.taskId, { ...request, expectedRevision: 2 })).rejects.toMatchObject({ code: "NATIVE_STALE_REVISION" });
    expect(pending[0]!.steer).not.toHaveBeenCalled();
    await expect(s.steer(actor, started.taskId, request)).resolves.toEqual({ status: "consumed", turn: 1, requestEventId: "request-1" });
    expect(pending[0]!.steer).toHaveBeenCalledExactlyOnceWith(request.text);
    const launchOptions = vi.mocked(AMCNativeClient.start).mock.calls[0]![0];
    expect(launchOptions).not.toHaveProperty("studioSteeringTaskId");
    const launch = nativeSdkLaunch(launchOptions);
    expect(launch.env[NATIVE_TASK_STEERING_FD_ENV]).toBe(String(NATIVE_TASK_STEERING_FD));
    const pipe = { once: vi.fn().mockReturnThis(), end: vi.fn() };
    const stdio = Array.from({ length: NATIVE_TASK_STEERING_FD + 1 }, (_, index) => index === NATIVE_TASK_STEERING_FD ? pipe : null);
    launch.handoff({ stdio } as unknown as ChildProcess, error => { throw error; });
    expect(pipe.end).toHaveBeenCalledExactlyOnceWith(started.taskId);
    await finish();
    await expect(s.steer(actor, started.taskId, request)).resolves.toMatchObject({ status: "not-consumed", turn: null });
    expect(pending[0]!.steer).toHaveBeenCalledTimes(1);
  });
  test("a session start refused for evidence integrity shows its code and next step on the task, never its findings", async () => {
    vi.mocked(AMCNativeClient.start).mockImplementationOnce(async () => {
      const value = client(runtimeCapabilities); clients.push(value);
      value.newSession.mockRejectedValueOnce(new AMCNativeRefusedError(-32603,
        "Workspace evidence failed verification, so AMC refused; run amc verify in the workspace to see every finding", { code: "AMC_EVIDENCE_INTEGRITY" }));
      return value as unknown as AMCNativeClient;
    });
    const started = await service().start(actor, input());
    expect(started.state).toBe("failed");
    expect(started.error).toBe(`AMC_EVIDENCE_INTEGRITY: ${nativeFailureGuidance("AMC_EVIDENCE_INTEGRITY").summary} Next: ${nativeFailureGuidance("AMC_EVIDENCE_INTEGRITY").nextAction}`);
    expect(started.error).not.toMatch(/[\\/]/);
  });
  test("a session start refused by an unusable AMC home trust list shows its code and the renewal step on the task, never a path", async () => {
    vi.mocked(AMCNativeClient.start).mockImplementationOnce(async () => {
      const value = client(runtimeCapabilities); clients.push(value);
      value.newSession.mockRejectedValueOnce(new AMCNativeRefusedError(-32603, "The AMC home trust list on this machine cannot be used (TRUST_LIST_EXPIRED), so AMC refused.",
        { code: "TRUST_LIST_EXPIRED" }));
      return value as unknown as AMCNativeClient;
    });
    const started = await service().start(actor, input());
    expect(started.state).toBe("failed");
    expect(started.error).toBe(`TRUST_LIST_EXPIRED: The AMC home trust list on this machine cannot be used, so the session did not start. Next: ${TRUST_LIST_NEXT_STEP}`);
  });
  test("C20 cancel still targets the exact turn while a steering receipt is pending", async () => {
    const s = service(), started = await s.start(actor, input());
    type Receipt = Awaited<ReturnType<AMCNativeTurn["steer"]>>;
    let resolveReceipt!: (receipt: Receipt) => void;
    const receipt = new Promise<Receipt>(resolve => { resolveReceipt = resolve; });
    pending[0]!.steer.mockReturnValueOnce(receipt);
    const result = s.steer(actor, started.taskId, { expectedRevision: started.revision, text: "Update the ongoing task." });
    expect(s.cancel(actor, started.taskId, started.revision).state).toBe("cancel-requested");
    expect(pending[0]!.cancel).toHaveBeenCalledTimes(1);
    resolveReceipt({ status: "not-consumed", turn: 1, reason: "cancelled" });
    await expect(result).resolves.toEqual({ status: "not-consumed", turn: 1, reason: "cancelled" });
  });
  test("a steer the turn has not read within the answer window answers pending, and its late failure is not the request's", async () => {
    const s = service(), started = await s.start(actor, input());
    type Receipt = Awaited<ReturnType<AMCNativeTurn["steer"]>>;
    let failReceipt!: (error: Error) => void;
    pending[0]!.steer.mockReturnValueOnce(new Promise<Receipt>((_, reject) => { failReceipt = reject; }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const result = s.steer(actor, started.taskId, { expectedRevision: started.revision, text: "Use the staging database." });
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(result).resolves.toEqual({ status: "pending", turn: null,
        reason: "The agent has not read it yet. It reads it at its next safe point, after the step it is on now (a tool call, or a wait for approval), and the conversation then shows it. If the turn ends first, it is not used." });
      failReceipt(new Error("runtime request timed out")); // a later failure stays the runtime's record; nothing rejects unhandled
      await vi.advanceTimersByTimeAsync(0);
    } finally { vi.useRealTimers(); }
    expect(pending[0]!.steer).toHaveBeenCalledExactlyOnceWith("Use the staging database.");
  });
  const stranded = (id = "apprreq_stranded", expiresTs = Date.now() + 3_600_000) => ({ approvalRequestId: id, requestDigestSha256: "b".repeat(64), toolName: "fs.write",
    actionClass: "WRITE_LOW" as const, riskTier: "high" as const, status: "PENDING" as const, required: 1, received: 0, expiresTs, rolesAllowed: ["APPROVER" as const] });
  test("a runtime the client stopped as unresponsive keeps that reason, and what was withdrawn, after its process exits and across a restart", async () => {
    const withdraw = vi.spyOn(approvalEngine, "cancelApprovalRequestForIntent").mockImplementation(() => ({}) as ReturnType<typeof approvalEngine.cancelApprovalRequestForIntent>);
    const s = service(), started = await s.start(actor, input());
    // Review M1-4: the request was raised after the last cached read; the withdrawal re-reads the store and finds it.
    current = { ...current, approvals: [stranded()] };
    await finish(new AMCNativeUnresponsiveError("person-wait", 45_000));
    await vi.waitFor(() => expect(withdraw).toHaveBeenCalledExactlyOnceWith({ workspace: expect.any(String), agentId: "default", approvalId: "apprreq_stranded" }));
    current = { ...current, approvals: [] };
    await clients[0]!.close();
    const words = "The native runtime stopped confirming its wait on a person (no notice for 45 seconds), so the client stopped it as unresponsive. "
      + "Approval request apprreq_stranded was withdrawn. Refresh status, then resume the task to continue; nothing was retried.";
    expect(s.poll(actor, started.taskId).task).toMatchObject({ state: "failed", error: words, runtimeStopsAt: null });
    expect(service().poll(actor, started.taskId).task.error).toBe(words);
  });
  test("M1-4: a crash, a refusal and an unreadable store each say exactly what was withdrawn", async () => {
    const withdraw = vi.spyOn(approvalEngine, "cancelApprovalRequestForIntent").mockImplementation(() => ({}) as ReturnType<typeof approvalEngine.cancelApprovalRequestForIntent>);
    // MUTATION: withdraw only for an unresponsive runtime (the old rule) and the crash withdraws nothing.
    const crash = service(), first = await crash.start(actor, input());
    current = { ...current, approvals: [stranded("apprreq_a"), stranded("apprreq_b")] };
    await finish(new Error("the native runtime process exited"));
    await vi.waitFor(() => expect(crash.poll(actor, first.taskId).task.error).toBe("AMC could not finish this answer. Look on the page Evidence before you send your message again. "
      + "Approval requests apprreq_a, apprreq_b were withdrawn."));
    expect(withdraw).toHaveBeenCalledTimes(2);
    current = { ...current, approvals: [] };
    const none = service(), second = await none.start(actor, input());
    await finish(new AMCNativeRefusedError(-32603, "refused", { failureCodes: ["AMC_PROMPT_HOOK_REFUSED"] }));
    await vi.waitFor(() => expect(none.poll(actor, second.taskId).task.error).toMatch(/A prompt hook in this workspace refused the prompt.* No approval request was left pending\.$/));
    const unread = service(), third = await unread.start(actor, input());
    current = { ...current, approvalError: "Pending approval records could not be authenticated; use the signed approval inbox before deciding." };
    await finish(new AMCNativeUnresponsiveError("work", 120_000));
    await vi.waitFor(() => expect(unread.poll(actor, third.taskId).task.error).toContain("The session's approval requests could not be read, so none was withdrawn; check the signed approval inbox."));
  });
  test("M1-1: Studio's client pauses only for a pending request of this task's own session, with the expiry the notice claims", async () => {
    // MUTATION: make sessionWaitJustified return true and the invented approval is admitted.
    const s = service();
    await s.start(actor, input());
    const check = studioPersonWaitCheck(vi.mocked(AMCNativeClient.start).mock.calls[0]![0])!;
    const expiresTs = Date.now() + 3_600_000, wait = { kind: "approval" as const, approvalRequestId: "apprreq_live", expiresTs };
    current = { ...current, approvals: [stranded("apprreq_live", expiresTs)] };
    expect(check("p10-synthetic-session", wait)).toBe(true);
    expect(check("another-session", wait)).toBe(false);
    expect(check("p10-synthetic-session", { ...wait, approvalRequestId: "invented-not-in-any-store" })).toBe(false);
    expect(check("p10-synthetic-session", { ...wait, expiresTs: expiresTs + 3_600_000 })).toBe(false);
    vi.mocked(projection.readNativeTaskProjection).mockImplementationOnce(() => { throw new Error("history moved"); });
    expect(check("p10-synthetic-session", wait)).toBe(false);
  });
  test("M1-4: a lifetime stop withdraws what is still pending after the runtime is gone, and says only that", async () => {
    const withdrawn: string[] = [];
    vi.spyOn(approvalEngine, "cancelApprovalRequestForIntent").mockImplementation(({ approvalId }) => {
      withdrawn.push(approvalId); current = { ...current, approvals: current.approvals.filter(a => a.approvalRequestId !== approvalId) };
      return {} as ReturnType<typeof approvalEngine.cancelApprovalRequestForIntent>;
    });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const s = service(), started = await s.start(actor, input());
      pending[0]!.cancel.mockImplementation(() => { current = { ...current, ending: "interrupted", endingId: `synthetic-ending-${++serial}` }; pending[0]!.settled = true; pending[0]!.resolve(); });
      current = { ...current, approvals: [stranded()] };
      await vi.advanceTimersByTimeAsync(180 * 60_000);
      await vi.waitFor(() => expect(s.poll(actor, started.taskId).task.error).toBe("AMC ends the program behind a chat after 3 hours, so the answer that was being written was stopped. "
        + "Approval request apprreq_stranded was withdrawn. Send a message to go on. The action is asked for again."));
      expect(withdrawn).toEqual(["apprreq_stranded"]);
    } finally { vi.useRealTimers(); }
  });
  test("M1-4: a lifetime stop that needs the forced close still withdraws, from a fresh read, and says what it withdrew", async () => {
    const withdrawn: string[] = [];
    vi.spyOn(approvalEngine, "cancelApprovalRequestForIntent").mockImplementation(({ approvalId }) => {
      withdrawn.push(approvalId); current = { ...current, approvals: current.approvals.filter(a => a.approvalRequestId !== approvalId) };
      return {} as ReturnType<typeof approvalEngine.cancelApprovalRequestForIntent>;
    });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const s = service(), started = await s.start(actor, input());
      // The runtime ignores the cancel; only closing the client ends the turn, as the real client does.
      const close = clients[0]!.close;
      clients[0]!.close = vi.fn(async () => { if (!pending[0]!.settled) { pending[0]!.settled = true; pending[0]!.reject(new Error("native client closed")); } await close(); });
      current = { ...current, approvals: [stranded()] };
      await vi.advanceTimersByTimeAsync(180 * 60_000);
      await vi.waitFor(() => expect(s.poll(actor, started.taskId).task.error).toBe("The native writer did not release cleanly. Inspect signed evidence before attempting recovery. "
        + "Approval request apprreq_stranded was withdrawn."), { timeout: 15_000 });
      expect(withdrawn).toEqual(["apprreq_stranded"]);
    } finally { vi.useRealTimers(); }
  }, 30_000);
  test("setup names each unmet workspace-tool condition instead of one generic sentence", async () => {
    writeFileSync(join(root, ".amc", "budgets.yaml.sig"), "not a signature");
    const config = await service().configuration(actor);
    expect(config.scope.ready).toBe(false);
    expect(config.scope.message).toContain("Workspace tools are unavailable: ");
    expect(config.scope.message).toContain("the budgets signature does not verify");
  });
  test("a folder this machine never trusted is refused at start with the reason and the command, before any runtime starts", async () => {
    vi.stubEnv("AMC_HOME", mkdtempSync(join(tmpdir(), "amc-p10-clone-home-"))); // the same workspace, read as a clone
    const refused = await service().start(actor, input());
    expect(refused.state).toBe("failed");
    expect(refused.error).toContain("This machine has not trusted this workspace's configuration before.");
    expect(refused.error).toContain("`amc trust workspace`");
    expect(refused.execution).toMatchObject({ phases: { admission: "refused" } });
    expect(AMCNativeClient.start).not.toHaveBeenCalled();
    // The operator's consent at Studio start reaches the runtime, which records it; Studio does not refuse it first.
    const consented = await service({ AMC_TRUST_WORKSPACE: "1" }).start(actor, input());
    expect(consented.state).toBe("running");
    expect(vi.mocked(AMCNativeClient.start).mock.calls[0]![0].env?.AMC_TRUST_WORKSPACE).toBe("1");
  });
  test("moving the keys leaves the operator's trust home and provider allowlist unchanged", async () => {
    const keys = join(root, "private-keys");
    mkdirSync(keys, { mode: 0o700 });
    const file = join(keys, "credentials.yaml");
    await service({ AMC_TRUST_WORKSPACE: "1", AMC_HOME: join(root, "lower-priority") }, file).start(actor, input());
    const launch = vi.mocked(AMCNativeClient.start).mock.calls[0]![0];
    expect(launch.credentialsHome).toBe(home);
    expect(launch.credentialsFile).toBe(file);
    expect(launch.env?.AMC_HOME).toBe(home);
    expect(launch.env?.AMC_CREDENTIALS_FILE).toBe(file);
    expect(launch.env?.OPENAI_API_KEY).toBeUndefined();
  });

  test.each(["legacy", "parent AMC_HOME", "service AMC_HOME", "same authority", "explicit checkpoint"])(
    "pins the operator checkpoint root across the Studio child credential override: %s", async source => {
      const operator = process.env.HOME!;
      const dedicated = join(operator, "dedicated"), amcHome = join(operator, "amc-owner"), serviceHome = join(operator, "service-home");
      vi.stubEnv("AMC_HOME", source === "legacy" ? undefined : amcHome);
      vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", undefined);
      const override = source === "explicit checkpoint" ? { AMC_CONTROL_CHECKPOINT_DIR: dedicated, AMC_HOME: home }
        : source === "service AMC_HOME" ? { AMC_HOME: serviceHome } : source === "same authority" ? { AMC_HOME: home } : {};
      const expected = source === "explicit checkpoint" ? dedicated
        : join(source === "legacy" ? join(operator, ".amc") : source === "service AMC_HOME" ? serviceHome : source === "same authority" ? home : amcHome, "control-checkpoints");
      // Another AMC home reads this workspace as a clone: the operator's consent at Studio start lets the task start.
      await service({ ...override, AMC_TRUST_WORKSPACE: "1" }).start(actor, input());
      const env = vi.mocked(AMCNativeClient.start).mock.calls[0]![0].env;
      expect(physicalPathWithMissingSuffix(env?.AMC_CONTROL_CHECKPOINT_DIR ?? join(env!.AMC_HOME!, "control-checkpoints"))).toBe(physicalPathWithMissingSuffix(expected));
      if (source === "same authority") expect(env?.AMC_CONTROL_CHECKPOINT_DIR).toBeUndefined();
      expect(env?.AMC_HOME).toBe(home);
      expect(env?.OPENAI_API_KEY).toBeUndefined();
    },
  );
  test("pins a relative Studio checkpoint override before changing the child cwd", async () => {
    const home = process.env.HOME!, dedicated = join(home, "service-checkpoints"), relativeHome = relative(process.cwd(), home);
    await service({ HOME: relativeHome, USERPROFILE: relativeHome, AMC_CONTROL_CHECKPOINT_DIR: relative(process.cwd(), dedicated) }).start(actor, input());
    const env = vi.mocked(AMCNativeClient.start).mock.calls[0]![0].env;
    expect(isAbsolute(env!.AMC_CONTROL_CHECKPOINT_DIR!)).toBe(true);
    expect(physicalPathWithMissingSuffix(env!.AMC_CONTROL_CHECKPOINT_DIR!)).toBe(physicalPathWithMissingSuffix(dedicated));
    expect(env?.HOME).toBe(home);
    expect(env?.USERPROFILE).toBe(home);
  });
  test("a workspace containing the parent's HOME still refuses the task before any child starts", async () => {
    vi.stubEnv("HOME", root);
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", undefined);
    await expect(service().start(actor, input())).rejects.toMatchObject({
      code: "NATIVE_RESIDENCY_REFUSED", detail: { detail: "control_checkpoint_root_in_workspace" },
    });
    expect(AMCNativeClient.start).not.toHaveBeenCalled();
  });
  test("admission snapshots before await, dispatches audio once, and stores only the signed identity hash", async () => {
    const s = service(), parts: NativeTaskInputPart[] = [{ type: "audio", mimeType: "audio/wav", data: wavBytes().toString("base64") },
      { type: "text", text: "private original prompt  " }, { type: "image", mimeType: "image/png", data: IMAGE_PNG_BASE64 }];
    const request = input(parts), retry = structuredClone(request);
    const starting = s.start(actor, request); parts.splice(0);
    const task = await starting;
    expect(task.state).toBe("running"); expect(clients).toHaveLength(1);
    expect(clients[0]!.session.prompt).not.toHaveBeenCalled(); expect(clients[0]!.session.promptParts).not.toHaveBeenCalled();
    expect(clients[0]!.session.promptAudioParts.mock.calls[0]![0].map(part => part.type)).toEqual(["audio", "text", "image"]);
    expect(AMCNativeClient.start).toHaveBeenCalledWith(expect.objectContaining({ provider: "gemini-audio", credential: "GEMINI_API_KEY", credentialsMode: "operator-only",
      env: expect.objectContaining({ GEMINI_API_KEY: "p10-fake-never-sent" }) }));
    const env = vi.mocked(AMCNativeClient.start).mock.calls[0]![0].env;
    expect(env?.OPENAI_API_KEY).toBeUndefined();
    const descriptor = readFileSync(join(root, ".amc", "studio-native-tasks", `${task.taskId}.json`), "utf8");
    expect(descriptor).not.toContain(IMAGE_PNG_BASE64); expect(descriptor).not.toContain(wavBytes().toString("base64"));
    expect(descriptor).not.toContain("private original prompt"); expect(descriptor).not.toContain("p10-fake-never-sent");
    expect((await s.start(actor, retry)).revision).toBe(1); expect(clients[0]!.session.promptAudioParts).toHaveBeenCalledTimes(1);
    await finish(); expect(s.poll(actor, task.taskId).task.state).toBe("idle");
  });
  test("lost follow-up acknowledgements survive release and observer restart without replay", async () => {
    const s = service(), request = input(), first = await s.start(actor, request); await finish();
    const followup = { clientRequestId: randomUUID(), expectedRevision: 1, input: request.input! };
    await s.turn(actor, first.taskId, followup); await finish();
    await s.release(actor, first.taskId, 2);
    const observer = service(), retained = new NativeTaskDescriptors(root).read(first.taskId)!;
    expect((await observer.turn(actor, first.taskId, followup)).revision).toBe(2);
    expect((await observer.start(actor, request)).revision).toBe(2);
    expect(clients).toHaveLength(1); expect(clients[0]!.session.promptAudioParts).toHaveBeenCalledTimes(2);
    const changed = { ...followup, input: { ...followup.input, parts: [...followup.input.parts].reverse() } };
    await expect(observer.turn(actor, first.taskId, changed)).rejects.toMatchObject({ code: "NATIVE_REQUEST_CONFLICT" });
    expect(new NativeTaskDescriptors(root).read(first.taskId)).toEqual(retained);
    const resumed = await observer.resume(actor, first.taskId, 2);
    expect(resumed.sessionId).toBe(first.sessionId); expect(clients).toHaveLength(2);
    expect(clients[1]!.resumeSession).toHaveBeenCalledWith(first.sessionId, { withoutHistory: true });
    expect(clients[1]!.newSession).not.toHaveBeenCalled(); expect(clients[1]!.session.promptAudioParts).not.toHaveBeenCalled();
  });
  test("startup cancellation prevents original attachments reaching any prompt API", async () => {
    const s = service(), request = input();
    const starting = s.start(actor, request);
    s.cancel(actor, nativeTaskId(actor.principalId, request.clientRequestId), 1);
    const task = await starting;
    expect(task.state).not.toBe("running");
    for (const value of clients) {
      expect(value.session.prompt).not.toHaveBeenCalled(); expect(value.session.promptParts).not.toHaveBeenCalled(); expect(value.session.promptAudioParts).not.toHaveBeenCalled();
    }
    await s.start(actor, request); expect(AMCNativeClient.start).not.toHaveBeenCalled();
  });
  test("running cancellation is a request, not a signed completion or replay grant", async () => {
    const s = service(), request = input(), task = await s.start(actor, request);
    expect(s.cancel(actor, task.taskId, 1).state).toBe("cancel-requested"); expect(pending[0]!.cancel).toHaveBeenCalledTimes(1);
    expect(new NativeTaskDescriptors(root).read(task.taskId)?.pendingTurn).toBe(true);
    await s.start(actor, request); expect(clients[0]!.session.promptAudioParts).toHaveBeenCalledTimes(1);
    await finish(new Error("synthetic lost acknowledgement"));
    expect(s.poll(actor, task.taskId).task.state).toBe("failed");
    expect(new NativeTaskDescriptors(root).read(task.taskId)?.pendingTurn).toBe(true);
    await s.release(actor, task.taskId, 1);
    await s.resume(actor, task.taskId, 1);
    expect(clients[1]!.session.promptAudioParts).not.toHaveBeenCalled();
  });
  test("rejects unsupported media before signing an admission, and rechecks negotiation before a new turn", async () => {
    const s = service(), request = input();
    await expect(s.start(actor, { ...request, provider: "gemini" })).rejects.toMatchObject({ code: "NATIVE_INPUT_UNSUPPORTED" });
    expect(new NativeTaskDescriptors(root).list()).toEqual([]); expect(AMCNativeClient.start).not.toHaveBeenCalled();
    const task = await s.start(actor, request); await finish();
    clients[0]!.capabilities = { promptCapabilities: { audio: true, image: true } };
    const before = new NativeTaskDescriptors(root).read(task.taskId);
    await expect(s.turn(actor, task.taskId, { clientRequestId: randomUUID(), expectedRevision: 1, input: request.input! }))
      .rejects.toMatchObject({ code: "NATIVE_INPUT_NOT_NEGOTIATED" });
    expect(new NativeTaskDescriptors(root).read(task.taskId)).toEqual(before);
    expect(clients[0]!.session.promptAudioParts).toHaveBeenCalledTimes(1);
  });
  test("failed initial negotiation creates no session or provider prompt", async () => {
    runtimeCapabilities = { promptCapabilities: { audio: true, image: true } };
    const task = await service().start(actor, input());
    expect(task.state).toBe("failed"); expect(task.sessionId).toBeNull();
    expect(clients[0]!.newSession).not.toHaveBeenCalled(); expect(clients[0]!.session.promptAudioParts).not.toHaveBeenCalled();
    expect(task.history.status).toBe("not-started"); expect(task.verification).toBe("not-verified");
  });
  test("history authentication failure clears prior media, approval and validation views", async () => {
    const s = service(), task = await s.start(actor, input()); await finish();
    vi.mocked(projection.readNativeTaskProjection).mockImplementation(() => { throw new Error("synthetic source mismatch"); });
    await s.release(actor, task.taskId, 1);
    const poll = s.poll(actor, task.taskId);
    expect(poll).toMatchObject({ events: [], truncated: true, task: { history: { status: "unavailable", headEventHash: null },
      approvals: [], validationOutputs: [], verification: "not-verified", canResume: false } });
    await expect(s.resume(actor, task.taskId, 1)).rejects.toMatchObject({ code: "NATIVE_EVIDENCE_UNAVAILABLE" });
    expect(clients).toHaveLength(1);
  });
  test("discovery offers explicit Gemini versions but demo remains text-only stub", async () => {
    const s = service(), options = await s.configuration(actor);
    expect(options.providers.find(provider => provider.id === "gemini-audio")).toMatchObject({ credential: { ref: "GEMINI_API_KEY", configured: true },
      input: { formats: ["text", "amc-image-input@2", "amc-audio-input@1"], audioMimeTypes: ["audio/wav"], modelSupport: "not-probed" } });
    expect(options.providers.find(provider => provider.id === "gemini")?.input?.audioMimeTypes).toEqual([]);
    // The providers the CLI/ACP already route are offered here with honest credential and model semantics; none is probed.
    expect(options.providers.find(provider => provider.id === "deepseek")).toMatchObject({ local: false, model: "required",
      credential: { ref: "DEEPSEEK_API_KEY" }, input: expect.objectContaining({ formats: ["text", "amc-image-input@2"], audioMimeTypes: [] }) });
    expect(options.providers.find(provider => provider.id === "ollama")).toMatchObject({ local: true, model: "required", credential: null,
      input: expect.objectContaining({ formats: ["text", "amc-image-input@2"], audioMimeTypes: [] }) });
    expect(options.providers.find(provider => provider.id === "stub")).toMatchObject({ local: true, model: "fixed", credential: null });
    const demo = { ...actor, demo: true };
    expect((await s.configuration(demo)).providers).toEqual([expect.objectContaining({ id: "stub", input: expect.objectContaining({ formats: ["text"] }) })]);
    await expect(s.start(demo, input())).rejects.toMatchObject({ code: "NATIVE_SCOPE_REFUSED" });
    expect(AMCNativeClient.start).not.toHaveBeenCalled();
  });

  // Opus fix: Studio offers ollama with no credential reference, then refused every ollama task for lacking a configured
  // one. Mutation: restore `!offered?.credential?.configured` → the ollama start fails before the client.
  test("a local model server starts without a credential reference; an unset reference still refuses its provider", async () => {
    const s = service(), text = (provider: NativeTaskStartRequest["provider"]): NativeTaskStartRequest =>
      ({ clientRequestId: randomUUID(), agentId: "default", provider, model: "local-model", tools: "none", prompt: "hello" });
    const ollama = await s.start(actor, text("ollama"));
    expect(ollama.state).not.toBe("failed");
    expect(vi.mocked(AMCNativeClient.start).mock.calls.at(-1)?.[0]).toMatchObject({ provider: "ollama", model: "local-model" });
    expect(vi.mocked(AMCNativeClient.start).mock.calls.at(-1)?.[0]).not.toHaveProperty("credential");
    const calls = vi.mocked(AMCNativeClient.start).mock.calls.length;
    const anthropic = await s.start(actor, text("anthropic"));
    expect(anthropic).toMatchObject({ state: "failed", error: "AMC has no key for this AI company. Add the key, then try again." });
    expect(vi.mocked(AMCNativeClient.start).mock.calls).toHaveLength(calls);
  });

  test.each(["gpt-4o-mini", "gpt-5.5"])("%s accepts up to 64,000 tokens per answer", async model => {
    const s = service();
    const ask = (maxTokens: number): NativeTaskStartRequest => ({ clientRequestId: randomUUID(), agentId: "default", provider: "openai", model, tools: "none", prompt: "hello", maxTokens });
    await expect(s.start(actor, ask(64_001))).rejects.toMatchObject({ code: "NATIVE_INPUT_INVALID" });
    expect((await s.start(actor, ask(64_000))).maxTokens).toBe(64_000);
  });
  test("a chat works for an hour and defaults to the terminal token limit for the same model", async () => {
    const s = service();
    const ask = (provider: NativeTaskStartRequest["provider"], extra: { model?: string } = {}): NativeTaskStartRequest =>
      ({ clientRequestId: randomUUID(), agentId: "default", provider, tools: "none", prompt: "hello", ...extra });
    expect((await s.configuration(actor)).limits).toMatchObject({ maxSteps: 256, steps: 128, maxTokens: 64_000, turnTimeoutMs: 3_600_000, lifetimeMs: 10_800_000 });
    for (const [provider, model] of [["openai", "gpt-4o-mini"], ["openai", "a-model-the-catalog-does-not-know"], ["stub", undefined]] as const) {
      const task = await s.start(actor, ask(provider, model === undefined ? {} : { model }));
      expect(task).toMatchObject({ state: "running", maxTokens: Number(chatDefaults(root, provider, model ?? null).maxTokens) });
      expect(new NativeTaskDescriptors(root).read(task.taskId)?.maxTokens).toBe(task.maxTokens);
      const options = vi.mocked(AMCNativeClient.start).mock.calls.at(-1)![0];
      expect(options.maxTokens).toBe(task.maxTokens);
      // An hour is for the answer alone. A start or a release that hangs is still given up after two.
      expect(options.timeoutMs).toBe(120_000);
      expect(studioTurn(options).turnTimeoutMs).toBe(3_600_000);
    }
  });
  test("a chat goes on after 100 messages, and its record keeps the first and the newest ones", async () => {
    const s = service(), { taskId } = await s.start(actor, input());
    const say = (expectedRevision: number) => s.turn(actor, taskId, { clientRequestId: randomUUID(), expectedRevision, prompt: "Go on." });
    const answered = async () => { await finish(); await vi.waitFor(() => { expect(s.poll(actor, taskId).task.state).toBe("idle"); }); };
    await answered();
    for (let message = 2; message <= 103; message += 1) { expect((await say(message - 1)).revision).toBe(message); await answered(); }
    expect(s.poll(actor, taskId).task).toMatchObject({ state: "idle", revision: 103 });
    expect(new NativeTaskDescriptors(root).read(taskId)!.submissions.map(one => one.revision)).toEqual([1, ...Array.from({ length: 49 }, (_, index) => 55 + index)]);
  }, 60_000);
  test("a reviewed example keeps its one step, 1,024 tokens and two minutes", async () => {
    const who: NativeTaskActor = { principalId: "session:LOCAL_USER:test", agentId: "default", demo: false }, s = service();
    const request = { clientRequestId: randomUUID(), agentId: "default", provider: "stub", tools: "none", prompt: "Fictional input", maxSteps: 1, maxTokens: 1024 } as const;
    const { contextDigest } = trialContext(root, who.agentId, "stub");
    const bind = (changed: { maxTokens?: number } = {}) => ({ assertCurrent: vi.fn(), binding: trialReview(who, { ...request, ...changed }, { contextDigest,
      projectId: `a4p_${"a".repeat(32)}`, headDigest: "3".repeat(64), headSeq: 2, answersDigest: "1".repeat(64), packDigest: null, connection: "sample" }) });
    await expect(s.start(who, { ...request, maxTokens: 2048 }, bind({ maxTokens: 2048 }))).rejects.toMatchObject({ code: "NATIVE_REVIEW_CHANGED" });
    expect(await s.start(who, request, bind())).toMatchObject({ state: "running", maxSteps: 1, maxTokens: 1024 });
    const options = vi.mocked(AMCNativeClient.start).mock.calls.at(-1)![0];
    expect(options).toMatchObject({ maxSteps: 1, maxTokens: 1024, timeoutMs: 120_000 });
    expect(studioTurn(options)).toEqual({ turnTimeoutMs: 120_000 }); // and it is not shown word by word
  });
});

describe("live words of a chat", () => {
  /** What the chat's process says while the AI writes: a piece of the answer, and that this request to the AI is over. */
  const notice = (said: { text: string } | { end: { truncated: boolean } }, sessionId = "p10-synthetic-session"): void => {
    studioTurn(vi.mocked(AMCNativeClient.start).mock.calls.at(-1)![0]).onLiveText!({ sessionId, headerEventId: "request-1", ...said });
  };
  const say = (text: string): void => { notice({ text }); }, said = (): void => { notice({ end: { truncated: false } }); };
  /** An open page: the events it was told, with the chat's state at that moment. */
  function page(s: NativeTaskService, taskId: string, who = actor) {
    const told: unknown[] = [], closed = vi.fn();
    const read = () => { for (const { event, data } of stream.read()) told.push([event, data, s.poll(actor, taskId).task.state]); };
    const stream = s.live(who, taskId, { changed: read, close: closed });
    read();
    return { told, closed, stream };
  }
  test("reach its open pages, and `end` comes when the answer stands in the record", async () => {
    const s = service(), { taskId } = await s.start(actor, input()), { told } = page(s, taskId);
    say("Two "); notice({ text: "words of an agent's helper" }, "another-session"); say("words."); said();
    await finish();
    await vi.waitFor(() => expect(told).toHaveLength(4));
    expect(told).toEqual([["words", { turn: 1, from: 0, text: "" }, "running"], ["words", { turn: 1, from: 0, text: "Two " }, "running"],
      ["words", { turn: 1, from: 4, text: "words." }, "running"], ["end", { turn: 1, matches: true }, "idle"]]);
    expect(page(s, taskId).told).toEqual([["idle", {}, "idle"]]);
    await s.turn(actor, taskId, { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Go on." });
    say("More.");
    expect(told.at(-1)).toEqual(["words", { turn: 2, from: 0, text: "More." }, "running"]);
  });
  test("end for an answer that failed or never went out, too, and then they claim nothing", async () => {
    const s = service(), { taskId } = await s.start(actor, input()), { told } = page(s, taskId);
    say("It broke");
    await finish(new Error("the native runtime process exited"));
    await vi.waitFor(() => expect(told.at(-1)).toEqual(["end", { turn: 1, matches: false }, "failed"]));

    const second = service(), next = await second.start(actor, input()), other = page(second, next.taskId);
    await finish(); await vi.waitFor(() => expect(other.told.at(-1)).toEqual(["end", { turn: 1, matches: true }, "idle"]));
    clients.at(-1)!.session.prompt.mockImplementationOnce(() => { throw new Error("the pipe is gone"); });
    await second.turn(actor, next.taskId, { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Go on." });
    expect(other.told.at(-1)).toEqual(["end", { turn: 2, matches: false }, "releasing"]);
  });
  test("are for the chat's own person and agent, and end when Studio closes", async () => {
    const s = service(), { taskId } = await s.start(actor, input()), { closed } = page(s, taskId), reader = { changed: () => {}, close: () => {} };
    for (const who of [{ ...actor, principalId: "other-user" }, { ...actor, agentId: "other-agent" }]) {
      expect(() => s.live(who, taskId, reader)).toThrow(expect.objectContaining({ code: "NATIVE_TASK_NOT_FOUND" }));
    }
    await finish();
    await s.close();
    expect(closed).toHaveBeenCalledOnce();
  });
});

test("a name that another Studio gives does not stop an answer, and the next message keeps it", async () => {
  const s = service(), started = await s.start(actor, input()), other = service();
  expect(started.title).toBe("New chat"); // this fixture's process records nothing
  other.title(actor, started.taskId, { title: "Garden" });
  expect(s.poll(actor, started.taskId).task).toMatchObject({ title: "Garden", state: "running", revision: 1 });
  await finish();
  await vi.waitFor(() => expect(s.poll(actor, started.taskId).task.state).toBe("idle"));
  await s.turn(actor, started.taskId, { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Go on." });
  expect(s.list(actor)).toMatchObject([{ title: "Garden", state: "running", revision: 2 }]);
});

describe("a chat goes on without a button", () => {
  const MINUTE = 60_000;
  const text = (prompt = "Hello."): NativeTaskStartRequest => ({ clientRequestId: randomUUID(), agentId: "default", provider: "stub", tools: "none", prompt });
  const say = (s: NativeTaskService, id: string, expectedRevision: number) =>
    s.turn(actor, id, { clientRequestId: randomUUID(), expectedRevision, prompt: "Go on." });
  const state = (s: NativeTaskService, id: string) => s.poll(actor, id).task.state;
  const answered = async (s: NativeTaskService, id: string) => { await finish(); await vi.waitFor(() => { expect(state(s, id)).toBe("idle"); }); };
  async function chat(s: NativeTaskService): Promise<string> {
    const { taskId } = await s.start(actor, text());
    await answered(s, taskId); return taskId;
  }

  test.each(["writer", "process", "both"])("a stop names what needs cleanup until the next stop (%s)", async fault => {
    const s = service(), id = await chat(s), child = clients[0]!;
    const writer = "The native writer did not release cleanly. Inspect signed evidence before attempting recovery.";
    const program = "Native process cleanup did not complete cleanly.";
    if (fault !== "process") child.session.release.mockRejectedValueOnce(new Error("writer"));
    if (fault !== "writer") child.close.mockRejectedValueOnce(new Error("program"));
    const stopped = await s.release(actor, id, 1);
    expect(stopped.cleanup).toEqual(fault === "both" ? [writer, program] : [fault === "writer" ? writer : program]);
    expect(stopped.error).toBe(fault === "writer" ? writer : program);
    expect((await s.release(actor, id, 1)).cleanup).toBeUndefined();
  });
  test.each([false, true])("a permission stays visible until recovery (lifetime stop %s)", async lifetime => {
    const original = leases.nativeTaskLeases;
    vi.spyOn(leases, "nativeTaskLeases").mockImplementationOnce((...args) => ({
      ...original(...args), runtimeLease(entry) { entry.leaseId = "lease_fixture"; return null; }
    }));
    const revoke = vi.spyOn(revocations, "revokeLease").mockImplementationOnce(() => { throw new Error("offline"); });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const s = service(), { taskId } = await s.start(actor, input());
      if (lifetime) {
        pending[0]!.cancel.mockImplementation(() => finish());
        await vi.advanceTimersByTimeAsync(180 * MINUTE);
        await vi.waitFor(() => expect(state(s, taskId)).toBe("released"));
      } else { await answered(s, taskId); await s.release(actor, taskId, 1); }
      const stopped = s.poll(actor, taskId).task;
      expect(stopped.cleanup).toEqual([expect.stringMatching(/^The task's temporary permission could not be revoked/)]);
      if (lifetime) expect(stopped.error).toContain("AMC ends the program behind a chat after 3 hours");
      else expect(stopped.error).toBe(stopped.cleanup![0]);
      const resumed = await s.resume(actor, taskId, 1);
      expect(resumed.state).toBe("idle");
      expect(resumed.cleanup).toBeUndefined();
      expect(revoke).toHaveBeenCalledTimes(2); expect(revocations.revokedLeaseIdSet(root).has("lease_fixture")).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  test("after a release, after an answer that failed and after AMC was restarted", async () => {
    const s = service(), id = await chat(s);
    await s.release(actor, id, 1);
    expect(state(s, id)).toBe("released");
    const message = { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Go on." };
    expect(await s.turn(actor, id, message)).toMatchObject({ state: "running", revision: 2, error: null });
    expect(clients).toHaveLength(2);
    expect(clients[1]!.resumeSession).toHaveBeenCalledExactlyOnceWith("p10-synthetic-session", { withoutHistory: true });
    expect(clients[1]!.session.prompt).toHaveBeenCalledExactlyOnceWith("Go on.");

    await finish(new Error("the native runtime process exited"));
    await vi.waitFor(() => { expect(state(s, id)).toBe("failed"); });
    expect(await say(s, id, 2)).toMatchObject({ state: "running", revision: 3 });
    expect(clients).toHaveLength(3); expect(clients[1]!.close).toHaveBeenCalled();
    await answered(s, id);

    await s.close();
    const restarted = service();
    expect(state(restarted, id)).toBe("released");
    expect(await say(restarted, id, 3)).toMatchObject({ state: "running", revision: 4 });
    expect(clients).toHaveLength(4);
  });
  test("a message that was sent already starts nothing", async () => {
    const s = service(), id = await chat(s), message = { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Go on." };
    await s.turn(actor, id, message); await answered(s, id); await s.release(actor, id, 2);
    expect(await s.turn(actor, id, message)).toMatchObject({ state: "released", revision: 2 });
    expect(clients).toHaveLength(1);
  });
  test("a command keeps its chat past the idle limit up to the lifetime of its program", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const s = service(), id = await chat(s);
      const background = vi.spyOn(await import("../src/sdk/nativeSdkLaunch.js"), "chatBackground").mockResolvedValue({ stopped: false,
        commands: [{ id: "job", command: "test", state: "runs", startedAt: 1, endedAt: null, ended: null, output: "", cut: false }] });
      await vi.advanceTimersByTimeAsync(16 * MINUTE);
      expect(background).toHaveBeenCalled();
      expect(state(s, id)).toBe("idle");
      await vi.advanceTimersByTimeAsync(165 * MINUTE);
      expect(state(s, id)).toBe("released");
    } finally { vi.useRealTimers(); }
  });
  test("after it was idle too long, also when its new start takes longer than the next look for idle chats", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const s = service(), id = await chat(s);
      await vi.advanceTimersByTimeAsync(16 * MINUTE);
      expect(state(s, id)).toBe("released");
      let started!: () => void;
      vi.mocked(AMCNativeClient.start).mockImplementationOnce(async () => {
        const value = client(runtimeCapabilities); clients.push(value);
        value.resumeSession.mockImplementationOnce(async () => { await new Promise<void>(done => { started = done; }); return value.session; });
        return value as unknown as AMCNativeClient;
      });
      const sent = say(s, id, 1);
      await vi.waitFor(() => { expect(clients[1]?.resumeSession).toHaveBeenCalled(); });
      await vi.advanceTimersByTimeAsync(25_000);
      started();
      expect(await sent).toMatchObject({ state: "running", revision: 2 });
    } finally { vi.useRealTimers(); }
  });
  test("with a new process when the old one has less time left than an answer may take", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const s = service(), id = await chat(s);
      for (let revision = 1; revision <= 8; revision += 1) { await vi.advanceTimersByTimeAsync(14 * MINUTE); await say(s, id, revision); await answered(s, id); }
      expect(clients).toHaveLength(1); // 112 minutes old: 68 are left
      await vi.advanceTimersByTimeAsync(9 * MINUTE);
      expect(await say(s, id, 9)).toMatchObject({ state: "running", revision: 10, runtimeStopsAt: expect.any(Number) });
      expect(clients).toHaveLength(2); expect(clients[0]!.session.release).toHaveBeenCalledOnce();
      expect(s.poll(actor, id).task.runtimeStopsAt! - Date.now()).toBeGreaterThan(170 * MINUTE);
    } finally { vi.useRealTimers(); }
  });
  test("an answer that worked for its whole time says how long that was, also under a signed plan with a shorter pass", async () => {
    const worked = async (s: NativeTaskService) => {
      const { taskId, runtimeStopsAt } = await s.start(actor, text()), options = vi.mocked(AMCNativeClient.start).mock.lastCall![0];
      const { turnTimeoutMs, cancelOnWorkLimit } = studioTurn(options);
      cancelOnWorkLimit!();
      const { state, error } = s.poll(actor, taskId).task;
      return { state, error, turnTimeoutMs, life: Math.round((runtimeStopsAt! - Date.now()) / MINUTE) };
    };
    const words = (time: string) => `The answer worked for ${time}, so AMC stopped it. What was written stays. Send a message to go on.`;
    expect(await worked(service())).toEqual({ state: "cancel-requested", error: words("60 minutes"), turnTimeoutMs: 60 * MINUTE, life: 180 });
    vi.spyOn(profile, "regulatedLeaseProfile").mockReturnValue({ regulated: false, maxLeaseTtlMs: 60 * MINUTE, verified: true });
    const s = service();
    expect((await s.configuration(actor)).limits).toMatchObject({ turnTimeoutMs: 20 * MINUTE, lifetimeMs: 60 * MINUTE });
    expect(await worked(s)).toEqual({ state: "cancel-requested", error: words("20 minutes"), turnTimeoutMs: 20 * MINUTE, life: 60 });
  });
  test("once for two pages that write at the same time, and the second is told what happens", async () => {
    const s = service(), id = await chat(s);
    await s.release(actor, id, 1);
    const both = await Promise.allSettled([say(s, id, 1), say(s, id, 1)]);
    expect(both[0]).toMatchObject({ status: "fulfilled", value: { revision: 2 } });
    expect(both[1]).toMatchObject({ status: "rejected", reason: { code: "NATIVE_TURN_BUSY", statusCode: 409,
      message: "This chat is just starting. Wait a moment, then send your message again." } });
    expect(clients).toHaveLength(2);
    await expect(say(s, id, 2)).rejects.toMatchObject({ code: "NATIVE_TURN_BUSY",
      message: "The last answer is not finished yet. Wait for it, or stop it, then send your message again." });
  });
  test("not when it is closed, has a newer message or is full, and then nothing is started", async () => {
    const s = service(), id = await chat(s);
    await s.release(actor, id, 1);
    await expect(say(s, id, 2)).rejects.toMatchObject({ code: "NATIVE_STALE_REVISION" });
    await expect(s.turn(actor, id, { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "x".repeat(262_145) })).rejects.toMatchObject({ code: "NATIVE_INPUT_TOO_LARGE" });
    const open = await chat(s);
    current = { ...current, closed: true };
    expect((await s.verify(actor, open, 1)).state).toBe("closed");
    await expect(say(s, open, 1)).rejects.toMatchObject({ code: "NATIVE_TASK_CLOSED", statusCode: 409,
      message: "This chat is closed, so it takes no more messages. Start a new chat to go on." });
    expect(clients).toHaveLength(2);
  });
  test("and says why when it cannot start again, what to do, and that nothing was sent", async () => {
    const s = service(), id = await chat(s);
    await s.release(actor, id, 1);
    const refuse = (error: Error) => vi.mocked(AMCNativeClient.start).mockImplementationOnce(async () => {
      const value = client(runtimeCapabilities); clients.push(value); value.resumeSession.mockRejectedValueOnce(error);
      return value as unknown as AMCNativeClient;
    });
    for (const [reason, why] of [
      ["LIVE_WRITER", "It is open in another AMC window or in a terminal. Close it there, then try again."],
      ["CONFIGURATION_MISMATCH", "The instructions, tools or settings of this agent have changed since the chat began, and a chat keeps the ones it began with. Start a new chat to go on."],
      ["TAMPERED", "Its record does not check out. In a terminal, amc session check shows what is wrong and what you can do."],
      ["A_REASON_NOBODY_KNOWS", "AMC could not start the program behind it. Try again, or start a new chat."]
    ] as const) {
      refuse(new AMCNativeRefusedError(-32602, "verified session resume was refused", { reason }));
      await expect(say(s, id, 1)).rejects.toMatchObject({ code: "NATIVE_RESUME_REFUSED", statusCode: 409,
        message: `This chat could not start again. ${why} Your message was not sent.` });
      expect(s.poll(actor, id).task).toMatchObject({ state: "failed", revision: 1, canResume: true, error: `This chat could not start again. ${why}` });
    }
    vi.mocked(projection.readNativeTaskProjection).mockImplementation(() => { throw new Error("broken evidence"); });
    await expect(say(s, id, 1)).rejects.toMatchObject({ code: "NATIVE_EVIDENCE_UNAVAILABLE", statusCode: 409,
      message: "AMC could not check the record of this chat, so it did not go on with it. In a terminal, amc session check shows what is wrong and what you can do." });
    vi.mocked(projection.readNativeTaskProjection).mockImplementation(() => current);
    expect(await say(s, id, 1)).toMatchObject({ state: "running", revision: 2 });
  });
  test("and gives way to a fifth chat when it was idle longest, never while it writes", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const s = service(), ids: string[] = [];
      const states = () => ids.map(id => state(s, id));
      for (let count = 0; count < 4; count += 1) { ids.push(await chat(s)); await vi.advanceTimersByTimeAsync(MINUTE); }
      await say(s, ids[0]!, 1); await answered(s, ids[0]!); await vi.advanceTimersByTimeAsync(MINUTE);
      ids.push((await s.start(actor, text())).taskId); // the second chat waits longest now
      expect(states()).toEqual(["idle", "released", "idle", "idle", "running"]);
      expect(await say(s, ids[1]!, 1)).toMatchObject({ state: "running", revision: 2 }); // it takes the place of the third
      expect(states()).toEqual(["idle", "running", "released", "idle", "running"]);
      await say(s, ids[0]!, 2); await say(s, ids[3]!, 1);
      expect(states()).toEqual(["running", "running", "released", "running", "running"]);
      const refused = { code: "NATIVE_CAPACITY", statusCode: 429,
        message: "Four chats are busy, and AMC runs four at a time. Wait until one is finished, or stop one, then try again." };
      await expect(s.start(actor, text())).rejects.toMatchObject(refused);
      await expect(say(s, ids[2]!, 1)).rejects.toMatchObject(refused);
      expect(states()).toEqual(["running", "running", "released", "running", "running"]);
      expect(new NativeTaskDescriptors(root).list()).toHaveLength(5);
      await finish(); await vi.waitFor(() => { expect(states()).toEqual(["idle", "idle", "released", "idle", "idle"]); });
      const again = text(), before = (await s.start(actor, again)).taskId, running = clients.length;
      await s.start(actor, again); // the same request once more takes no place
      expect(clients).toHaveLength(running); expect(state(s, before)).toBe("running");
      expect(states().filter(value => value === "idle")).toHaveLength(3);
    } finally { vi.useRealTimers(); }
  });

  test("a stop owns the whole wake, including the read and a late program", async () => {
    const s = service(), id = await chat(s);
    await s.release(actor, id, 1);
    const reading = say(s, id, 1);
    const released = s.release(actor, id, 1);
    await expect(reading).rejects.toMatchObject({ statusCode: 409 });
    expect(await released).toMatchObject({ state: "released", error: null });
    expect(clients).toHaveLength(1);
    const late = client(runtimeCapabilities);
    let ready!: () => void;
    const started = new Promise<void>(resolve => { ready = resolve; });
    let go!: () => void;
    const wait = new Promise<void>(resolve => { go = resolve; });
    vi.mocked(AMCNativeClient.start).mockImplementationOnce(async () => {
      ready(); await wait; return late as unknown as AMCNativeClient;
    });
    const resume = s.resume(actor, id, 1);
    await started;
    s.cancel(actor, id, 1);
    go();
    expect(await resume).toMatchObject({ state: "released", error: null });
    expect(late.processClosed).toBe(true);
  });

  test("six stopped wakes never leave a program behind", async () => {
    const s = service(), ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await chat(s));
    const live = () => clients.filter(c => !c.processClosed).length;
    for (let i = 0; i < 6; i++) {
      const id = ids.find(key => state(s, key) === "released")!;
      const first = say(s, id, 1);
      s.cancel(actor, id, 1);
      const results = await Promise.allSettled([first, say(s, id, 1)]);
      expect(results.map(r => r.status)).toEqual(["rejected", "rejected"]);
      await vi.waitFor(() => expect(s.poll(actor, id).task).toMatchObject({ state: "released", error: null }));
      expect(live()).toBeLessThanOrEqual(4);
      await s.resume(actor, id, 1);
      expect(live()).toBeLessThanOrEqual(4);
    }
    for (const id of ids) await s.release(actor, id, 1);
    expect(live()).toBe(0);
  });

  test("refusals keep every idle chat and the oldest of my own gives way first", async () => {
    const s = service(), other = { ...actor, principalId: "other" };
    expect((await s.configuration(actor)).limits.maxMessages).toBe(1_000);
    const foreign = await s.start(other, text());
    await finish();
    await vi.waitFor(() => expect(s.poll(other, foreign.taskId).task.state).toBe("idle"));
    const mine = [await chat(s), await chat(s), await chat(s)];
    const states = () => [s.poll(other, foreign.taskId).task.state, ...mine.map(id => state(s, id))];
    for (const request of [{ ...text(), tools: "workspace" as const, toolsDigest: "a".repeat(64) },
      { ...text(), agentId: "other" }, { ...text(), provider: "anthropic" as const, model: "fixture" }]) {
      await s.start(actor, request).catch(() => undefined);
      expect(states()).toEqual(Array(4).fill("idle"));
    }
    await expect(say(s, mine[0]!, 2)).rejects.toMatchObject({ statusCode: 409 });
    expect(states()).toEqual(Array(4).fill("idle"));
    await chat(s);
    expect(states()).toEqual(["idle", "released", "idle", "idle"]);
  });

  test("two new chats at once take two places", async () => {
    const s = service(), ids: string[] = [];
    for (let count = 0; count < 4; count += 1) ids.push(await chat(s));
    const both = await Promise.all([s.start(actor, text()), s.start(actor, text())]);
    expect(both.map(task => task.state)).toEqual(["running", "running"]);
    expect(ids.map(id => state(s, id))).toEqual(["released", "released", "idle", "idle"]);
  });
});

test("stopping an answer keeps the signed permission for small changes until the person ends it", async () => {
  const { cliInitiator } = await import("../src/approvals/approvalEngine.js");
  const { giveSmallChangesAhead, standingYesNow, endYesForChat } = await import("../src/approvals/standing/grant.js");
  const { applyStarterProfile } = await import("../src/setup/starterProfiles.js");
  const { seedChat } = await import("./helpers/recordedChat.js");
  applyStarterProfile(root, "coding", { username: "owner", password: "a-password-of-this-test" });
  const s = service(), task = await s.start(actor, input()), sessionId = task.sessionId!;
  seedChat(root, sessionId, "First", "Done");
  expect(sessionId).toBeTruthy();
  const record = await giveSmallChangesAhead(root, { agentId: "default", sessionId },
    { userId: cliInitiator(), username: cliInitiator(), authentication: "terminal", roles: ["OWNER"] });
  expect(s.cancel(actor, task.taskId, task.revision).state).toBe("cancel-requested");
  await finish();
  expect(standingYesNow(root, sessionId).map(row => row.record.standingId)).toEqual([record.standingId]);
  expect(await endYesForChat(root, record, cliInitiator())).toBe(true);
  expect(standingYesNow(root, sessionId)).toEqual([]);
});
