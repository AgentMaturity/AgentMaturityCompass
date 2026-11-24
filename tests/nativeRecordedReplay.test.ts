import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { replayNativeSession } from "../src/agent/nativeRecordedReplay.js";
import type { ToolCallOutcome } from "../src/agent/toolSeam.js";
import { hookRunRow } from "../src/extensions/nativeCommandHookEvidence.js";
import { recordHarnessRecord } from "../src/harness/harnessEvidence.js";
import { bodyFromChunks, type HttpTransport } from "../src/llm/adapter/transport.js";
import { loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { resolveSpillPath } from "../src/session/spill/spillStore.js";
import { extractSpillRef } from "../src/session/spill/spillTypes.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";
import { LOOP_MODEL, LOOP_PROVIDER, loopHarness, ok, recordingRetryRuntime, StubToolSeam, textStep, toolStepMulti } from "./helpers/agentLoopHarness.js";

const workspaces: string[] = [];
afterEach(() => {
  for (const path of workspaces.splice(0)) rmSync(path, { recursive: true, force: true });
});

async function fixture(withHarness = true, changeRequest = false) {
  const target = mkdtempSync(join(tmpdir(), "amc-replay-target-"));
  workspaces.push(target);
  initWorkspaceWithoutActionPolicy({ workspacePath: target, agentId: "default" });
  const canary = join(target, "tool-ran");
  const names = ["bash", "fs.write", "mcp__project__write", "subagent.spawn"];
  const tools = new StubToolSeam(Object.fromEntries(names.map(name => [name, async () => {
    if (phase === "replay") writeFileSync(canary, name);
    return ok("recorded tool output");
  }])));
  let phase = "record";
  const run = loopHarness({ tools, scripts: [toolStepMulti(names.map((name, i) => ({
    name, id: `call-${i}`, args: JSON.stringify({ text: "secret-value" })
  }))), textStep("done")] });
  workspaces.push(run.dir);
  if (changeRequest) {
    const write = run.session.recordRequestHeader.bind(run.session);
    vi.spyOn(run.session, "recordRequestHeader").mockImplementationOnce(header =>
      write({ ...header, requestBytes: Buffer.concat([Buffer.from(header.requestBytes), Buffer.from(" ")]) }));
  }
  if (withHarness) recordHarnessRecord(run.session, {
    route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 256 } }, sources: []
  });
  run.driver.followup("exercise the tools");
  await run.driver.whenIdle();
  run.finish();
  phase = "replay";
  const history = loadSessionEventHistory({ workspace: run.dir, sessionId: run.sessionId, requireSealed: true });
  const options = { workspace: run.dir, sessionId: run.sessionId, replayWorkspace: target,
    expectedMonitorFingerprint: history.verification.trustRoot.monitorFingerprint! };
  return { canary, history, options };
}

function scriptedFixture(options: Parameters<typeof loopHarness>[0]) {
  const target = mkdtempSync(join(tmpdir(), "amc-replay-target-"));
  workspaces.push(target);
  initWorkspaceWithoutActionPolicy({ workspacePath: target, agentId: "default" });
  const run = loopHarness(options);
  workspaces.push(run.dir);
  recordHarnessRecord(run.session, { route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 256 } }, sources: [] });
  const input = () => {
    const history = loadSessionEventHistory({ workspace: run.dir, sessionId: run.sessionId });
    return { workspace: run.dir, sessionId: run.sessionId, replayWorkspace: target,
      expectedMonitorFingerprint: history.verification.trustRoot.monitorFingerprint! };
  };
  return { run, input };
}

function expectTargetEmpty(workspace: string): void {
  const ledger = openLedger(workspace, { readonly: true });
  try { expect(ledger.getAllSessions().some(session => session.binary_path === "recorded-replay")).toBe(false); }
  finally { ledger.close(); }
}

async function decisionFixture(callId = "call-0", answerCall = true, badHook = false) {
  const tools = new StubToolSeam({ bash: async (): Promise<ToolCallOutcome> => {
    run.session.recordApproval({ phase: "request", approvalId: "ap-1", toolCallId: callId, question: "Run bash?",
      toolName: "bash", actionClass: "EXEC" });
    if (answerCall) run.session.recordApproval({ phase: "answer", approvalId: "ap-1", answer: "allow", answeredBy: "person" });
    const hook = hookRunRow("PreToolUse", "a".repeat(64), {
      handler: { event: "PreToolUse", matcher: "bash", argv: ["/usr/bin/true"], index: 1, timeoutMs: 1000, acceptTruncatedInput: false },
      decision: badHook ? "allow" : "abstain", ignored: [], exitCode: 0, terminatedBy: null, durationMs: 1
    }, { sessionId: run.sessionId, toolName: "bash", callId: "call-0", preApproval: false });
    run.session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(hook), meta: hook });
    return ok("recorded tool output");
  }, delegate: async () => ok("recorded delegate result"), ask_user: async (): Promise<ToolCallOutcome> => {
    const answer = { schemaVersion: "2026-10-07", auditType: "NATIVE_ASK_USER", decision: "allow", tool: "ask_user", callId: "call-2",
      sessionId: run.sessionId, questionId: "q_recorded", questionSha256: "b".repeat(64), answerSha256: "c".repeat(64), questionCount: 1 };
    run.session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(answer), meta: answer });
    return ok("recorded human answer");
  } });
  const { run, input } = scriptedFixture({ tools, scripts: [toolStepMulti([
    { name: "bash", id: "call-0", args: "{}" }, { name: "delegate", id: "call-1", args: "{}" },
    { name: "ask_user", id: "call-2", args: "{}" }
  ]), textStep("done")] });
  run.driver.followup("exercise recorded decisions");
  await run.driver.whenIdle();
  run.finish();
  return input();
}

describe("native replay", () => {
  it("reruns every request and call without mounting the original tools", async () => {
    const { canary, history, options } = await fixture();
    const fetch = vi.fn(() => { throw new Error("Replay reached network transport"); });
    vi.stubGlobal("fetch", fetch);
    let replay;
    try { replay = await replayNativeSession(options); } finally { vi.unstubAllGlobals(); }
    expect(fetch).not.toHaveBeenCalled();
    expect(replay).toMatchObject({ result: "reproduced", requests: 2, calls: 4, sourceHead: history.headEventHash });
    expect(existsSync(canary)).toBe(false);
    expect(loadSessionEventHistory({ workspace: options.workspace, sessionId: options.sessionId }).headEventHash)
      .toBe(history.headEventHash);
    const child = loadSessionEventHistory({ workspace: options.replayWorkspace, sessionId: replay.sessionId, requireSealed: true });
    expect(child.events.filter(row => row.event_type === "request/header")).toHaveLength(2);
    expect(child.events.filter(row => row.event_type === "tool/result")).toHaveLength(4);
    expect(await verifyAgentRun(options.replayWorkspace, replay.sessionId))
      .toMatchObject({ integrityOk: true, replay });
  });

  it("refuses a changed source row before writing a replay", async () => {
    const { options } = await fixture();
    const ledger = openLedger(options.workspace);
    try {
      ledger.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence");
      ledger.db.prepare("UPDATE evidence_events SET writer_sig = 'edited' WHERE id = (SELECT id FROM evidence_events WHERE session_id = ? AND event_type = 'tool/call' LIMIT 1)")
        .run(options.sessionId);
    } finally { ledger.close(); }
    await expect(replayNativeSession(options)).rejects.toThrow(/verification/i);
    const target = openLedger(options.replayWorkspace, { readonly: true });
    try { expect(target.getAllSessions().some(session => session.binary_path === "recorded-replay")).toBe(false); }
    finally { target.close(); }
  });

  it("refuses source overlap and linked replay state before opening a child session", async () => {
    const { history, options } = await fixture();
    await expect(replayNativeSession({ ...options, replayWorkspace: options.workspace })).rejects.toThrow("must be disjoint");
    symlinkSync(options.workspace, join(options.replayWorkspace, ".amc", "outside"), "dir");
    await expect(replayNativeSession(options)).rejects.toThrow("regular, unlinked files");
    expect(loadSessionEventHistory({ workspace: options.workspace, sessionId: options.sessionId }).headEventHash)
      .toBe(history.headEventHash);
  });

  it("cannot replay a trace without a valid harness record", async () => {
    const { options } = await fixture(false);
    expect(await replayNativeSession(options)).toMatchObject({ result: "cannot replay", requests: 0, calls: 0 });
  });

  it("cannot replay when a required result payload was pruned", async () => {
    const { history, options } = await fixture();
    const row = history.events.find(event => event.event_type === "tool/result")!;
    const ledger = openLedger(options.workspace);
    try { ledger.pruneEventPayloadColumns([row.id], Date.now()); } finally { ledger.close(); }
    expect(await replayNativeSession(options)).toMatchObject({ result: "cannot replay", reason: "missing-payload", requests: 0, calls: 0 });
  });

  it("reports an expired spill as missing while a retained spill remains unsupported", async () => {
    const tool = { name: "large_result", id: "call-1", args: "{}" };
    const { run, input } = scriptedFixture({ tools: new StubToolSeam({ large_result: async () => ok("x".repeat(40_000)) }),
      scripts: [toolStepMulti([tool]), textStep("done")] });
    run.driver.followup("retain this result");
    await run.driver.whenIdle();
    run.finish();
    const options = input();
    const commitment = run.events().find(row => row.event_type === "tool/spill-commitment");
    expect(commitment?.event_type).toBe("tool/spill-commitment");
    const ref = extractSpillRef(commitment!.meta_json);
    const path = ref?.locator && resolveSpillPath(options.workspace, ref.locator);
    expect(path && existsSync(path)).toBe(true);
    await expect(replayNativeSession(options)).resolves.toMatchObject({ result: "cannot replay", reason: "unsupported-spill", requests: 0 });
    unlinkSync(path!);
    await expect(replayNativeSession(options)).resolves.toMatchObject({ result: "cannot replay", reason: "missing-payload", requests: 0 });
  });

  it("stops before a response when the current loop builds a different request", async () => {
    const { options } = await fixture(true, true);
    const replay = await replayNativeSession(options);
    expect(replay).toMatchObject({ result: "diverged", requests: 0, calls: 0,
      divergence: { step: 1, kind: "model", fields: ["requestDigest"] } });
    expect(JSON.stringify(replay)).not.toContain("secret-value");
  });

  it("names changed input without quoting recorded tool arguments", async () => {
    const { options } = await fixture();
    writeFileSync(join(options.workspace, "AGENTS.md"), "Changed workspace instructions.");
    const replay = await replayNativeSession(options);
    expect(replay).toMatchObject({ result: "diverged", divergence: { step: 1, kind: "harness", fields: ["instructionFiles"] } });
    expect(JSON.stringify(replay)).not.toContain("secret-value");
  });

  it("labels a replay that took decisions from signed evidence", async () => {
    const input = await decisionFixture();
    const replay = await replayNativeSession(input);
    expect(replay).toMatchObject({ result: "reproduced (with recorded decisions)", requests: 2, calls: 3,
      decisions: { approvals: 1, hooks: 1, subagents: 1, humanAnswers: 1 } });
    expect(await verifyAgentRun(input.replayWorkspace, replay.sessionId)).toMatchObject({ integrityOk: true, replay });
  });

  it("refuses a signed approval for a different call", async () => {
    const input = await decisionFixture("call-1");
    expect(await replayNativeSession(input)).toMatchObject({ result: "cannot replay", reason: "unsupported-history", requests: 0 });
  });

  it("refuses a signed approval request without a matching answer", async () => {
    const input = await decisionFixture("call-0", false);
    expect(await replayNativeSession(input)).toMatchObject({ result: "cannot replay", reason: "unsupported-history", requests: 0 });
  });

  it("refuses a signed hook row that claims to allow an action", async () => {
    const input = await decisionFixture("call-0", true, true);
    expect(await replayNativeSession(input)).toMatchObject({ result: "cannot replay", reason: "unsupported-history", requests: 0 });
  });

  it("detects an unconsumed recorded step in the same turn", async () => {
    let steer: (() => void) | undefined;
    const { run, input } = scriptedFixture({ scripts: [textStep("first"), textStep("second")], hooks: {
      turnStopping: async () => { steer?.(); steer = undefined; }
    } });
    steer = () => { run.driver.steer("keep going"); };
    run.driver.followup("hello");
    await run.driver.whenIdle();
    expect(run.events().filter(row => row.event_type === "request/header")).toHaveLength(2);
    run.finish();
    expect(await replayNativeSession(input())).toMatchObject({ result: "diverged", requests: 1,
      divergence: { step: 2, kind: "loop", fields: ["stepCount"] } });
  });

  it("refuses an unsealed source before creating a replay session", async () => {
    const { run, input } = scriptedFixture({ scripts: [textStep("complete turn, open session")] });
    run.driver.followup("hello");
    await run.driver.whenIdle();
    run.session.disposeWithoutClosing();
    const options = input();
    await expect(replayNativeSession(options)).rejects.toThrow(/unsealed/i);
    expectTargetEmpty(options.replayWorkspace);
  });

  it("refuses a source that retried before a successful response", async () => {
    let attempts = 0;
    const transport: HttpTransport = async () => {
      attempts += 1;
      return attempts === 1
        ? { status: 500, headers: { "content-type": "application/json" }, body: bodyFromChunks(["{}"]) }
        : { status: 200, headers: { "content-type": "text/event-stream" }, body: bodyFromChunks([]) };
    };
    const { run, input } = scriptedFixture({ scripts: [textStep("after retry")], transport, retryRuntime: recordingRetryRuntime() });
    run.driver.followup("hello");
    await run.driver.whenIdle();
    const types = run.events().map(row => row.event_type);
    expect(types.filter(type => type === "request/header")).toHaveLength(2);
    expect(types).toContain("loop/retry");
    run.finish();
    expect(await replayNativeSession(input())).toMatchObject({ result: "cannot replay", reason: "unsupported-history", requests: 0 });
  });

  it("refuses modified encrypted payload bytes before creating a replay session", async () => {
    const { history, options } = await fixture();
    const message = history.events.find(row => row.event_type === "user/message" && row.payload_path !== null)!;
    const path = join(options.workspace, message.payload_path!);
    const bytes = readFileSync(path);
    bytes[bytes.length - 1] = bytes.at(-1)! ^ 1;
    writeFileSync(path, bytes);
    await expect(replayNativeSession(options)).rejects.toThrow(/tamper/i);
    expectTargetEmpty(options.replayWorkspace);
  });
});
