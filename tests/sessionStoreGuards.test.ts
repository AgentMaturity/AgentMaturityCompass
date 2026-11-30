import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { openNativeStartStore } from "../src/session/sessionNativeStart.js";
import { SessionService } from "../src/session/sessionService.js";
import { resumeSession } from "../src/session/sessionResume.js";
import { sha256Hex } from "../src/utils/hash.js";
import { prepareSurfaceCompaction } from "../src/session/surfaceCompaction.js";
import { compactReleasedSession, inspectSessionCompaction, withReleasedNativeWriter } from "../src/session/sessionCompactionWorkflow.js";

const roots: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-store-guards-")));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  return root;
}

const START = { runtime: "claude", binaryPath: "/bin/true", binarySha256: "0".repeat(64) } as const;
const HEAD = "a".repeat(64);

describe("session store guards", () => {
  it.each(["sqlite", "jsonl"] as const)("a closed %s store refuses every read", backend => {
    const store = openSessionEventStore(workspace(), backend);
    store.close();
    const name = backend === "sqlite" ? "SqliteSessionEventStore" : "JsonlSessionEventStore";
    expect(() => store.readSessionEvents("any")).toThrow(`${name} used after close()`);
    expect(() => store.readSessionRecord("any")).toThrow(`${name} used after close()`);
  });

  it.each(["sqlite", "jsonl"] as const)("a native %s writer refuses to start a session other than the one it is bound to", backend => {
    const { store } = openNativeStartStore(workspace(), backend, "bound-session");
    try {
      expect(() => store.startSession({ ...START, sessionId: "other-session" })).toThrow("The native writer is bound to a different session.");
      expect(store.readSessionRecord("other-session")).toBeNull();
    } finally { store.close(); }
  });
});

describe("released-session compaction input checks", () => {
  const base = { workspace: "/nonexistent-workspace", sessionId: "s", expectedHeadHash: HEAD, originEventIds: ["e"], reason: "r" };

  it("refuses malformed edits before it reads the workspace", () => {
    expect(() => compactReleasedSession({ ...base, mode: "summarize", expectedHeadHash: "not-a-hash" }))
      .toThrow("--expect-head must be the hash returned by --list");
    expect(() => compactReleasedSession({ ...base, mode: "rewrite" as unknown as "drop" })).toThrow("Unsupported compaction mode");
    expect(() => compactReleasedSession({ ...base, mode: "drop", replacement: "x" })).toThrow("Drop does not accept replacement text");
    expect(() => compactReleasedSession({ ...base, mode: "replace", summaryRole: "user" }))
      .toThrow("A summary role applies only to range summaries");
  });

  it("passes a closed session's own refusal through without acquiring its writer", () => {
    const root = workspace(), service = new SessionService(root);
    service.open({ agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
    const sessionId = service.sessionId;
    service.close({ reason: "complete" });
    const store = openSessionEventStore(root, undefined, { readOnly: true });
    const rows = (() => { try { return store.readSessionEvents(sessionId); } finally { store.close(); } })();
    let applied = false;
    expect(() => withReleasedNativeWriter(root, sessionId, rows, rows.at(-1)!.id, "no change applied", () => { applied = true; }))
      .toThrow(`session ${sessionId} is sealed; fork it to continue from it`);
    expect(applied).toBe(false);
  });

  it("refuses to inspect a session the workspace does not hold", () => {
    expect(() => inspectSessionCompaction(workspace(), "missing-session")).toThrow("No session missing-session exists in this workspace");
  });
});

describe("JSONL continuation without orphan isolation", () => {
  it("re-authenticates the full history under the writer lock and resumes the released session", () => {
    const root = workspace();
    vi.stubEnv("AMC_HOME", join(root, "operator-home"));
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", `${root}-control-checkpoints`);
    roots.push(`${root}-control-checkpoints`);
    const open = { agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") };
    const first = new SessionService(root, openSessionEventStore(root, "jsonl"));
    first.open(open); first.startTurn({ trigger: "user" }); first.recordUserMessage("original");
    first.endTurn({ reason: "complete" }); first.sealTurn(); first.releaseWithoutClosing();
    const claimant = { pid: process.pid, hostId: hostname(), bootId: "coverage-jsonl", startedAt: Date.now() };
    const { service, report } = resumeSession({ workspace: root, sessionId: first.sessionId, ...open, claimant }, { allowUnrelatedOrphans: false });
    try {
      expect(report).toMatchObject({ verdict: "RESUMED", sessionId: first.sessionId });
      expect(report.orphanSessions).toBeUndefined();
      expect(service.sessionId).toBe(first.sessionId);
    } finally { service.disposeWithoutClosing(); }
  });
});

describe("session service lifecycle guards", () => {
  const OPEN = { agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") };

  it("refuses out-of-order use of a session service", () => {
    const root = workspace(), service = new SessionService(root);
    expect(() => service.sessionId).toThrow("SessionService.sessionId read before open()");
    service.open(OPEN);
    try {
      expect(() => service.stampEveryRow({ lane: "late" })).toThrow("A session row stamp is set once, before the session opens.");
      expect(() => service.attach({} as never)).toThrow("SessionService.attach called on an opened service");
      service.startTurn({ trigger: "user" });
      expect(() => service.recordResumeEvent("tool/reconciled", {})).toThrow("SessionService.recordResumeEvent: tool/reconciled is recorded between turns");
      expect(() => service.releaseWithoutClosing()).toThrow("SessionService.releaseWithoutClosing: a turn is still open; seal it first");
    } finally { service.disposeWithoutClosing(); }
  });
});

describe("surface compaction preparation refusals", () => {
  const OPEN = { agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") };

  it("refuses an unbounded reason, an unknown role, a user-role automatic summary and an empty history", () => {
    const root = workspace(), base = { origins: ["e"], mode: "summarize" as const, reason: "pressure" };
    expect(() => prepareSurfaceCompaction(root, [], { ...base, reason: " " })).toThrow("compaction requires a bounded reason");
    expect(() => prepareSurfaceCompaction(root, [], { ...base, summaryRole: "system" as never })).toThrow("compaction summary role must be user or assistant");
    expect(() => prepareSurfaceCompaction(root, [], { ...base, mode: "replace", automatic: { summarizer: {} } as never }))
      .toThrow("an automatic summary is model-written and is never inserted with the user role");
    expect(() => prepareSurfaceCompaction(root, [], base)).toThrow("compaction requires an existing session head");
  });

  it("refuses to rewrite a tool call's arguments and an automatic summary over user text", () => {
    const root = workspace(), service = new SessionService(root);
    service.open(OPEN);
    try {
      service.startTurn({ trigger: "user" }); service.recordUserMessage("inspect the file"); service.startStep();
      service.recordToolCall({ toolCallId: "call-1", toolName: "fs.read", dispatch: "native", parentToken: null, args: "{}" });
      service.recordToolResult({ toolCallId: "call-1", outcome: "OK", content: "output", exitCode: 0, timedOut: false, denied: false });
      service.endStep({ stopReason: "tool_use", usage: null }); service.endTurn({ reason: "complete" }); service.sealTurn();
      const entries = service.liveSurfaceEntries(), events = service.readEvents();
      const toolUse = entries.find(entry => entry.kind === "tool_use")!, user = entries.find(entry => entry.role === "user")!;
      expect(() => prepareSurfaceCompaction(root, events, { origins: [toolUse.originEventId], mode: "replace", replacement: "{}", reason: "pressure" }))
        .toThrow("single-entry compaction cannot rewrite executable tool arguments or image bytes");
      expect(() => prepareSurfaceCompaction(root, events, { origins: [user.originEventId], mode: "summarize", replacement: "summary",
        summaryRole: "assistant", reason: "pressure", automatic: { trigger: "threshold", summarizer: {} } as never }))
        .toThrow("an automatic summary replaces only assistant and tool content; user and system messages stay verbatim");
    } finally { service.disposeWithoutClosing(); }
  });

  it("refuses to compact the system prompt", () => {
    const root = workspace(), service = new SessionService(root);
    service.open(OPEN);
    try {
      const system = service.recordSystemPrompt("System instructions.");
      expect(() => prepareSurfaceCompaction(root, service.readEvents(), { origins: [system.eventId], mode: "replace", replacement: "x", reason: "pressure" }))
        .toThrow("system prompts cannot be compacted through conversation history");
    } finally { service.disposeWithoutClosing(); }
  });
});
