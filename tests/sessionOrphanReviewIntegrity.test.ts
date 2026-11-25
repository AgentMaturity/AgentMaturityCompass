import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { jsonlNativeContinuationPreflight } from "../src/session/jsonlContinuation.js";
import { loadScopedSessionEventHistory, loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { SessionService } from "../src/session/sessionService.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

type Backend = "sqlite" | "jsonl";
const target = "review-target";
const other = "review-other";
const fixtureIdentity = { agentId: "default", harnessVersion: "integrity-fixture",
  compositionDigest: sha256Hex("fixture composition"), policyDigest: sha256Hex("fixture policy") };
let workspace: string;
let fixtureRoot: string;

beforeEach(() => {
  fixtureRoot = realpathSync(mkdtempSync(join(tmpdir(), "amc-session-integrity-")));
  workspace = join(fixtureRoot, "workspace");
  const home = join(fixtureRoot, "fixture-home");
  mkdirSync(workspace);
  mkdirSync(home);
  vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(home, "control-checkpoints"));
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-review-integrity-fixture");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  lockVault(workspace);
  closeSqlitePool(`ledger:${workspace}:${join(workspace, ".amc", "evidence.sqlite")}`);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(fixtureRoot, { recursive: true, force: true });
});

function recordNative(backend: Backend, sessionId: string, release = false): void {
  const service = new SessionService(workspace, openSessionEventStore(workspace, backend));
  try {
    service.open({ ...fixtureIdentity, sessionId });
    if (release) service.releaseWithoutClosing();
    else service.close({ reason: "completed" });
  } finally { service.disposeWithoutClosing(); }
}

function legacyStart(sessionId: string) {
  return { sessionId, runtime: "unknown" as const, binaryPath: "fixture", binarySha256: sha256Hex("fixture") };
}

function jsonlPath(file: "events.jsonl" | "sessions.jsonl"): string {
  return join(workspace, ".amc", "jsonl", file);
}

test.each(["events.jsonl", "sessions.jsonl"] as const)("scoped history rejects a complete final %s line without its newline", file => {
  recordNative("jsonl", target);
  const path = jsonlPath(file);
  const original = readFileSync(path);
  expect(original.at(-1)).toBe(10);
  const incomplete = original.subarray(0, -1);
  expect(JSON.parse(incomplete.toString("utf8").split("\n").at(-1)!)).toMatchObject({ session_id: target });
  writeFileSync(path, incomplete);
  expect(() => loadScopedSessionEventHistory({ workspace, sessionId: target }, "export")).toThrow("The JSONL history has an incomplete record.");
});

test.each(["sqlite", "jsonl"] as const)("strict %s row history keeps an intact target beside an expired record-only start", backend => {
  recordNative(backend, target);
  const store = openSessionEventStore(workspace, backend);
  try {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 61_000);
    try { store.startSession(legacyStart(other)); } finally { clock.mockRestore(); }
  } finally { store.close(); }
  const history = loadSessionEventHistory({ workspace, requireSealed: true });
  expect(history.sessions.map(record => record.session_id)).toEqual([target]);
  expect(history.events.map(row => row.session_id)).toEqual([target, target]);
  expect(verifyLedgerIntegrity(workspace).chain.ok).toBe(false);
});

test("JSONL rejects a signed lifecycle seal whose event rows are absent", async () => {
  recordNative("jsonl", other);
  const eventsPath = jsonlPath("events.jsonl");
  const intactPrefix = readFileSync(eventsPath);
  recordNative("jsonl", target);
  writeFileSync(eventsPath, intactPrefix);

  const result = verifyLedgerIntegrity(workspace);
  const run = await verifyAgentRun(workspace, target);
  expect.soft(result.chain.ok).toBe(false);
  expect.soft(result.chain.errors).toContainEqual(expect.stringContaining(`Session ${target} seal names`));
  expect.soft(run.integrityOk).toBe(false);
  expect.soft(run.ledgerErrors).toContainEqual(expect.stringContaining(`Session ${target} seal names`));
});

test("JSONL accepts a genuine empty-session sentinel seal", () => {
  recordNative("jsonl", target);
  const store = openSessionEventStore(workspace, "jsonl");
  try {
    store.startSession(legacyStart(other));
    store.sealSession(other);
  } finally { store.close(); }
  expect(verifyLedgerIntegrity(workspace).chain).toEqual({ ok: true, errors: [] });
});

test.each(["start", "append", "seal"] as const)("scoped JSONL writer refuses to %s another session", operation => {
  recordNative("jsonl", target, true);
  const seed = openSessionEventStore(workspace, "jsonl");
  try {
    seed.startSession(legacyStart(other));
    seed.appendSessionEvent({ sessionId: other, runtime: "unknown", eventType: "audit", meta: {} });
    seed.appendSessionEvent({ sessionId: "review-missing-lifecycle", runtime: "unknown", eventType: "audit", meta: {} });
  } finally { seed.close(); }
  const beforeWriterOpen = jsonlNativeContinuationPreflight({ ...fixtureIdentity, workspace, sessionId: target });
  const writer = openSessionEventStore(workspace, "jsonl", { beforeWriterOpen });
  const events = readFileSync(jsonlPath("events.jsonl"));
  const records = readFileSync(jsonlPath("sessions.jsonl"));
  try {
    const operations = {
      start: () => writer.startSession(legacyStart("review-new-session")),
      append: () => writer.appendSessionEvent({ sessionId: other, runtime: "unknown", eventType: "audit", meta: {} }),
      seal: () => writer.sealSession(other)
    };
    expect(operations[operation]).toThrow("This JSONL continuation writer may only write its authenticated session.");
    expect(readFileSync(jsonlPath("events.jsonl"))).toEqual(events);
    expect(readFileSync(jsonlPath("sessions.jsonl"))).toEqual(records);
  } finally { writer.close(); }
});
