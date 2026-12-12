import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replayNativeSession } from "../src/agent/nativeRecordedReplay.js";
import { ReplaySourceRefused } from "../src/agent/replaySourceSnapshot.js";
import { renderVerifyReport, verifyAgentRun } from "../src/agent/runReport.js";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { readSessionReplayReceipt, renderSessionReplayReceipt, writeSessionReplayReceipt } from "../src/session/sessionReplayReceipt.js";
import { SessionHistoryRefused } from "../src/session/sessionHistoryReader.js";
import { SessionService } from "../src/session/sessionService.js";
import { embedEnvelope, SESSION_GENESIS } from "../src/session/sessionTypes.js";
import { loadTrustContext } from "../src/trust/trustContext.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";

vi.mock("../src/agent/nativeRecordedReplay.js", () => ({ replayNativeSession: vi.fn(), ReplayDestinationRefused: class extends Error {} }));

const digest = "a".repeat(64);
const receipt = {
  sessionId: "replay", sourceSessionId: "source", sourceHead: digest, sourceHarness: digest,
  currentHarness: digest, result: "diverged", requests: 0, calls: 0,
  sourceAuthority: { fingerprint: digest, kind: "explicit-pin", trustListId: null }, sourceStoreHead: digest,
  decisions: { approvals: 0, hooks: 0, subagents: 0, humanAnswers: 0 }, replayHarness: digest, harnessDifferences: [],
  divergence: { step: 1, kind: "harness", fields: ["hooks"], expected: digest, actual: "b".repeat(64) },
  reason: "harness-changed"
} as const;

function rows(meta: Record<string, unknown>) {
  function row(event_type: EvidenceEvent["event_type"], seq: number, fields: Record<string, unknown> = {}) {
    return { id: `${seq}`, event_type, session_id: "replay", meta_json: JSON.stringify(embedEnvelope(fields, {
      v: 1, sessionId: "replay", seq, prevSessionEventHash: SESSION_GENESIS, turn: null, step: null,
      surface: { op: "none" }, synthetic: false
    })) };
  }
  return [row("session/open", 0), row("audit", 1, meta), row("session/close", 2)];
}

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllEnvs(); process.exitCode = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("writes and reads only the bounded replay receipt", () => {
  const recordProjectedEvidence = vi.fn();
  const source = { ...receipt, divergence: { ...receipt.divergence, fields: [...receipt.divergence.fields] } };
  writeSessionReplayReceipt({ sessionId: "replay", recordProjectedEvidence, readEvents: () => [] }, source);
  expect(recordProjectedEvidence).toHaveBeenCalledWith({ eventType: "audit", payload: "", meta: expect.any(Object) });
  const persisted = recordProjectedEvidence.mock.calls[0]![0];
  expect(readSessionReplayReceipt(rows(persisted.meta))).toEqual({ receipt: source, problem: null });
  expect(renderSessionReplayReceipt(source).join("\n")).toContain("diverged at step 1");
  expect(renderSessionReplayReceipt(source).join("\n")).toContain("Current workspace harness digest");
});

test("still reads a version-one replay without inventing source authority or decision counts", () => {
  const legacy = { sessionId: receipt.sessionId, sourceSessionId: receipt.sourceSessionId, sourceHead: receipt.sourceHead,
    sourceHarness: receipt.sourceHarness, currentHarness: receipt.currentHarness, result: receipt.result, requests: 0, calls: 0,
    divergence: receipt.divergence, reason: receipt.reason };
  const found = readSessionReplayReceipt(rows({ auditType: "NATIVE_REPLAY_RESULT", version: 1, replay: legacy }));
  expect(found).toEqual({ receipt: legacy, problem: null });
});

test("rejects a foreign, duplicate, misplaced, or unsafe receipt without projecting the value", () => {
  const recordProjectedEvidence = vi.fn();
  const source = { ...receipt, divergence: { ...receipt.divergence, fields: [...receipt.divergence.fields] } };
  writeSessionReplayReceipt({ sessionId: "replay", recordProjectedEvidence, readEvents: () => [] }, source);
  const meta = recordProjectedEvidence.mock.calls[0]![0].meta;
  const synthetic = rows(meta);
  const unsafe = { ...source, divergence: { ...source.divergence, fields: ["secret-from-recorded-text"] } };
  expect(() => writeSessionReplayReceipt({ sessionId: "replay", recordProjectedEvidence, readEvents: () => [] }, unsafe)).toThrow();
  for (const invalid of [rows({ ...meta, replay: unsafe }), rows({ ...meta, replay: { ...source, sessionId: "wrong" } }),
    [synthetic[0]!, synthetic[1]!, synthetic[1]!, synthetic[2]!], [synthetic[0]!, synthetic[2]!, synthetic[1]!]]) {
    const read = readSessionReplayReceipt(invalid);
    expect(read.receipt).toBeNull();
    expect(read.problem).toBe("Replay record is invalid.");
  }
  expect(readSessionReplayReceipt([synthetic[0]!, synthetic[2]!])).toEqual({ receipt: null, problem: null });
});

async function signedReplay() {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-replay-receipt-")));
  dirs.push(workspace);
  vi.stubEnv("AMC_HOME", join(workspace, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", mkdtempSync(join(tmpdir(), "amc-control-checkpoints-"))); // outside the workspace: the checkpoint root may not live in it
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const service = new SessionService(workspace);
  service.open({ agentId: "default", harnessVersion: "test", compositionDigest: digest, policyDigest: digest });
  const signed = { ...receipt, sessionId: service.sessionId };
  writeSessionReplayReceipt(service, signed);
  service.close({ reason: "completed" });
  return { workspace, signed };
}

test("agent-loop verification identifies the signed replay session's harness", async () => {
  const { workspace, signed } = await signedReplay();
  const pin = sha256Hex(getPublicKeyPem(workspace, "monitor"));
  const verified = await verifyAgentRun(workspace, signed.sessionId, loadTrustContext({ expectMonitor: pin }));
  expect(verified.ok).toBe(true);
  expect(verified.replay).toEqual(signed);
  expect(renderVerifyReport(verified)).toContain("Recorded replay of session source diverged at step 1.");
  expect(renderVerifyReport(verified)).toContain("harness record      recorded replay");
});

test("session show marks the displayed receipt unverified", async () => {
  const { workspace, signed } = await signedReplay();
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  const program = new Command().exitOverride();
  registerSessionCommands(program);
  await program.parseAsync(["node", "amc", "session", "show", signed.sessionId, "--json"]);
  expect(JSON.parse(String(stdout.mock.lastCall?.[0]))).toMatchObject({ replay: signed, replayVerifiedHere: false });
  await program.parseAsync(["node", "amc", "session", "show", signed.sessionId]);
  expect(stdout).toHaveBeenCalledWith("Replay receipt unverified here; run agent-loop verify.");
});

test("verification rejects a reproduced receipt signed without matching child requests", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-replay-receipt-empty-")));
  dirs.push(workspace);
  vi.stubEnv("AMC_HOME", join(workspace, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", mkdtempSync(join(tmpdir(), "amc-control-checkpoints-"))); // outside the workspace: the checkpoint root may not live in it
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const service = new SessionService(workspace);
  service.open({ agentId: "recorded-replay", harnessVersion: "1", compositionDigest: digest, policyDigest: digest });
  const replay = { ...receipt, sessionId: service.sessionId, result: "reproduced", requests: 1, divergence: null, reason: null } as const;
  expect(() => writeSessionReplayReceipt(service, replay)).toThrow("Replay record is invalid.");
  service.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "NATIVE_REPLAY_RESULT", version: 2, replay } });
  service.close({ reason: "reproduced" });
  const pin = sha256Hex(getPublicKeyPem(workspace, "monitor"));
  const verified = await verifyAgentRun(workspace, replay.sessionId, loadTrustContext({ expectMonitor: pin }));
  expect(verified.ledgerOk).toBe(true);
  expect(verified.integrityOk).toBe(false);
  expect(verified.replay).toBeUndefined();
  expect(verified.sessionChainErrors).toContain("Replay record is invalid.");
});

test.each([
  // HP-43: --live-model is not offered and refuses before the --run check.
  [["--run", "--live-model"], "Live model comparison is not offered"],
  [["--live-model"], "Live model comparison is not offered"],
  [["--run", "--out", "path"], "--out only applies to request reconstruction"],
  [["--run"], "Run in a separate, initialized replay workspace"],
  [["--run", "--source-workspace", "path", "--expect-monitor", "fake"], "Provide the source monitor fingerprint"],
  [["--source-workspace", "path"], "Replay options require --run"]
])("refuses incompatible replay options %j before opening a workspace", async (args, error) => {
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  const program = new Command().exitOverride();
  registerSessionCommands(program);
  await program.parseAsync(["node", "amc", "session", "replay-request", "source", ...args]);
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining(error));
  expect(process.exitCode).toBe(1);
});


async function replayCommand(...options: string[]): Promise<void> {
  const program = new Command().exitOverride();
  registerSessionCommands(program);
  await program.parseAsync(["node", "amc", "session", "replay-request", "source", "--run", "--source-workspace", "origin",
    "--expect-monitor", digest, ...options]);
}

test.each(["reproduced", "reproduced (with recorded decisions)"] as const)("prints a %s receipt as JSON", async result => {
  const reproduced = { ...receipt, result, requests: 1, divergence: null, reason: null,
    decisions: { ...receipt.decisions, approvals: result === "reproduced" ? 0 : 1 } } as const;
  vi.mocked(replayNativeSession).mockResolvedValueOnce(reproduced);
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  await replayCommand("--json");
  // HL-20: the command also prints what the verified read found about kept full outputs; this mocked run has none.
  expect(JSON.parse(String(stdout.mock.lastCall?.[0]))).toEqual({ ...reproduced, sourceAuthoritySelfReported: false, fullCaptures: [] });
  expect(process.exitCode).toBeUndefined();
  expect(replayNativeSession).toHaveBeenCalledWith({
    sessionId: "source", workspace: "origin", replayWorkspace: process.cwd(), expectedMonitorFingerprint: digest,
    onFullCaptures: expect.any(Function)
  });
});

test("prints a text divergence and exits nonzero", async () => {
  vi.mocked(replayNativeSession).mockResolvedValueOnce(receipt);
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  await replayCommand();
  expect(stdout).toHaveBeenCalledWith("Replay session replay.");
  expect(stdout).toHaveBeenCalledWith("Changed harness fields hooks.");
  expect(process.exitCode).toBe(1);
});

test.each([
  ["reproduced", "reproduced", 2],
  ["reproduced (with recorded decisions)", "reproduced (with recorded decisions)", 2],
  ["diverged", "diverged at step 1", 3],
  ["cannot replay", "cannot replay", 3]
] as const)("qualifies a self-reported %s in text and JSON", async (result, text, code) => {
  const selfReported = { ...receipt, result,
    divergence: result === "diverged" ? receipt.divergence : null,
    sourceAuthority: { fingerprint: digest, kind: "self-reported", trustListId: null } } as const;
  const label = " (source authority self-reported)";
  const command = async (...options: string[]) => {
    const program = new Command().exitOverride();
    registerSessionCommands(program);
    vi.mocked(replayNativeSession).mockResolvedValueOnce(selfReported);
    await program.parseAsync(["node", "amc", "session", "replay-request", "source", "--run", "--source-workspace", "origin", "--allow-self-reported", ...options]);
  };
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  await command("--json");
  expect(JSON.parse(String(stdout.mock.lastCall?.[0]))).toMatchObject({ result: result + label, sourceAuthoritySelfReported: true });
  expect(process.exitCode).toBe(code);
  process.exitCode = undefined;
  await command();
  expect(stdout).toHaveBeenCalledWith(`Recorded replay of session source ${text}${label}.`);
  expect(process.exitCode).toBe(code);
});

test("reports source authentication refusal without printing the error text", async () => {
  vi.mocked(replayNativeSession).mockRejectedValueOnce(new SessionHistoryRefused("TAMPERED", "private source detail"));
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  await replayCommand("--json");
  expect(JSON.parse(String(stdout.mock.lastCall?.[0]))).toEqual({
    result: "tampered source", reason: "Source evidence was altered or failed signature verification."
  });
  expect(process.exitCode).toBe(1);
  vi.mocked(replayNativeSession).mockRejectedValueOnce(new SessionHistoryRefused("TAMPERED", "private source detail"));
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  await replayCommand();
  expect(stderr).toHaveBeenCalledWith("Tampered source. Source evidence was altered or failed signature verification.");
});

test.each([
  ["SOURCE_PATH_MISSING", "Source workspace path does not exist"],
  ["SOURCE_NOT_WORKSPACE", "Source path is not an AMC workspace"],
  ["WORKSPACES_OVERLAP", "Source and replay workspaces must be disjoint"],
  ["MONITOR_PIN_MISMATCH", "Source monitor key does not match the expected pin"]
] as const)("reports typed replay refusal %s", async (code, reason) => {
  vi.mocked(replayNativeSession).mockRejectedValueOnce(new ReplaySourceRefused(code));
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  await replayCommand();
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining(`Cannot replay. ${reason}`));
  expect(process.exitCode).toBe(1);
});

test.each([
  [["--allow-self-reported"], { allowSelfReported: true }],
  [["--trust-list", "list.json", "second.json", "--trust-root", digest], { trustLists: ["list.json", "second.json"], trustRoots: [digest] }]
] as const)("forwards source authority without a pin %j", async (options, expected) => {
  vi.mocked(replayNativeSession).mockResolvedValueOnce(receipt);
  vi.spyOn(console, "log").mockImplementation(() => {});
  const program = new Command().exitOverride();
  registerSessionCommands(program);
  await program.parseAsync(["node", "amc", "session", "replay-request", "source", "--run", "--source-workspace", "origin", ...options]);
  expect(replayNativeSession).toHaveBeenLastCalledWith({ sessionId: "source", workspace: "origin", replayWorkspace: process.cwd(), ...expected,
    onFullCaptures: expect.any(Function) });
});

test("does not print a replay workspace exception", async () => {
  vi.mocked(replayNativeSession).mockRejectedValueOnce(new Error("private workspace detail"));
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  await replayCommand();
  expect(stderr).toHaveBeenCalledWith("Cannot replay. Check that the source verifies and the separate replay workspace is initialized and unlocked.");
  expect(process.exitCode).toBe(1);
});
test("names the source authority and the replay harness differences", () => {
  const replay = { ...receipt, sourceAuthority: { fingerprint: digest, kind: "self-reported", trustListId: null },
    decisions: { approvals: 0, hooks: 0, subagents: 0, humanAnswers: 0 },
    replayHarness: "b".repeat(64), harnessDifferences: ["approvalMode", "toolsConfig"] } as const;
  const sink = vi.fn();
  writeSessionReplayReceipt({ sessionId: "replay", recordProjectedEvidence: sink, readEvents: () => [] }, replay);
  const stored = readSessionReplayReceipt(rows(sink.mock.calls[0]![0].meta));
  expect(stored).toEqual({ receipt: replay, problem: null });
  const lines = renderSessionReplayReceipt(replay);
  expect(lines).toContain("Source authority: self-reported.");
  expect(lines).toContain("Harness differs: approvalMode, toolsConfig.");
  expect(lines).toContain("Decisions taken from the record: 0 approvals, 0 hooks, 0 sub-agent results, 0 human answers.");
});
