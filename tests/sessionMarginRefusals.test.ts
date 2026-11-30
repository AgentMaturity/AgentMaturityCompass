import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { withReleasedNativeWriter } from "../src/session/sessionCompactionWorkflow.js";
import { resumeSession, SessionResumeRefused } from "../src/session/sessionResume.js";
import { SessionService } from "../src/session/sessionService.js";
import { prepareSurfaceCompaction } from "../src/session/surfaceCompaction.js";
import { parseCompactionReceipt, SUMMARY_CLAIM_KIND } from "../src/session/surfaceCompactionValidation.js";
import { sha256Hex } from "../src/utils/hash.js";

const OPEN = { agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") };
const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-session-margin-")));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  return root;
}

/** A released (not closed) native session with one sealed text turn. */
function released(root: string) {
  const service = new SessionService(root);
  service.open(OPEN);
  service.startTurn({ trigger: "user" }); service.recordUserMessage("question"); service.startStep();
  service.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "answer", stopReason: "end_turn" });
  service.endStep({ stopReason: "end_turn", usage: null }); service.endTurn({ reason: "complete" }); service.sealTurn();
  const sessionId = service.sessionId;
  service.releaseWithoutClosing();
  const store = openSessionEventStore(root, undefined, { readOnly: true });
  try { return { sessionId, rows: store.readSessionEvents(sessionId) }; } finally { store.close(); }
}

const claimant = () => ({ pid: process.pid, hostId: hostname(), bootId: "session-margin", startedAt: Date.now() });

describe("released writer release failures", () => {
  it("reports a failed signed release instead of the change's success", () => {
    const root = workspace(), { sessionId, rows } = released(root);
    vi.spyOn(SessionService.prototype, "releaseWithoutClosing").mockImplementation(() => { throw new Error("release refused"); });
    let applied = false;
    expect(() => withReleasedNativeWriter(root, sessionId, rows, rows.at(-1)!.id, "no change", () => { applied = true; return "done"; }))
      .toThrow("release refused");
    expect(applied).toBe(true);
  });

  it("reports both failures when the release and the disposal fail", () => {
    const root = workspace(), { sessionId, rows } = released(root);
    vi.spyOn(SessionService.prototype, "releaseWithoutClosing").mockImplementation(() => { throw new Error("release refused"); });
    vi.spyOn(SessionService.prototype, "disposeWithoutClosing").mockImplementation(() => { throw new Error("dispose refused"); });
    let error: unknown;
    try { withReleasedNativeWriter(root, sessionId, rows, rows.at(-1)!.id, "no change", () => "done"); } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).message).toBe("Native writer release and disposal failed");
    expect((error as AggregateError).errors.map(item => (item as Error).message)).toEqual(["release refused", "dispose refused"]);
  });
});

describe("resume refusals", () => {
  it("refuses a different runtime and a store that addresses another workspace", () => {
    const root = workspace(), { sessionId } = released(root);
    const refusal = (run: () => unknown) => { try { run(); } catch (error) { expect(error).toBeInstanceOf(SessionResumeRefused); return error as SessionResumeRefused; } throw new Error("expected a refusal"); };
    const mismatch = refusal(() => resumeSession({ workspace: root, sessionId, ...OPEN, runtime: "gemini", claimant: claimant() }));
    expect([mismatch.code, mismatch.message]).toEqual(["AGENT_MISMATCH", "AGENT_MISMATCH: resume requires the original native runtime"]);
    const other = workspace(), store = openSessionEventStore(other, "sqlite");
    try {
      const foreign = refusal(() => resumeSession({ workspace: root, sessionId, ...OPEN, claimant: claimant(), store }));
      expect([foreign.code, foreign.message]).toEqual(["TAMPERED", "TAMPERED: the supplied store does not address the original selected workspace/backend"]);
    } finally { store.close(); }
  });
});

describe("compaction input authentication", () => {
  it("refuses a gapped prefix and a row whose writer signature does not verify", () => {
    const root = workspace(), { rows } = released(root), base = { origins: [rows[1]!.id], mode: "drop" as const, reason: "pressure" };
    expect(() => prepareSurfaceCompaction(root, [rows[0]!, ...rows.slice(2)], base))
      .toThrow("compaction requires an intact single-session signed prefix");
    const forged = rows.map((row, index) => index === 1 ? { ...row, writer_sig: Buffer.alloc(64).toString("base64") } : row);
    expect(() => prepareSurfaceCompaction(root, forged, base)).toThrow(`compaction source ${rows[1]!.id} hash or signature is invalid`);
  });

  it("refuses an automatic receipt that misnames its summarizer", () => {
    const hash = "a".repeat(64);
    const receipt = { v: 2, mode: "replace", reason: "overflow", basis: { sessionId: "s", eventId: "e", eventHash: hash, seq: 1 },
      sources: [{ originEventId: "o", sourceEventId: "o", sourceEventHash: hash, payloadSha256: hash, bytes: 10 }],
      replacedBytes: 10, replacementBytes: 2, savedBytes: 8, measurement: "payload-bytes-not-tokens",
      trigger: { kind: "overflow", contextWindowTokens: 1000, failureEventId: "f", failureCode: "CONTEXT_WINDOW_EXCEEDED" } };
    const summarizer = { requestHeaderEventId: "h", promptVersion: 1, model: "m", claimKind: SUMMARY_CLAIM_KIND, role: "assistant" };
    expect(parseCompactionReceipt(receipt)).toMatchObject({ v: 2, mode: "replace" });
    expect(() => parseCompactionReceipt({ ...receipt, summarizer }))
      .toThrow("an automatic range summary, and only a summary, must name its signed summarizer request");
    expect(() => parseCompactionReceipt({ ...receipt, mode: "summarize", summarizer: { ...summarizer, role: "user" } }))
      .toThrow("an automatic summary is model-written and must never carry the user role");
  });
});
