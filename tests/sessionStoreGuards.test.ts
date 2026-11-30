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
import { compactReleasedSession, inspectSessionCompaction } from "../src/session/sessionCompactionWorkflow.js";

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
