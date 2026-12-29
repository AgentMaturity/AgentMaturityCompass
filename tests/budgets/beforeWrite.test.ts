import { randomUUID, verify } from "node:crypto";
import { realpathSync } from "node:fs";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { reserveNativeModelBudget, reserveNativeToolBudget } from "../../src/budgets/nativeBudgetAdmission.js";
import { claimDigestOf, claimRow, claimTest, olderVersionClaims } from "../../src/evolve/evolveSpent.js";
import { Ledger, openLedger } from "../../src/ledger/ledger.js";
import { startNativeSessionService } from "../../src/session/nativeSessionService.js";
import * as startPolicy from "../../src/session/sessionStartPolicy.js";
import type { ToolExecution } from "../../src/tools/toolTypes.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { cleanupMemoryFixtures, memoryWorkspace } from "../helpers/reasoningMemoryFixture.js";

vi.mock("node:crypto", async importOriginal => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  return { ...crypto, verify: vi.fn(crypto.verify) };
});

let workspace: string, writer: Ledger;
beforeEach(() => {
  workspace = realpathSync(memoryWorkspace());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  writer = openLedger(workspace);
});
afterEach(() => {
  vi.restoreAllMocks();
  writer.close();
  lockVault(workspace);
  cleanupMemoryFixtures();
});

function addHistory(count = 300) {
  const sessionId = randomUUID();
  writer.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
  const rows = writer.appendEvidenceBatch(Array.from({ length: count }, () => ({
    sessionId, runtime: "amc" as const, eventType: "audit" as const, meta: { auditType: "FIXTURE" }
  })), { autoLink: false });
  writer.sealSession(sessionId);
  return rows;
}

// Interleave a separate connection just before SQLite takes the reservation's actual write lock.
function beforeLock(work: () => void): void {
  const prototype = Object.getPrototypeOf(writer.db.prepare("SELECT 1")) as Database.Statement;
  const run = prototype.run;
  const spy = vi.spyOn(prototype, "run").mockImplementation(function (this: Database.Statement, ...args: unknown[]) {
    if (this.database.name === writer.db.name && this.source === "BEGIN IMMEDIATE") {
      spy.mockRestore();
      work();
    }
    return run.apply(this, args);
  });
}

function reserve(peek = false): string | undefined {
  const execution = { workspace, token: "first", callId: "call", name: "fs.read", agentId: "default",
    actionClass: "READ_ONLY", effectiveMode: peek ? "SIMULATE" : "EXECUTE", ...(peek ? { preApproval: { mode: "EXECUTE" } } : {}) };
  return reserveNativeToolBudget(execution as ToolExecution, "tool-guard-default");
}

test("a tool reservation names the busy folder without making a promise about earlier requests", () => {
  writer.db.exec("BEGIN IMMEDIATE");
  try {
    expect(reserve()).toBe("Another program is writing to this folder's records. Your question may already have gone to the AI. Look on the page Evidence first. Try again when the other program finishes.");
  } finally { writer.db.exec("ROLLBACK"); }
});

test("cold tool admission computes row signatures ahead and checks the records again at each look", () => {
  const hashes = new Set(addHistory().map(row => row.eventHash));
  vi.mocked(verify).mockClear();
  const checks = () => vi.mocked(verify).mock.calls.filter(([, bytes]) => Buffer.isBuffer(bytes) && hashes.has(bytes.toString("hex"))).length;
  const reads = vi.spyOn(Ledger.prototype, "getAllEvents");
  let before = -1;
  beforeLock(() => { before = checks(); });
  expect(reserve(true)).toBeUndefined();
  expect(before).toBe(hashes.size);
  expect(checks()).toBe(before);
  expect(reads).toHaveBeenCalledTimes(2);
  addHistory(10);
  reads.mockClear();
  expect(reserve()).toBeUndefined();
  expect(reads).toHaveBeenCalledTimes(1);
  addHistory();
  reads.mockClear();
  expect(reserve(true)).toBeUndefined();
  expect(reads).toHaveBeenCalledTimes(2);
});

test.each(["before", "between"] as const)("a changed row %s checks stops the action at that row", when => {
  const id = addHistory()[10]!.id;
  const change = () => {
    writer.db.exec("DROP TRIGGER protect_evidence_immutable");
    writer.db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE id = ?").run(id);
  };
  if (when === "before") change(); else beforeLock(change);
  expect(reserve()).toBe(`Budget evidence signature or hash is invalid (row ${id})`);
});

test("a missing row between checks stops the action at the next row", () => {
  const rows = addHistory();
  beforeLock(() => {
    writer.db.exec("DROP TRIGGER no_delete_evidence");
    writer.db.prepare("DELETE FROM evidence_events WHERE id = ?").run(rows[10]!.id);
  });
  expect(reserve()).toBe(`Budget evidence chain is incomplete (row ${rows[11]!.id})`);
});

test("a second writer can take a reservation before the lock and only that one counts", () => {
  addHistory();
  let other: string | undefined = "no reservation";
  beforeLock(() => { other = reserve(); });
  expect(reserve()).toBe("native dispatch was already reserved");
  expect(other).toBeUndefined();
  expect(writer.getAllEvents().filter(row => row.session_id.startsWith("native-budget-"))).toHaveLength(1);
});

test("a model request checks the history once when the full start already read it", () => {
  addHistory();
  vi.spyOn(startPolicy, "startAuthenticationPolicy").mockReturnValue({ mode: "full", reason: "workspace-config" });
  const session = startNativeSessionService(workspace, { sessionId: randomUUID(), agentId: "default", harnessVersion: "fixture",
    compositionDigest: "c", policyDigest: "p" });
  try {
    const prompt = session.recordSystemPrompt("Read the folder").eventId;
    const { headerEventId } = session.recordRequestHeader({ providerId: "openai", model: "fixture", encoderId: "openai-chat",
      encoderVersion: 3, params: {}, systemPromptEventId: prompt, toolSchema: null, projectionCutoffEventId: prompt,
      projectionDigest: "fixture", sourceEventIds: [prompt], requestBytes: "{}" });
    const reads = vi.spyOn(Ledger.prototype, "getAllEvents");
    reserveNativeModelBudget(session, headerEventId);
    expect(reads).toHaveBeenCalledTimes(1);
  } finally { session.close({ reason: "completed" }); }
});

test("a trial rechecks claims after another writer takes a case", () => {
  addHistory();
  const claim = { loopId: "loop", winnerPersonaDigest: "w", baselinePersonaDigest: "b", route: {}, attemptSettings: {},
    testDigests: ["case"], testPromptDigests: ["prompt"] };
  const reads = vi.spyOn(Ledger.prototype, "getAllEvents");
  let before = 0;
  beforeLock(() => {
    before = reads.mock.calls.length;
    expect(claimTest(workspace, claim)).toMatchObject({ ok: true });
  });
  expect(claimTest(workspace, claim)).toEqual({ ok: false, spent: ["case", "prompt"] });
  expect(before).toBe(1);
  expect(claimRow(workspace, claimDigestOf(claim))?.meta.loopId).toBe("loop");
  expect(olderVersionClaims(workspace)).toBe(0);
});

test("a full session start checks cold rows ahead and still refuses a change at the lock", () => {
  const id = addHistory()[10]!.id;
  vi.spyOn(startPolicy, "startAuthenticationPolicy").mockReturnValue({ mode: "full", reason: "workspace-config" });
  const reads = vi.spyOn(Ledger.prototype, "getAllEvents");
  let before = 0;
  beforeLock(() => {
    before = reads.mock.calls.length;
    writer.db.exec("DROP TRIGGER protect_evidence_immutable");
    writer.db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE id = ?").run(id);
  });
  expect(() => startNativeSessionService(workspace, { sessionId: randomUUID(), agentId: "default", harnessVersion: "fixture",
    compositionDigest: "c", policyDigest: "p" })).toThrow(`Event ${id} writer signature invalid`);
  expect(before).toBeGreaterThan(0);
  expect(reads.mock.calls.length).toBeGreaterThan(before);
});
