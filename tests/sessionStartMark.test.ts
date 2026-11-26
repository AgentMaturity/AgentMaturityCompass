/**
 * The session start's machine-local "verified through" mark (src/session/sessionStartMark.ts): the second start on an
 * unchanged store authenticates only the rows written since, damage after the mark or on the marked row refuses, and
 * anything uncertain about the mark takes the full check.
 */
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { initWorkspace, signAmcConfig } from "../src/workspace.js";
import * as managedPolicy from "../src/managed/managedPolicy.js";
import { FULL_START_MAX_AGE_MS } from "../src/session/sessionStartPolicy.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity, verifyNativeSessionStart } from "../src/ledger/ledgerVerification.js";
import * as ledgerVerification from "../src/ledger/ledgerVerification.js";
import { acceptOlderLedgerHead } from "../src/session/ledgerHeadAcceptance.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { printableStartFinding } from "../src/session/startRefusal.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { highWaterPath } from "../src/keys/highWater.js";
import * as highWater from "../src/keys/highWater.js";
import { isLlmError } from "../src/llm/llmFailure.js";
import { SessionService } from "../src/session/sessionService.js";
import { createNativeSessionService, nativeStartNotice } from "../src/session/nativeSessionService.js";
import { lastFullStartReason, lastStartVerification, verifySessionStartHistory } from "../src/session/sessionStartMark.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { lockVault } from "../src/vault/vault.js";
import { sha256Hex } from "../src/utils/hash.js";

const OPEN = { agentId: "default", harnessVersion: "start-mark", compositionDigest: "c", policyDigest: "p" };
const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks();
  for (const root of roots.splice(0)) { lockVault(join(root, "workspace")); rmSync(root, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
});

function workspaceAt(name = "workspace"): string {
  const root = mkdtempSync(join(tmpdir(), "amc-start-mark-")), home = join(root, "home"), workspace = join(root, name);
  roots.push(root); mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("HOME", home); vi.stubEnv("AMC_HOME", home); vi.stubEnv("AMC_VAULT_PASSPHRASE", `start-mark-${randomUUID()}`);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints")); vi.stubEnv("AMC_NO_SIGN", "0");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite"); vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return workspace;
}

function startAndClose(workspace: string): string {
  const session = new SessionService(workspace);
  try { session.open(OPEN); } catch (error) { session.disposeWithoutClosing(); throw error; }
  session.close({ reason: "completed" });
  return session.sessionId;
}

function refusal(open: () => unknown): Error {
  try { open(); } catch (error) { return error as Error; }
  throw new Error("the session start was not refused");
}

const rowCount = (workspace: string) => { const l = openLedger(workspace, { readonly: true }); try { return l.getAllEvents().length; } finally { l.close(); } };
const rowAt = (workspace: string, position: number) => {
  const l = openLedger(workspace, { readonly: true });
  try { return l.db.prepare("SELECT id FROM evidence_events WHERE rowid = ?").pluck().get(position) as string; } finally { l.close(); }
};

/** Appends a sealed legacy control session through the ledger and returns its evidence row id. */
function controlSession(workspace: string, name = `control-${randomUUID()}`): string {
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId: name, runtime: "unknown", binaryPath: "start-mark", binarySha256: sha256Hex("start-mark") });
    const id = ledger.appendEvidence({ sessionId: name, runtime: "unknown", eventType: "audit", payload: "control", payloadExt: "txt", inline: true, meta: { auditType: "START_MARK_CONTROL" } });
    ledger.sealSession(name);
    return id;
  } finally { ledger.close(); }
}

function damageRow(workspace: string, id: string): void {
  const ledger = openLedger(workspace);
  try {
    const trigger = ledger.db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'protect_evidence_immutable'").pluck().get() as string;
    ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
    try { ledger.db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE id = ?").run(id); }
    finally { ledger.db.exec(trigger); }
  } finally { ledger.close(); }
}

function markEntries(): Array<[string, { sequence: number; sha256: string }]> {
  const state = JSON.parse(readFileSync(highWaterPath(), "utf8")) as { entries: Record<string, { sequence: number; sha256: string }> };
  return Object.entries(state.entries).filter(([key]) => key.startsWith("session-start-verified:"));
}

/** Writes `sessions.startAuthentication` into the workspace config, signing it again or leaving the old signature. */
function setStartAuthentication(workspace: string, value: string, sign: boolean): void {
  const path = join(workspace, ".amc", "amc.config.yaml"), config = YAML.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, YAML.stringify({ ...config, sessions: { startAuthentication: value } }));
  if (sign) signAmcConfig(workspace);
}

/** Rewrites this module's mark entries in the machine-local state file (a test of what an altered state does). */
function editStartMarks(change: (key: string) => Record<string, unknown>): void {
  const state = JSON.parse(readFileSync(highWaterPath(), "utf8")) as { entries: Record<string, Record<string, unknown>> };
  const keys = Object.keys(state.entries).filter(key => key.startsWith("session-start-verified:"));
  expect(keys.length).toBe(3);
  for (const key of keys) state.entries[key] = { ...state.entries[key], ...change(key) };
  writeFileSync(highWaterPath(), JSON.stringify(state));
}

const fullFindings = (workspace: string) => verifyNativeSessionStart(workspace, { trust: workspaceSelfTrust(workspace) }).chain.errors;

describe("session start verified mark", () => {
  test("an authentication records the mark, and the next one reads exactly the rows added after it", () => {
    const workspace = workspaceAt();
    const check = () => verifySessionStartHistory(workspace, workspaceSelfTrust(workspace)).chain.ok;
    expect(check()).toBe(true);
    expect(lastStartVerification()).toEqual({ mode: "full", rowsAuthenticated: rowCount(workspace) });
    const before = rowCount(workspace);
    controlSession(workspace); controlSession(workspace); controlSession(workspace);
    expect(check()).toBe(true);
    // The marked row is authenticated again with the rows after it.
    expect(lastStartVerification()).toEqual({ mode: "incremental", rowsAuthenticated: rowCount(workspace) - before + 1 });
    expect(check()).toBe(true);
    expect(lastStartVerification()).toEqual({ mode: "incremental", rowsAuthenticated: 1 });
  });

  test("a start authenticates before its lock, and the repeat under the lock reads no rows on an unchanged store", () => {
    const workspace = workspaceAt();
    startAndClose(workspace); controlSession(workspace);
    startAndClose(workspace);
    expect(lastStartVerification()).toEqual({ mode: "incremental", rowsAuthenticated: 1 });
  });

  test("damage after the mark refuses the start with the same findings as the full check", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const damaged = controlSession(workspace);
    damageRow(workspace, damaged);
    const verdict = verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastStartVerification().mode).toBe("incremental");
    expect(verdict.chain.ok).toBe(false);
    expect([...verdict.chain.errors].sort()).toEqual([...fullFindings(workspace)].sort());
    const error = refusal(() => startAndClose(workspace));
    expect(isLlmError(error) && error.code).toBe("AMC_EVIDENCE_INTEGRITY");
    expect(error.message).toContain(`First failure: Event ${damaged} writer signature invalid`);
  });

  test("a damaged seal on a session sealed after the mark gives the same findings as the full check", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const name = `sealed-${randomUUID()}`;
    controlSession(workspace, name);
    const ledger = openLedger(workspace);
    try {
      const trigger = ledger.db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'protect_sessions_sealed_immutable'").pluck().get() as string;
      ledger.db.exec("DROP TRIGGER protect_sessions_sealed_immutable");
      try { ledger.db.prepare("UPDATE sessions SET session_seal_sig = '00' WHERE session_id = ?").run(name); } finally { ledger.db.exec(trigger); }
    } finally { ledger.close(); }
    const verdict = verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastStartVerification().mode).toBe("incremental");
    expect(verdict.chain.ok).toBe(false);
    expect([...verdict.chain.errors].sort()).toEqual([...fullFindings(workspace)].sort());
  });

  test("damage to the marked row itself refuses the start and names that row", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    // The mark sits at the store's last row when the most recent authentication passed.
    verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    const position = rowCount(workspace), marked = rowAt(workspace, position);
    damageRow(workspace, marked);
    const error = refusal(() => startAndClose(workspace));
    expect(isLlmError(error) && error.code).toBe("AMC_EVIDENCE_INTEGRITY");
    // Upgrade qualification: the finding names the person's step for an older copy restored on purpose, as the "is gone" finding does.
    expect(error.message).toContain(`First failure: Event ${marked} differs from the row this machine verified at position ${position}. `
      + `If you restored an older copy on purpose, run amc session accept-head --reason "<why>" yourself in a terminal. (and 1 more)`);
    expect(fullFindings(workspace)).toContain(`Event ${marked} writer signature invalid`);
  });

  test("a marked row whose content no longer hashes to its own event hash is refused, though its chain fields match the mark", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    controlSession(workspace);
    verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    const position = rowCount(workspace), marked = rowAt(workspace, position);
    const ledger = openLedger(workspace);
    try {
      const trigger = ledger.db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'protect_evidence_immutable'").pluck().get() as string;
      ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
      try { ledger.db.prepare("UPDATE evidence_events SET meta_json = json_set(meta_json, '$.edited', 1) WHERE id = ?").run(marked); }
      finally { ledger.db.exec(trigger); }
    } finally { ledger.close(); }
    const verdict = verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastStartVerification().mode).toBe("incremental");
    expect(verdict.chain.errors).toContain(`Event ${marked} event_hash mismatch`);
    expect(refusal(() => startAndClose(workspace)).message).toContain(`Event ${marked}`);
  });

  test("the workspace's signed setting selects a full check at every start, and an altered signed config does too", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    setStartAuthentication(workspace, "full", true);
    for (const _ of [1, 2]) {
      expect(verifySessionStartHistory(workspace, workspaceSelfTrust(workspace)).chain.ok).toBe(true);
      expect(lastStartVerification().mode).toBe("full");
      expect(lastFullStartReason()).toBe("policy:workspace-config");
    }
    setStartAuthentication(workspace, "incremental", false);
    verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastFullStartReason()).toBe("policy:config-signature-invalid");
    setStartAuthentication(workspace, "incremental", true);
    verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastStartVerification().mode).toBe("incremental");
  });

  test("the organisation floor selects a full check at every start", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    vi.spyOn(managedPolicy, "loadManagedState").mockReturnValue({ state: "active", envelopeSha256: "0".repeat(64), signerKeyIds: [], path: "/managed/policy.json",
      policy: { floor: { sessions: { startAuthentication: "full" } } } } as unknown as ReturnType<typeof managedPolicy.loadManagedState>);
    expect(verifySessionStartHistory(workspace, workspaceSelfTrust(workspace)).chain.ok).toBe(true);
    expect(lastStartVerification().mode).toBe("full");
    expect(lastFullStartReason()).toBe("policy:organisation-floor");
  });

  test("a start runs the full check when the last full pass is older than a day, and only a full pass records that time", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const fullAt = () => markEntries().find(([key]) => key.endsWith(":full"))?.[1].sequence;
    const first = fullAt();
    expect(first).toEqual(expect.any(Number));
    controlSession(workspace);
    verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastStartVerification().mode).toBe("incremental");
    expect(fullAt()).toBe(first);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + FULL_START_MAX_AGE_MS + 60_000);
    verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastStartVerification().mode).toBe("full");
    expect(lastFullStartReason()).toBe("daily-full");
    expect(fullAt()).toBeGreaterThan(first!);
    verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastStartVerification().mode).toBe("incremental");
  });

  test("a start runs one full pass, never two, whether or not the check under the lock can be incremental", () => {
    const fresh = workspaceAt();
    const full = vi.spyOn(ledgerVerification, "verifyNativeSessionStart");
    startAndClose(fresh);
    expect(full).toHaveBeenCalledTimes(1);
    setStartAuthentication(fresh, "full", true);
    full.mockClear();
    startAndClose(fresh);
    expect(full).toHaveBeenCalledTimes(1);
  });

  test("a restored older copy refuses the start and names amc session accept-head, and accepting it starts sessions again", async () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const backup = join(workspace, "..", "evidence-backup.sqlite"), live = join(workspace, ".amc", "evidence.sqlite");
    const copy = openLedger(workspace, { readonly: true });
    try { copy.db.exec(`VACUUM INTO '${backup}'`); } finally { copy.close(); }
    startAndClose(workspace); startAndClose(workspace);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${live}${suffix}`, { force: true });
    copyFileSync(backup, live);
    const error = refusal(() => startAndClose(workspace));
    expect(isLlmError(error) && error.code).toBe("AMC_EVIDENCE_INTEGRITY");
    expect(error.message).toMatch(/First failure: The evidence row this machine verified at position \d+ is gone: the ledger now holds \d+ rows\. If you restored an older copy on purpose, run amc session accept-head --reason "<why>" yourself in a terminal\./);
    // A person runs accept-head at a terminal; this suite may itself run under a coding agent without one.
    clearAgentMarkersForTest();
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    try { expect(await acceptOlderLedgerHead(workspace, "restored the backup on purpose", async () => true)).not.toBeNull(); }
    finally { if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY; }
    expect(startAndClose(workspace)).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("a monitor pin that holds keeps the incremental start, and one that does not takes the full check, which refuses", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", sha256Hex(Buffer.from(getPublicKeyPem(workspace, "monitor"), "utf8")));
    expect(verifySessionStartHistory(workspace, workspaceSelfTrust(workspace)).chain.ok).toBe(true);
    expect(lastStartVerification().mode).toBe("incremental");
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "f".repeat(64));
    const verdict = verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastStartVerification().mode).toBe("full");
    expect(verdict.chain.errors[0]).toMatch(/^trust root: monitor key fingerprint .* does not match the expected/);
  });

  test("a full-pass time in the future counts as stale", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    editStartMarks(key => key.endsWith(":full") ? { sequence: Date.now() + 10 * FULL_START_MAX_AGE_MS } : {});
    verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastFullStartReason()).toBe("daily-full");
  });

  test("a finding that names an event type is shown, and one that names a file path is withheld", () => {
    const kept = "Session s1 cannot verify because its first signed native event is not a session/open.";
    expect(printableStartFinding(kept)).toBe(kept);
    for (const withheld of ["Target profile signature invalid: /Users/someone/ws/.amc/targets/a.target.json", "Missing ~/secret", "Bad file C:\\x\\y"]) {
      expect(printableStartFinding(withheld)).toBe("a finding that amc verify shows in full");
    }
  });

  test("LIMIT: damage before the mark is not noticed at start, and amc verify still fails", () => {
    const workspace = workspaceAt();
    const early = controlSession(workspace);
    startAndClose(workspace);
    controlSession(workspace);
    verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    damageRow(workspace, early);
    // Pins the documented limit (docs/SESSION_RESUME.md, sessionStartMark.ts): the start reads only rows after its mark.
    expect(startAndClose(workspace)).toMatch(/^[0-9a-f-]{36}$/);
    expect(lastStartVerification().mode).toBe("incremental");
    const verdict = verifyLedgerIntegrity(workspace, { trust: workspaceSelfTrust(workspace) });
    expect(verdict.chain.errors).toContain(`Event ${early} writer signature invalid`);
  });

  test("a missing mark takes the full check", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    rmSync(highWaterPath(), { force: true });
    expect(verifySessionStartHistory(workspace, workspaceSelfTrust(workspace)).chain.ok).toBe(true);
    expect(lastStartVerification().mode).toBe("full");
  });

  test("a mark whose sealed-session digest no longer matches takes the full check, which refuses damage before the mark", () => {
    const workspace = workspaceAt();
    const early = controlSession(workspace);
    startAndClose(workspace);
    verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    damageRow(workspace, early);
    editStartMarks(key => key.endsWith(":sessions") ? { sha256: "0".repeat(64) } : {});
    const verdict = verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastStartVerification().mode).toBe("full");
    expect(verdict.chain.errors[0]).toBe(`Event ${early} writer signature invalid`);
    expect(refusal(() => startAndClose(workspace)).message).toContain(`First failure: Event ${early} writer signature invalid`);
  });

  test("a replaced store takes the full check and is not refused for the old store's mark", () => {
    const workspace = workspaceAt();
    startAndClose(workspace); startAndClose(workspace);
    const other = workspaceAt("other");
    startAndClose(other);
    // Same machine, same home: the replaced file starts with another first row, so no mark applies to it.
    vi.stubEnv("AMC_HOME", join(workspace, "..", "home")); vi.stubEnv("HOME", join(workspace, "..", "home"));
    for (const suffix of ["", "-wal", "-shm"]) rmSync(join(workspace, ".amc", `evidence.sqlite${suffix}`), { force: true });
    copyFileSync(join(other, ".amc", "evidence.sqlite"), join(workspace, ".amc", "evidence.sqlite"));
    const verdict = verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    expect(lastStartVerification().mode).toBe("full");
    expect(verdict.chain.errors.some(error => error.includes("differs from the row this machine verified"))).toBe(false);
  });

  test("a mark that cannot be raised (a concurrent start ahead of this one) never fails the start or corrupts the mark", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const raise = vi.spyOn(highWater, "recordHighWater").mockImplementationOnce(() => {
      throw new highWater.AntiRollbackError("ROLLBACK_DETECTED", "a concurrent start recorded a later mark");
    });
    controlSession(workspace);
    expect(startAndClose(workspace)).toMatch(/^[0-9a-f-]{36}$/);
    expect(raise).toHaveBeenCalled();
    raise.mockRestore();
    const damaged = controlSession(workspace);
    damageRow(workspace, damaged);
    const error = refusal(() => startAndClose(workspace));
    expect(error.message).toContain(`First failure: Event ${damaged} writer signature invalid`);
  });

  test("an aged empty start beside the store is named on every start, full or incremental", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const ledger = openLedger(workspace);
    try { ledger.startSession({ sessionId: "aged-empty-start", runtime: "unknown", binaryPath: "start-mark", binarySha256: sha256Hex("start-mark") }); }
    finally { ledger.close(); }
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    const notices = [1, 2].map(() => {
      const sessionId = randomUUID(), service = createNativeSessionService(workspace, sessionId);
      try { service.open({ ...OPEN, sessionId }); const notice = nativeStartNotice(service); service.close({ reason: "completed" }); return { notice, mode: lastStartVerification().mode }; }
      catch (error) { service.disposeWithoutClosing(); throw error; }
    });
    expect(notices.map(value => value.mode)).toEqual(["incremental", "incremental"]);
    for (const { notice } of notices) expect(notice.orphanSessions?.sessionIds).toEqual(["aged-empty-start"]);
  });
});
