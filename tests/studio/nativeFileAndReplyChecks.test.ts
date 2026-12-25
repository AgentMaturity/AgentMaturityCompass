import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { fileReview } from "../../src/attest/fileCheck.js";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { observedWork, renderWork, reportedInputs } from "../../src/outcomes/observedWork.js";
import type { SessionEventHistory } from "../../src/session/sessionEventHistory.js";
import { loadNativeValidationConfiguration } from "../../src/setup/nativeValidationConfig.js";
import { reserveFiles } from "../../src/studio/nativeFileCheck.js";
import { createNativeTaskService } from "../../src/studio/nativeTaskService.js";
import { NativeTaskDescriptors } from "../../src/studio/nativeTaskDescriptors.js";
import { finishReplyCheck, reserveTrialCheck } from "../../src/studio/nativeReplyCheck.js";
import { queueTerminal, taskQueue, type QueueHead } from "../../src/studio/taskQueueStore.js";
import { trialChecksDigest, trialContext, trialReview } from "../../src/studio/nativeTrial.js";
import { loadTrustContext } from "../../src/trust/trustContext.js";
import type { EvidenceEvent, OutcomeEvent } from "../../src/types.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { validationOperatorFixture } from "../helpers/nativeValidationOperator.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
// For a test that waits for a task to end. That wait alone may take 90 seconds.
const WAITING_MS = 300_000;

// Source modules resolve their child entry points beside src. Run the same built
// children as Studio, including the checker's exact read permission.
vi.mock("node:child_process", async importOriginal => {
  const child = await importOriginal<typeof import("node:child_process")>();
  return {
    ...child,
    spawn(command: string, args: string[], options: import("node:child_process").SpawnOptions) {
      if (command === process.execPath && args[0] === resolve("src/amc.js"))
        return child.spawn(command, [resolve("dist/amc.js"), ...args.slice(1)], options);
      return child.spawn(command, args, options);
    },
    fork(file: string | URL, args: string[], options: import("node:child_process").ForkOptions) {
      if (file !== resolve("src/reply-checker.cjs")) return child.fork(file, args, options);
      const built = resolve("dist/reply-checker.cjs");
      return child.fork(built, args, { ...options, cwd: resolve("dist"),
        execArgv: options.execArgv?.map(arg => arg.replace(file, built)) });
    }
  };
});

afterEach(() => vi.unstubAllEnvs());

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "studio-checks-")));
  const workspace = join(root, "workspace"), home = join(root, "operator");
  mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(home, "credentials.yaml"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_DETACHED_TASKS", "1");
  vi.stubEnv("AMC_UNSAFE_UNCONFINED_SHELL", undefined);
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  vi.stubEnv("AMC_NO_SIGN", "0");
  const operator = validationOperatorFixture(workspace, "success", true);
  pinWorkspaceMonitor(workspace);
  const { owner } = initUsersConfig({ workspace, username: "fixture-owner", password: randomUUID() });
  const actor = { principalId: "session:LOCAL_USER:" + owner.userId, agentId: "default", demo: false };
  const service = createNativeTaskService({ workspace, validationConfig: operator.checks });
  function report(agentId = "default", change = (event: EvidenceEvent): EvidenceEvent => event) {
    const ledger = openLedger(workspace);
    try { return observedWork(ledger, agentId, ledger.getAllEvents().map(change)); }
    finally { ledger.close(); }
  }
  return { workspace, actor, service, operator, report, async close() {
    await service.close();
    lockVault(workspace);
    rmSync(root, { recursive: true, force: true });
  } };
}

test("the signed file verdict links to the single governed read and counts only as sample work", async () => {
  const f = setup();
  try {
    const { service, actor, operator } = f;
    const start = await service.start(actor, { agentId: actor.agentId, clientRequestId: randomUUID(),
      provider: "stub", tools: "workspace", toolsDigest: operator.toolsDigest, prompt: "Review the fictional receipt.",
      detached: true, maxSteps: 3, maxTokens: 128, validation: { configSha256: operator.sha256, checkIds: ["public"] } });
    expect(start.completion?.status).not.toBe("checks-passed");
    const inspect = () => service.poll(actor, start.taskId).task;
    const decided = new Set<string>();
    await expect.poll(() => {
      const current = inspect();
      for (const approval of current.approvals) {
        if (decided.has(approval.approvalRequestId)) continue;
        expect(approval.toolName).toBe("fs.read");
        for (const userId of ["sample-reviewer-one", "sample-reviewer-two"]) {
          decideApprovalForIntent({ workspace: f.workspace, agentId: actor.agentId, approvalId: approval.approvalRequestId,
            decision: "APPROVED", mode: "EXECUTE", reviewerAuthentication: "authenticated",
            reason: "Automated receipt check.", username: userId, userId, userRoles: ["APPROVER"] });
        }
        decided.add(approval.approvalRequestId);
      }
      return queueTerminal(current.queue!.state);
    }, { timeout: 90_000, interval: 400 }).toBe(true);
    const task = inspect();
    expect(task.queue?.state, task.queue?.reason ?? task.error ?? "file check").toBe("VERIFIED");
    expect(task.queue?.verdict).toMatchObject({ role: "verifier", scope: "file-digests", status: "passed", count: 1 });
    const work = f.report();
    expect(work).toMatchObject({ status: "checked", sample: { passed: 1, didNotPass: 0 }, model: { passed: 0, didNotPass: 0 },
      actions: [{ state: "completed", trust: "OBSERVED" }], actionCounts: { completed: 1 },
      verdicts: [{ eventId: task.queue!.eventId, scope: "file-digests", source: "sample" }] });
    const read = work.actions[0]!.eventId;
    expect(work.verdicts[0]!.actionEventIds).toEqual([read]);
    expect(renderWork({ observedWork: work }).join("\n")).toContain("Linked read `" + read + "`");
    expect(f.report("other").status).toBe("none");
    // A verdict that is no longer the head of its task is not counted as zero checks.
    expect(f.report("default", event => event.id === task.queue!.eventId ? { ...event, id: randomUUID() } : event))
      .toEqual({ status: "unavailable", model: null, sample: null, verdicts: [], actions: [], actionCounts: null });
  } finally { await f.close(); }
}, WAITING_MS);

test("a file checker is reserved only for a first attempt with exact file checks and never signs without its session", async () => {
  const f = setup();
  try {
    await f.service.close();
    const { workspace, actor, operator } = f;
    const queue = taskQueue(workspace);
    const queued = queue.accept(actor.principalId, { agentId: actor.agentId, clientRequestId: randomUUID(), provider: "stub", tools: "workspace",
      toolsDigest: operator.toolsDigest, prompt: "Review the fictional receipt.", detached: true,
      validation: { configSha256: operator.sha256, checkIds: ["public"] } });
    const claim = queue.advance(queued, "CLAIMED");
    const reserve = (head: QueueHead, config = operator.checks) => reserveFiles(workspace, loadTrustContext(), config, head);
    const choose = (validation: QueueHead["admission"]["input"]["validation"]): QueueHead =>
      ({ ...claim, admission: { ...claim.admission, input: { ...claim.admission.input, validation } } });
    expect(await reserve({ ...claim, attempt: 2 })).toBeNull();
    expect(await reserve({ ...claim, sessionId: randomUUID() })).toBeNull();
    expect(await reserve(choose(undefined))).toBeNull();
    // One program among the checks: nobody can confirm that from recorded digests alone.
    const mixed = join(workspace, "mixed-checks.json");
    writeFileSync(mixed, JSON.stringify({ schemaVersion: 1, checks: [
      { id: "public", title: "Exact receipt", command: operator.command, timeoutMs: 15_000 },
      { id: "program", title: "Program", command: "true", timeoutMs: 15_000 }] }));
    const configSha256 = loadNativeValidationConfiguration(mixed).sha256;
    expect(await reserve(choose({ configSha256, checkIds: ["public", "program"] }), mixed)).toBeNull();
    await expect(reserve(claim, mixed)).rejects.toThrow("changed from its pinned digest");

    const checker = await reserve(claim);
    if (!checker) throw new Error("Expected a reserved checker");
    try {
      expect(checker.setup.reviewDigest).toBe(fileReview(claim.taskId, claim.acceptedId, claim.claimId, claim.admission.input.validation));
      const running = { ...claim, verifier: checker.setup, sessionId: randomUUID() };
      const refused = "The signed file evidence is unavailable or changed.";
      for (const head of [claim, { ...running, sessionId: null }, { ...running, claimId: randomUUID() },
        { ...running, verifier: { ...checker.setup, issuedAt: checker.setup.issuedAt + 1 } }])
        await expect(checker.finish(head, loadTrustContext())).rejects.toThrow(refused);
      await expect(checker.finish(running, loadTrustContext())).rejects.toThrow();
    } finally { checker.close(); }
    expect(f.report()).toMatchObject({ status: "none", verdicts: [] });
  } finally { await f.close(); }
}, LOADED_MS);

test("a failed reply rule survives repeated manifest reads without counting twice or crediting another agent", async () => {
  const f = setup();
  try {
    const { actor, workspace, service } = f;
    const input = { clientRequestId: randomUUID(), agentId: actor.agentId, provider: "stub" as const, tools: "none" as const,
      prompt: "Draft a fictional receipt.", maxSteps: 1, maxTokens: 1024 };
    const checks = { exact: "Unrelated fixed wording." };
    const binding = trialReview(actor, input, { connection: "sample", headSeq: 1, headDigest: sha256Hex("head"),
      answersDigest: sha256Hex("answers"), packDigest: null, projectId: "a4p_" + randomUUID().replaceAll("-", ""),
      checksDigest: trialChecksDigest(checks), contextDigest: trialContext(workspace, actor.agentId, "stub").contextDigest });
    const launch = { checks, binding, assertCurrent() {} };
    const { taskId } = await service.start(actor, input, launch);
    const task = () => service.poll(actor, taskId).task;
    await expect.poll(() => task().state, { timeout: 90_000, interval: 500 }).toBe("closed");
    const read = () => service.trialManifest!(actor, taskId, task().sessionId!, binding.projectId);
    const first = await read();
    expect(first).toMatchObject({ replyCheck: { status: "did-not-pass" }, replyRulesSha256: binding.checksDigest });
    expect((await read()).manifest).toEqual(first.manifest);
    expect(f.report()).toMatchObject({ status: "checked", sample: { passed: 0, didNotPass: 1 },
      verdicts: [{ source: "sample", scope: "reply-text", status: "did-not-pass", actionEventIds: [] }] });
    expect(f.report("other").verdicts).toEqual([]);
    expect(f.report("default", event => ({ ...event, ...(event.session_id.startsWith("reply-check-result-") && { payload_sha256: "0".repeat(64) }) })))
      .toMatchObject({ status: "unavailable", model: null, sample: null, verdicts: [] });
    const descriptor = new NativeTaskDescriptors(workspace).read(taskId)!;
    const reserve = (signal: AbortSignal, rules = checks) =>
      reserveTrialCheck(workspace, descriptor, loadTrustContext(), { ...launch, checks: rules }, signal);
    await expect(reserve(AbortSignal.abort())).rejects.toMatchObject({ code: "NATIVE_CHECK_BUSY", statusCode: 409 });
    await expect(reserve(new AbortController().signal, { exact: "Changed" })).rejects.toMatchObject({ code: "NATIVE_CHECK_UNAVAILABLE", statusCode: 409 });

    // Each review gets one checker, once. Stopping the task ends it, and nothing is signed for it afterwards.
    const trust = loadTrustContext();
    const other = (name: string) => ({ ...descriptor, trial: { ...descriptor.trial!, reviewDigest: sha256Hex(name) } });
    const stop = new AbortController(), again = other("second review");
    await reserveTrialCheck(workspace, again, trust, launch, stop.signal);
    await expect(reserveTrialCheck(workspace, again, trust, launch, new AbortController().signal)).rejects.toMatchObject({ code: "NATIVE_CHECK_BUSY" });
    stop.abort();
    const sign = vi.fn(async () => first.manifest);
    await finishReplyCheck(workspace, again, first, { workspace } as SessionEventHistory, trust, sign);
    expect(sign).not.toHaveBeenCalled();
    await expect(reserveTrialCheck(workspace, again, trust, launch, new AbortController().signal)).rejects.toMatchObject({ code: "NATIVE_CHECK_UNAVAILABLE" });
    const assertCurrent = vi.fn(() => { throw new Error("The project changed."); });
    await expect(reserveTrialCheck(workspace, other("third review"), trust, { ...launch, assertCurrent }, new AbortController().signal))
      .rejects.toMatchObject({ code: "NATIVE_CHECK_UNAVAILABLE", message: expect.stringContaining("The model did not run.") });
    const unchecked = { ...descriptor, trial: { ...descriptor.trial!, checksDigest: undefined } };
    assertCurrent.mockClear();
    await reserveTrialCheck(workspace, unchecked, trust, { ...launch, assertCurrent }, new AbortController().signal);
    expect(assertCurrent).not.toHaveBeenCalled();
  } finally { await f.close(); }
}, WAITING_MS);

test("manual values remain self-reported and cannot add Markdown to a report", () => {
  const event: OutcomeEvent = { outcome_event_id: "one", ts: 1, agent_id: "default", work_order_id: null, category: "Economic",
    metric_id: "cost\n[per_unit]", value: "4", unit: null, trust_tier: "OBSERVED", source: "manual", meta_json: "{}",
    prev_event_hash: "", event_hash: "", signature: "", receipt_id: "", receipt: "", payload_sha256: "" };
  const inputs = reportedInputs([event, { ...event, outcome_event_id: "two", source: "toolhub" }]);
  expect(inputs).toEqual([{ eventId: "one", metricId: event.metric_id, source: "manual", trust: "SELF_REPORTED" }]);
  expect(renderWork({})).toEqual([]);
  const lines = renderWork({ reportedInputs: inputs, observedWork: { status: "none", model: { passed: 0, didNotPass: 0 },
    sample: { passed: 0, didNotPass: 0 }, actions: [], actionCounts: {}, verdicts: [] } });
  expect(lines).toContain("- cost &#91;per&#95;unit&#93; · manual · SELF_REPORTED · record `one`");
});
