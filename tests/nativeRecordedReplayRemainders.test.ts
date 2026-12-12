/**
 * HP-43 replay remainders: spilled tool results, same-route retries, composition parts and named bounds. Recordings
 * are made with the in-process loop harness; a "build change" (spill policy, history rule, encoder) is simulated by
 * switching a module seam on only after the recording, so the replay sees this build differ from the one that ran.
 */
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { replayNativeSession } from "../src/agent/nativeRecordedReplay.js";
import { runSessionReplayRequest } from "../src/cli-session-replay-run.js";
import { recordedFailedAttempts, recordedRetryConfig, RetryRefused } from "../src/agent/recordedReplayRetry.js";
import { checkFullCapture, checkSpilledResult } from "../src/agent/recordedReplaySpill.js";
import { readRecordedReplayTape } from "../src/agent/recordedReplayTape.js";
import { recordHarnessRecord } from "../src/harness/harnessEvidence.js";
import type { RunSettingInputs } from "../src/harness/harnessSettings.js";
import { bodyFromChunks, type HttpTransport } from "../src/llm/adapter/transport.js";
import { LLM_FAILURE_CODE } from "../src/llm/llmFailure.js";
import { DEFAULT_REQUEST_ENCODERS } from "../src/llm/request/deriveRequest.js";
import { openLedger } from "../src/ledger/ledger.js";
import { parseRequestHeaderMeta } from "../src/session/requestHeaderMeta.js";
import { loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { readSessionReplayReceipt } from "../src/session/sessionReplayReceipt.js";
import { resolveSpillPath } from "../src/session/spill/spillStore.js";
import { extractSpillRef, SPILL_META_KEY } from "../src/session/spill/spillTypes.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";
import { LOOP_MODEL, LOOP_PROVIDER, loopHarness, ok, recordingRetryRuntime, StubToolSeam, textStep, toolStepMulti } from "./helpers/agentLoopHarness.js";

/** Seams switched on after a recording: this build's spill policy and history rule. */
const build = vi.hoisted(() => ({ spill: null as null | Record<string, number>, historyRule: null as null | number }));
vi.mock("../src/session/spill/spillTypes.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/session/spill/spillTypes.js")>();
  return { ...actual, resolveSpillPolicyConfig: (overrides = {}) => actual.resolveSpillPolicyConfig({ ...overrides, ...(build.spill ?? {}) }) };
});
vi.mock("../src/session/historyRule.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/session/historyRule.js")>();
  return { ...actual, sessionHistoryRule: (events: readonly EvidenceEvent[]) => (build.historyRule ?? actual.sessionHistoryRule(events)) as 1 | 2 };
});

const workspaces: string[] = [];
afterEach(() => {
  build.spill = null;
  build.historyRule = null;
  vi.restoreAllMocks();
  for (const path of workspaces.splice(0)) rmSync(path, { recursive: true, force: true });
});

interface RecordOptions {
  readonly tools?: StubToolSeam;
  readonly scripts: Parameters<typeof loopHarness>[0]["scripts"];
  readonly transport?: HttpTransport;
  readonly settings?: RunSettingInputs;
  readonly params?: Record<string, unknown>;
  readonly fallbacks?: readonly { providerId: string; model: string }[];
  readonly beforeRun?: (run: ReturnType<typeof loopHarness>) => void;
}

/** Records one turn and returns the replay input plus the source head, so a test can show the source is untouched. */
async function record(options: RecordOptions) {
  const target = mkdtempSync(join(tmpdir(), "amc-replay-rem-target-"));
  workspaces.push(target);
  initWorkspaceWithoutActionPolicy({ workspacePath: target, agentId: "default" });
  const run = loopHarness({ scripts: options.scripts, ...(options.tools ? { tools: options.tools } : {}),
    ...(options.transport ? { transport: options.transport, retryRuntime: recordingRetryRuntime() } : {}) });
  workspaces.push(run.dir);
  recordHarnessRecord(run.session, { route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: options.params ?? { max_tokens: 256 } }, sources: [],
    ...(options.settings ? { settings: options.settings } : {}), ...(options.fallbacks ? { fallbacks: options.fallbacks } : {}) });
  options.beforeRun?.(run);
  run.driver.followup("hello");
  await run.driver.whenIdle();
  run.finish();
  const history = loadSessionEventHistory({ workspace: run.dir, sessionId: run.sessionId, requireSealed: true });
  const input = { workspace: run.dir, sessionId: run.sessionId, replayWorkspace: target, expectedMonitorFingerprint: history.verification.trustRoot.monitorFingerprint! };
  return { run, input, history };
}

function sourceUnchanged(recorded: Awaited<ReturnType<typeof record>>): void {
  const after = loadSessionEventHistory({ workspace: recorded.run.dir, sessionId: recorded.run.sessionId, requireSealed: true });
  expect(after.headEventHash).toBe(recorded.history.headEventHash);
  expect(after.events.length).toBe(recorded.history.events.length);
}

function replaySessions(workspace: string): EvidenceEvent[][] {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const events = ledger.getAllEvents();
    return ledger.getAllSessions().filter(session => session.binary_path === "recorded-replay")
      .map(session => events.filter(row => row.session_id === session.session_id));
  } finally { ledger.close(); }
}

/** A transport that fails the first request with HTTP 500 and answers the rest. */
function failOnce(): HttpTransport {
  let attempts = 0;
  return async () => {
    attempts += 1;
    return attempts === 1 ? { status: 500, headers: { "content-type": "application/json" }, body: bodyFromChunks(["{}"]) }
      : { status: 200, headers: { "content-type": "text/event-stream" }, body: bodyFromChunks([]) };
  };
}

const retrySettings = (retry: object): RunSettingInputs => ({ route: { providerId: LOOP_PROVIDER }, routes: [{ providerId: LOOP_PROVIDER, retry }] });
const withMeta = (row: EvidenceEvent, change: (meta: Record<string, unknown>) => Record<string, unknown>): EvidenceEvent =>
  ({ ...row, meta_json: JSON.stringify(change(JSON.parse(row.meta_json) as Record<string, unknown>)) });

describe("spilled tool results", () => {
  const big = "x".repeat(40_000);
  const spilling = (canary: { ran: number }) => ({
    tools: new StubToolSeam({ large_result: async () => { canary.ran += 1; return ok(big); } }),
    scripts: [toolStepMulti([{ name: "large_result", id: "call-1", args: "{}" }]), textStep("done")]
  });

  it("reproduces a spilled result from its preview: no tool runs, no spill is written in the replay, the source is untouched", async () => {
    const canary = { ran: 0 };
    const recorded = await record(spilling(canary));
    expect(canary.ran).toBe(1);
    const replay = await replayNativeSession(recorded.input);
    expect(replay).toMatchObject({ result: "reproduced", reason: null, requests: 2, calls: 1 });
    expect(canary.ran, "replay never executes a tool").toBe(1);
    sourceUnchanged(recorded);
    const [rows] = replaySessions(recorded.input.replayWorkspace);
    expect(rows!.some(row => row.event_type === "tool/spill-commitment")).toBe(false);
    expect(rows!.filter(row => row.event_type === "tool/result").map(row => JSON.parse(row.meta_json)[SPILL_META_KEY] ?? null)).toEqual([null]);
    expect(readSessionReplayReceipt(rows!)).toMatchObject({ problem: null, receipt: { result: "reproduced", calls: 1 } });
  });

  it("names spillPreview when this build would produce another preview", async () => {
    const recorded = await record(spilling({ ran: 0 }));
    build.spill = { previewHeadBytes: 100 };
    const replay = await replayNativeSession(recorded.input);
    expect(replay).toMatchObject({ result: "diverged", reason: "tool-changed", divergence: { step: 1, kind: "tool", fields: ["spillPreview"] } });
    expect(replay.divergence!.expected).not.toBe(replay.divergence!.actual);
  });

  it("names spillDecision when this build would keep the output inline", async () => {
    const recorded = await record(spilling({ ran: 0 }));
    build.spill = { maxInlineBytes: 64 * 1024 };
    expect(await replayNativeSession(recorded.input)).toMatchObject({ result: "diverged", reason: "tool-changed",
      divergence: { kind: "tool", fields: ["spillDecision"] } });
  });

  it("refuses as unsupported-spill when the recorded preview is over this build's inline limit", async () => {
    const recorded = await record(spilling({ ran: 0 }));
    build.spill = { maxInlineBytes: 1024, previewHeadBytes: 100, previewTailBytes: 100 };
    expect(await replayNativeSession(recorded.input)).toMatchObject({ result: "cannot replay", reason: "unsupported-spill", requests: 0 });
  });

  it("refuses a tampered spill object as a tampered source, before any replay session is written", async () => {
    const recorded = await record(spilling({ ran: 0 }));
    const ref = extractSpillRef(recorded.run.events().find(row => row.event_type === "tool/spill-commitment")!.meta_json)!;
    const path = resolveSpillPath(recorded.input.workspace, ref.locator!)!;
    const bytes = readFileSync(path);
    bytes[bytes.length - 1] = bytes.at(-1)! ^ 1;
    writeFileSync(path, bytes);
    await expect(replayNativeSession(recorded.input)).rejects.toThrow(/tamper/i);
    expect(replaySessions(recorded.input.replayWorkspace)).toEqual([]);
  });

  it("refuses a missing or mismatched commitment as inconsistent-record, and an oversized spill as payload-too-large", async () => {
    const recorded = await record(spilling({ ran: 0 }));
    const rows = recorded.run.events();
    const result = rows.find(row => row.event_type === "tool/result")!;
    const commitment = rows.find(row => row.event_type === "tool/spill-commitment")!;
    const preview = Buffer.from("not read before the refusal");
    expect(checkSpilledResult(recorded.input.workspace, result, undefined, preview)).toEqual({ status: "refused", reason: "inconsistent-record" });
    const otherCall = withMeta(commitment, meta => ({ ...meta, toolCallId: "call-other" }));
    expect(checkSpilledResult(recorded.input.workspace, result, otherCall, preview)).toEqual({ status: "refused", reason: "inconsistent-record" });
    const otherRef = withMeta(commitment, meta => ({ ...meta, [SPILL_META_KEY]: { ...(meta[SPILL_META_KEY] as object), contentSha256: "0".repeat(64) } }));
    expect(checkSpilledResult(recorded.input.workspace, result, otherRef, preview)).toEqual({ status: "refused", reason: "inconsistent-record" });
    const huge = (row: EvidenceEvent) => withMeta(row, meta => ({ ...meta, [SPILL_META_KEY]: { ...(meta[SPILL_META_KEY] as object), bytes: 17 * 1024 * 1024 } }));
    expect(checkSpilledResult(recorded.input.workspace, huge(result), huge(commitment), preview)).toEqual({ status: "refused", reason: "payload-too-large" });
    const declaredOnly = withMeta(result, meta => ({ ...meta, [SPILL_META_KEY]: { v: 99 } }));
    expect(checkSpilledResult(recorded.input.workspace, declaredOnly, commitment, preview)).toEqual({ status: "refused", reason: "unsupported-spill" });
  });

  it("refuses a session that spilled an input (an attachment-style commitment) as unsupported-spill", async () => {
    const holder: { session?: ReturnType<typeof loopHarness>["session"] } = {};
    const tools = new StubToolSeam({ attach: async () => {
      holder.session!.retainOversizeInput("attachment", Buffer.from("y".repeat(20_000)), 1024, { subject: "user/attachment", filename: "a.txt" });
      return ok("attached");
    } });
    const recorded = await record({ tools, scripts: [toolStepMulti([{ name: "attach", id: "call-1", args: "{}" }]), textStep("done")],
      beforeRun: (run) => { holder.session = run.session; } });
    expect(recorded.run.events().filter(row => row.event_type === "tool/spill-commitment").map(row => JSON.parse(row.meta_json).subject)).toEqual(["user/attachment"]);
    expect(await replayNativeSession(recorded.input)).toMatchObject({ result: "cannot replay", reason: "unsupported-spill" });
  });

  it("reproduces a session that kept a full shell capture (HL-20): the capture commitment is not a result spill", async () => {
    const holder: { session?: ReturnType<typeof loopHarness>["session"] } = {};
    const tools = new StubToolSeam({ large_result: async () => {
      holder.session!.retainOversizeInput("A full shell capture", Buffer.from("z".repeat(200_000)), 8 * 1024 * 1024, { subject: "tool/full-capture", callId: "call-1" });
      return ok(big);
    } });
    const recorded = await record({ tools, scripts: [toolStepMulti([{ name: "large_result", id: "call-1", args: "{}" }]), textStep("done")],
      beforeRun: (run) => { holder.session = run.session; } });
    expect(recorded.run.events().filter(row => row.event_type === "tool/spill-commitment").map(row => JSON.parse(row.meta_json).subject ?? null))
      .toEqual(["tool/full-capture", null]);
    expect(await replayNativeSession(recorded.input)).toMatchObject({ result: "reproduced", reason: null, calls: 1 });
  });

  const keeping = (subject: { subject: "tool/full-capture" | "file/checkpoint"; callId: string }) => {
    const holder: { session?: ReturnType<typeof loopHarness>["session"] } = {};
    const tools = new StubToolSeam({ large_result: async () => {
      holder.session!.retainOversizeInput("A kept output", Buffer.from("z".repeat(200_000)), 8 * 1024 * 1024, subject);
      return ok(big);
    } });
    return record({ tools, scripts: [toolStepMulti([{ name: "large_result", id: "call-1", args: "{}" }]), textStep("done")],
      beforeRun: (run) => { holder.session = run.session; } });
  };

  it("refuses as unsupported-spill a capture row that names no call of its step, and a row with another subject", async () => {
    expect(await replayNativeSession((await keeping({ subject: "tool/full-capture", callId: "call-9" })).input))
      .toMatchObject({ result: "cannot replay", reason: "unsupported-spill" });
    expect(await replayNativeSession((await keeping({ subject: "file/checkpoint", callId: "call-1" })).input))
      .toMatchObject({ result: "cannot replay", reason: "unsupported-spill" });
  });
});

describe("the kept-capture check's gates (before any read)", () => {
  const row = (sessionId: string, locatorSession: string, bytes: number) => ({ id: "e", session_id: sessionId, event_type: "tool/spill-commitment",
    meta_json: JSON.stringify({ subject: "tool/full-capture", callId: "call-1", [SPILL_META_KEY]: { v: 2, format: "amc-blob-v1", keyVersion: 1,
      encodedBytes: bytes + 64, encodedSha256: "a".repeat(64), locator: `amc-spill:v2:${sha256Hex(locatorSession)}:${"b".repeat(32)}-call-1`,
      contentSha256: "c".repeat(64), bytes, previewBytes: 0, maxInlineBytes: 1, retrievalHint: "fixture", unretrievable: null } }) }) as unknown as EvidenceEvent;
  it("refuses another session's object and a 1 GiB recorded size without reading", () => {
    const reader = vi.fn();
    expect(checkFullCapture("/nonexistent", row("mine", "theirs", 10), reader)).toBe("inconsistent-record");
    expect(checkFullCapture("/nonexistent", row("mine", "mine", 1024 ** 3), reader)).toBe("payload-too-large");
    // The vault is read through the contained, capped reader first; when it cannot be, the object is never read.
    expect(checkFullCapture("/nonexistent", row("mine", "mine", 10), reader)).toBe("payload-key-unavailable");
    expect(reader).not.toHaveBeenCalled();
  });
});

describe("same-route retries", () => {
  it("reproduces a retried step; the receipt with failure rows reads back; the source is untouched", async () => {
    const recorded = await record({ scripts: [textStep("after retry")], transport: failOnce() });
    const replay = await replayNativeSession(recorded.input);
    expect(replay).toMatchObject({ result: "reproduced", reason: null, requests: 2, retries: 1 });
    sourceUnchanged(recorded);
    const [rows] = replaySessions(recorded.input.replayWorkspace);
    expect(rows!.filter(row => row.event_type === "request/failure")).toHaveLength(1);
    expect(rows!.filter(row => row.event_type === "loop/retry")).toHaveLength(1);
    expect(readSessionReplayReceipt(rows!)).toMatchObject({ problem: null, receipt: { result: "reproduced", retries: 1, requests: 2 } });
  });

  it("names the attempt when replay gives up where the recording retried (retry-changed)", async () => {
    const recorded = await record({ scripts: [textStep("after retry")], transport: failOnce(), settings: retrySettings({ mode: "normal", maxRetries: 0 }) });
    const replay = await replayNativeSession(recorded.input);
    expect(replay).toMatchObject({ result: "diverged", reason: "retry-changed", divergence: { step: 1, attempt: 1, kind: "retry" } });
    expect(replay.divergence!.fields).toContain("decision");
  });

  it("names delayMs when the recorded backoff wait lies outside this policy's jitter range", async () => {
    const recorded = await record({ scripts: [textStep("after retry")], transport: failOnce(),
      settings: retrySettings({ mode: "normal", backoff: { initialDelayMs: 5_000, maxDelayMs: 10_000, jitterRatio: 0 } }) });
    expect(await replayNativeSession(recorded.input)).toMatchObject({ result: "diverged", reason: "retry-changed",
      divergence: { step: 1, attempt: 1, kind: "retry", fields: ["delayMs"] } });
  });

  it("refuses a retry policy recorded only as a digest, or one this build cannot rebuild (unsupported-retry-policy)", async () => {
    const long = await record({ scripts: [textStep("after retry")], transport: failOnce(),
      settings: retrySettings({ mode: "normal", retryableCodes: Array.from({ length: 40 }, (_, i) => `CODE_${i}_${"z".repeat(12)}`) }) });
    expect(await replayNativeSession(long.input)).toMatchObject({ result: "cannot replay", reason: "unsupported-retry-policy", requests: 0 });
    expect(() => recordedRetryConfig(JSON.stringify({ mode: "normal", backoff: { jitterRatio: 2 } }))).toThrow(RetryRefused);
    expect(() => recordedRetryConfig(42)).toThrow(/unsupported-retry-policy/);
    expect(recordedRetryConfig(null)).toBeUndefined();
  });

  it("refuses a declared fallback route as unsupported-failover", async () => {
    const recorded = await record({ scripts: [textStep("done")], fallbacks: [{ providerId: "openai", model: "gpt-fallback" }] });
    expect(await replayNativeSession(recorded.input)).toMatchObject({ result: "cannot replay", reason: "unsupported-failover" });
  });

  it("refuses a partial reply, a give-up followed by another route, and an overflow retry by name", async () => {
    const recorded = await record({ scripts: [textStep("after retry")], transport: failOnce() });
    const rows = recorded.run.events();
    const headers = rows.filter(row => row.event_type === "request/header").map(row => ({ row, meta: parseRequestHeaderMeta(row.meta_json)! }));
    expect(recordedFailedAttempts(rows, headers)).toHaveLength(1);
    const swap = (type: EvidenceEvent["event_type"], change: (meta: Record<string, unknown>) => Record<string, unknown>) =>
      rows.map(row => row.event_type === type ? withMeta(row, change) : row);
    const refusal = (changed: EvidenceEvent[]) => { try { recordedFailedAttempts(changed, headers); return null; } catch (error) { return (error as RetryRefused).reason; } };
    expect(refusal(swap("request/failure", meta => ({ ...meta, blocks: [{ eventId: "b1" }] })))).toBe("unsupported-partial-reply");
    expect(refusal(swap("request/failure", meta => ({ ...meta, usage: { reported: true } })))).toBe("unsupported-partial-reply");
    expect(refusal(swap("loop/retry", meta => ({ ...meta, decision: "give-up" })))).toBe("unsupported-failover");
    const overflow = swap("request/failure", meta => ({ ...meta, failure: { ...(meta.failure as object), code: LLM_FAILURE_CODE.CONTEXT_WINDOW_EXCEEDED } }));
    expect(refusal(overflow)).toBe("unsupported-overflow-retry");
    expect(() => readRecordedReplayTape(recorded.input.workspace, overflow, recorded.history)).toThrow(expect.objectContaining({ reason: "unsupported-overflow-retry" }));
  });
});

describe("composition", () => {
  it("refuses changed provider settings by name (providerParams)", async () => {
    const changed = await record({ scripts: [textStep("done")], params: { max_tokens: 999 } });
    const replay = await replayNativeSession(changed.input);
    expect(replay).toMatchObject({ result: "cannot replay", reason: "composition-differs", requests: 0 });
    expect(replay.harnessDifferences).toContain("providerParams");
  });

  it("refuses a history rule this build does not use", async () => {
    const recorded = await record({ scripts: [textStep("done")] });
    build.historyRule = 3;
    const replay = await replayNativeSession(recorded.input);
    expect(replay).toMatchObject({ result: "cannot replay", reason: "composition-differs" });
    expect(replay.harnessDifferences).toEqual(["historyRule"]);
  });

  it("refuses a request encoder this build does not have", async () => {
    const recorded = await record({ scripts: [textStep("done")] });
    vi.spyOn(DEFAULT_REQUEST_ENCODERS, "get").mockReturnValue(null);
    const replay = await replayNativeSession(recorded.input);
    expect(replay).toMatchObject({ result: "cannot replay", reason: "composition-differs" });
    expect(replay.harnessDifferences).toEqual(["encoder"]);
  });
});

describe("named bounds", () => {
  it("refuses over 50,000 rows and over 2,000 steps", async () => {
    const recorded = await record({ scripts: [textStep("done")] });
    const rows = recorded.history.events;
    const filler = Array.from({ length: 50_001 }, () => rows[0]!);
    expect(() => readRecordedReplayTape(recorded.input.workspace, filler, recorded.history)).toThrow(expect.objectContaining({ reason: "over-row-limit" }));
    const start = rows.find(row => row.event_type === "step/start")!;
    const steps = Array.from({ length: 2_001 }, (_, i) => withMeta(start, meta => ({ ...meta, step: i + 2, amcSession: { ...(meta.amcSession as object), step: i + 2 } })));
    expect(() => readRecordedReplayTape(recorded.input.workspace, [...rows, ...steps], recorded.history)).toThrow(expect.objectContaining({ reason: "over-step-limit" }));
  });

  it("refuses more than 32 MiB of required plaintext, spilled outputs included (over-tape-limit)", async () => {
    const chunk = "z".repeat(6 * 1024 * 1024);
    const names = ["a", "b", "c", "d", "e", "f"];
    const tools = new StubToolSeam(Object.fromEntries(names.map(name => [name, async () => ok(`${name}${chunk}`)])));
    const recorded = await record({ tools, scripts: [toolStepMulti(names.map((name, i) => ({ name, id: `call-${i}`, args: "{}" }))), textStep("done")] });
    const refs = recorded.run.events().filter(row => row.event_type === "tool/spill-commitment").map(row => extractSpillRef(row.meta_json));
    expect(refs.map(ref => ref?.locator === null)).toEqual(names.map(() => false));
    expect(await replayNativeSession(recorded.input)).toMatchObject({ result: "cannot replay", reason: "over-tape-limit", requests: 0 });
  });
});

describe("amc session replay --run", () => {
  const cwd = process.cwd();
  afterEach(() => { process.chdir(cwd); process.exitCode = undefined; });

  async function cli(sessionId: string, opts: Parameters<typeof runSessionReplayRequest>[1]): Promise<{ out: string; err: string; code: number | undefined }> {
    const out: string[] = [], err: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { out.push(a.join(" ")); });
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { err.push(a.join(" ")); });
    await runSessionReplayRequest(sessionId, opts);
    const code = process.exitCode === undefined ? undefined : Number(process.exitCode);
    process.exitCode = undefined;
    vi.restoreAllMocks();
    return { out: out.join("\n"), err: err.join("\n"), code };
  }

  it("refuses a live model, a missing --run, --out, a missing source and a malformed monitor pin", async () => {
    expect(await cli("s", { liveModel: true })).toMatchObject({ code: 1, err: expect.stringContaining("Live model comparison is not offered") });
    expect(await cli("s", {})).toMatchObject({ code: 1, err: "Replay options require --run." });
    expect(await cli("s", { run: true, out: "x" })).toMatchObject({ code: 1, err: expect.stringContaining("--out only applies") });
    expect(await cli("s", { run: true, sourceWorkspace: " " })).toMatchObject({ code: 1, err: expect.stringContaining("--source-workspace") });
    expect(await cli("s", { run: true, sourceWorkspace: "/x", expectMonitor: "ABC" })).toMatchObject({ code: 1, err: expect.stringContaining("64 lowercase") });
  });

  it("prints a reproduced retry replay, a diverged one with exit 1, and a tampered source as JSON", async () => {
    const recorded = await record({ scripts: [textStep("after retry")], transport: failOnce() });
    process.chdir(recorded.input.replayWorkspace);
    const opts = { run: true, sourceWorkspace: recorded.input.workspace, expectMonitor: recorded.input.expectedMonitorFingerprint };
    const shown = await cli(recorded.input.sessionId, opts);
    expect(shown.code).toBeUndefined();
    expect(shown.out).toContain("Replayed 1 failed attempt(s) and checked each retry decision.");
    const json = await cli(recorded.input.sessionId, { ...opts, json: true });
    expect(JSON.parse(json.out)).toMatchObject({ result: "reproduced", retries: 1, sourceAuthoritySelfReported: false });
    const changed = await record({ scripts: [textStep("after retry")], transport: failOnce(), settings: retrySettings({ mode: "normal", maxRetries: 0 }) });
    process.chdir(changed.input.replayWorkspace);
    const diverged = await cli(changed.input.sessionId, { run: true, sourceWorkspace: changed.input.workspace, expectMonitor: changed.input.expectedMonitorFingerprint });
    expect(diverged.code).toBe(1);
    expect(diverged.out).toContain("diverged at step 1 attempt 1");
    const message = changed.history.events.find(row => row.event_type === "user/message" && row.payload_path !== null)!;
    const path = join(changed.input.workspace, message.payload_path!);
    const bytes = readFileSync(path);
    bytes[bytes.length - 1] = bytes.at(-1)! ^ 1;
    writeFileSync(path, bytes);
    const tampered = await cli(changed.input.sessionId, { run: true, json: true, sourceWorkspace: changed.input.workspace, expectMonitor: changed.input.expectedMonitorFingerprint });
    expect(tampered.code).toBe(1);
    expect(JSON.parse(tampered.out)).toEqual({ result: "tampered source", reason: "Source evidence was altered or failed signature verification." });
  });
  const keptCapture = async (callId = "call-1") => {
    const holder: { session?: ReturnType<typeof loopHarness>["session"] } = {};
    const tools = new StubToolSeam({ large_result: async () => {
      holder.session!.retainOversizeInput("A full shell capture", Buffer.from("z".repeat(200_000)), 8 * 1024 * 1024, { subject: "tool/full-capture", callId });
      return ok("short result");
    } });
    const recorded = await record({ tools, scripts: [toolStepMulti([{ name: "large_result", id: "call-1", args: "{}" }]), textStep("done")],
      beforeRun: (run) => { holder.session = run.session; } });
    process.chdir(recorded.input.replayWorkspace);
    const capture = recorded.run.events().find(row => row.event_type === "tool/spill-commitment" && JSON.parse(row.meta_json).subject === "tool/full-capture")!;
    return { recorded, capture, path: resolveSpillPath(recorded.input.workspace, extractSpillRef(capture.meta_json)!.locator!)!,
      opts: { run: true, json: true, sourceWorkspace: recorded.input.workspace, expectMonitor: recorded.input.expectedMonitorFingerprint } };
  };

  it("reports a symlinked capture object as tampered, through the contained reader", async () => {
    const { recorded, path, opts } = await keptCapture();
    const elsewhere = `${path}.elsewhere`;
    writeFileSync(elsewhere, readFileSync(path));
    rmSync(path);
    symlinkSync(elsewhere, path);
    expect(JSON.parse((await cli(recorded.input.sessionId, opts)).out)).toMatchObject({ result: "reproduced", fullCaptures: [{ callId: "call-1", status: "tampered" }] });
  });

  it("never reports a capture intact when the source vault file is over the contained reader's cap: the source is refused, the capture not checked", async () => {
    const { recorded, opts } = await keptCapture();
    const vault = join(recorded.input.workspace, ".amc", "vault.amcvault");
    writeFileSync(vault, Buffer.concat([readFileSync(vault), Buffer.alloc(17 * 1024 * 1024, 32)]));
    const shown = JSON.parse((await cli(recorded.input.sessionId, opts)).out);
    expect(shown).toMatchObject({ result: "cannot replay", fullCaptures: [{ callId: "call-1", status: "not checked" }] });
  });

  it("says a capture was not checked when the source never reached the verified tape read", async () => {
    const { recorded, opts } = await keptCapture("call-9");
    const shown = JSON.parse((await cli(recorded.input.sessionId, opts)).out);
    expect(shown).toMatchObject({ result: "cannot replay", reason: "unsupported-spill", fullCaptures: [{ callId: "call-9", status: "not checked" }] });
    expect((await cli(recorded.input.sessionId, { ...opts, json: false })).out).toContain("The kept full output of call call-9 was not checked");
  });

  it("says on a line of its own when a kept full output is altered or missing, beside a reproduced result", async () => {
    const holder: { session?: ReturnType<typeof loopHarness>["session"] } = {};
    const tools = new StubToolSeam({ large_result: async () => {
      holder.session!.retainOversizeInput("A full shell capture", Buffer.from("z".repeat(200_000)), 8 * 1024 * 1024, { subject: "tool/full-capture", callId: "call-1" });
      return ok("x".repeat(40_000));
    } });
    const recorded = await record({ tools, scripts: [toolStepMulti([{ name: "large_result", id: "call-1", args: "{}" }]), textStep("done")],
      beforeRun: (run) => { holder.session = run.session; } });
    process.chdir(recorded.input.replayWorkspace);
    const opts = { run: true, sourceWorkspace: recorded.input.workspace, expectMonitor: recorded.input.expectedMonitorFingerprint };
    const intact = await cli(recorded.input.sessionId, { ...opts, json: true });
    expect(JSON.parse(intact.out)).toMatchObject({ result: "reproduced", fullCaptures: [{ callId: "call-1", status: "intact" }] });
    const capture = recorded.run.events().find(row => row.event_type === "tool/spill-commitment" && JSON.parse(row.meta_json).subject === "tool/full-capture")!;
    const path = resolveSpillPath(recorded.input.workspace, extractSpillRef(capture.meta_json)!.locator!)!;
    const bytes = readFileSync(path);
    bytes[bytes.length - 1] = bytes.at(-1)! ^ 1;
    writeFileSync(path, bytes);
    const altered = await cli(recorded.input.sessionId, opts);
    expect(altered.out).toMatch(/Recorded replay of session \S+ reproduced\./);
    expect(altered.out).toContain("The kept full output of call call-1 is not intact (tampered); the replay result does not cover it.");
    rmSync(path);
    const missing = await cli(recorded.input.sessionId, { ...opts, json: true });
    expect(JSON.parse(missing.out)).toMatchObject({ result: "reproduced", fullCaptures: [{ callId: "call-1", status: "missing" }] });
    expect((await cli(recorded.input.sessionId, opts)).out).toContain("The kept full output of call call-1 is missing; the replay result does not cover it.");
  });
});
