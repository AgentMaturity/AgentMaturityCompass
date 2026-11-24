import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { replayNativeSession } from "../src/agent/nativeRecordedReplay.js";
import { recordHarnessRecord } from "../src/harness/harnessEvidence.js";
import { loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";
import { LOOP_MODEL, LOOP_PROVIDER, loopHarness, ok, StubToolSeam, textStep, toolStepMulti } from "./helpers/agentLoopHarness.js";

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
});
