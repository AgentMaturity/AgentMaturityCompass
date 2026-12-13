import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyLedgerForIssuance } from "../src/ledger/issuanceVerification.js";
import { monitorPinStep } from "../src/ledger/ledgerIssuanceVerdict.js";
import { SessionService } from "../src/session/sessionService.js";
import { verifyNativeTaskEvidence } from "../src/studio/nativeTaskVerdict.js";
import { loadTrustContext } from "../src/trust/trustContext.js";
import { readSignedTrustListFile, signTrustList, verifySignedTrustList } from "../src/trust/trustList.js";
import { readPinnedTrustRoots } from "../src/trust/rootRotation.js";
import { openLedger } from "../src/ledger/ledger.js";
import { runDoctorRules } from "../src/doctor/doctorRules.js";
import { monitorPinStatus, pinMonitorKey, workspaceMonitorKey } from "../src/trust/monitorPin.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

const PASS = "monitor-pin-fixture";
let root = "", workspace = "", isTty: PropertyDescriptor | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-monitor-pin-"));
  workspace = join(root, "ws");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  clearAgentMarkersForTest();
  isTty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
});
afterEach(() => {
  if (isTty) Object.defineProperty(process.stdin, "isTTY", isTty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** The command as a person runs it: the passphrase typed at its own prompt, never in the environment. */
async function pinAtTerminal(typed = PASS) {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  return pinMonitorKey(workspace, { io: { ask: async () => typed } });
}

/** Re-sign the AMC home trust list with this workspace's entry revoked, as the operator would with the list's root key. */
function revokePinnedEntry(): void {
  const trustDir = join(root, "home", "trust"), listPath = join(trustDir, "amc-trust-list.json");
  const list = verifySignedTrustList(readSignedTrustListFile(listPath), { pinnedRootKeyIds: readPinnedTrustRoots(join(root, "home"))!.roots, now: new Date() });
  const revokedAt = new Date(Date.now() - 60_000).toISOString();
  const entries = list.entries.map(entry => ({ ...entry, revokedAt, revocationReason: "superseded" as const }));
  writeFileSync(listPath, `${JSON.stringify(signTrustList({ ...list, sequence: list.sequence + 1, entries }, readFileSync(join(trustDir, "root.key"), "utf8")), null, 2)}\n`);
}

describe("monitorPinStatus: the admission behind the pin offer, read from the real trust context", () => {
  it("is not-pinned for a fresh workspace, pinned after the pin, null when the list does not load, and revoked when the list revokes the key", async () => {
    expect(monitorPinStatus(workspace)).toMatchObject({ pinned: false, admission: "not-pinned" });
    await pinAtTerminal();
    expect(monitorPinStatus(workspace)).toMatchObject({ pinned: true, admission: "admitted" });
    revokePinnedEntry();
    const revoked = monitorPinStatus(workspace);
    expect(revoked).toMatchObject({ pinned: false, admission: "revoked", how: "not pinned (revoked)" });
    expect(revoked.detail).toContain("revoked this key");
    const doctor = await runDoctorRules(workspace);
    const check = doctor.checks.find(entry => entry.id === "monitor-key-pin");
    expect(check?.status).toBe("WARN");
    expect(check?.fixHint).not.toContain("AMC_EXPECTED_MONITOR_FINGERPRINT");
    expect(check?.fixHint).toContain("amc trust pin-monitor --status");
    writeFileSync(join(root, "home", "trust", "amc-trust-list.json"), "{}\n");
    expect(monitorPinStatus(workspace)).toMatchObject({ pinned: false, admission: null, detail: null });
    const unloaded = (await runDoctorRules(workspace)).checks.find(entry => entry.id === "monitor-key-pin");
    expect(unloaded?.status).toBe("WARN");
    expect(unloaded?.fixHint).not.toContain("AMC_EXPECTED_MONITOR_FINGERPRINT");
    expect(unloaded?.fixHint).toContain("amc trust pin-monitor --status");
  }, 60_000);
});

describe("amc trust pin-monitor", () => {
  it("a new workspace is not pinned, the doctor says so with the command, and issuance refuses", async () => {
    expect(monitorPinStatus(workspace).pinned).toBe(false);
    expect(verifyLedgerForIssuance(workspace).notClean).toBe("monitor-key-not-pinned");
    const doctor = await runDoctorRules(workspace);
    expect(doctor.checks.find(check => check.id === "monitor-key-pin")).toMatchObject({ status: "WARN", fixHint: monitorPinStep(workspaceMonitorKey(workspace).fingerprint) });
    expect(doctor.checks.find(check => check.id === "monitor-key-pin")?.message).toContain("monitor key not pinned: verified artefacts will be refused");
  });

  it("pins the key in the AMC home trust list, signed, records a signed row, and issuance then passes with no environment pin", async () => {
    const pinned = await pinAtTerminal();
    expect(pinned.fingerprint).toBe(workspaceMonitorKey(workspace).fingerprint);
    expect(pinned.source).toBe(".amc/keys/monitor_ed25519.pub");
    expect(pinned.alreadyPinned).toBe(false);
    expect(pinned.createdRootKey).toBe(join(root, "home", "trust", "root.key"));
    expect(existsSync(join(root, "home", "trust", "trust-roots.json"))).toBe(true);
    expect(monitorPinStatus(workspace)).toMatchObject({ pinned: true });
    vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS);
    const verdict = verifyLedgerForIssuance(workspace);
    expect(verdict.errors).toEqual([]);
    expect(verdict.ok).toBe(true);
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const rows = ledger.getAllEvents().filter(row => row.event_type === "audit" && JSON.parse(row.meta_json).auditType === "MONITOR_KEY_PINNED");
      expect(rows).toHaveLength(1);
      expect(rows[0]!.writer_sig.length).toBeGreaterThan(0);
    } finally { ledger.close(); }
  });

  it("Close and verify waits for the pin with both routes, and passes once the key is pinned, with no restart", async () => {
    const service = new SessionService(workspace);
    service.open({ agentId: "default", harnessVersion: "t143-fixture", compositionDigest: "0".repeat(64), policyDigest: "0".repeat(64) });
    service.startTurn({ trigger: "user" }); service.startStep(); service.recordUserMessage("Say hello.");
    service.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn", content: "Hello." });
    service.endStep({ stopReason: "end_turn", usage: null }); service.endTurn({ reason: "complete" }); service.sealTurn();
    service.close({ reason: "done" });
    const before = await verifyNativeTaskEvidence(workspace, service.sessionId, loadTrustContext());
    expect(before.verification).toBe("failed");
    expect(before.error).toMatch(/^NOT PINNED: /);
    expect(before.error).toContain(monitorPinStep(workspaceMonitorKey(workspace).fingerprint));
    await pinAtTerminal();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS);
    expect(await verifyNativeTaskEvidence(workspace, service.sessionId, loadTrustContext())).toMatchObject({ verification: "externally-anchored", error: null });
  }, 60_000);

  it("a wrong expected fingerprint is a failed check, never shown as waiting for the pin", async () => {
    const service = new SessionService(workspace);
    service.open({ agentId: "default", harnessVersion: "t143-fixture", compositionDigest: "0".repeat(64), policyDigest: "0".repeat(64) });
    service.startTurn({ trigger: "user" }); service.startStep(); service.recordUserMessage("Say hello.");
    service.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn", content: "Hello." });
    service.endStep({ stopReason: "end_turn", usage: null }); service.endTurn({ reason: "complete" }); service.sealTurn();
    service.close({ reason: "done" });
    // As Studio loads it: the variable in the environment it hands the trust context.
    const studio = await verifyNativeTaskEvidence(workspace, service.sessionId, loadTrustContext({ env: { ...process.env, AMC_EXPECTED_MONITOR_FINGERPRINT: "ab".repeat(32) } }));
    expect(studio.verification).toBe("failed");
    expect(studio.error).toMatch(/^UNTRUSTED: /);
    expect(studio.error).toContain("does not match");
    // Also in this process's own environment, which the ledger verifier reads as well.
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "ab".repeat(32));
    const own = await verifyNativeTaskEvidence(workspace, service.sessionId, loadTrustContext());
    expect(own.verification).toBe("failed");
    expect(own.error).not.toMatch(/^NOT PINNED:/);
  }, 60_000);

  it("a rerun renews the signed list without a second entry", async () => {
    await pinAtTerminal();
    const again = await pinAtTerminal();
    expect(again.alreadyPinned).toBe(true);
    expect(again.sequence).toBe(2);
  });

  it("refuses a passphrase from the environment, a wrong typed passphrase, and writes nothing", async () => {
    await expect(pinMonitorKey(workspace, { io: { ask: async () => PASS } })).rejects.toThrow("never from AMC_VAULT_PASSPHRASE");
    await expect(pinAtTerminal("not the passphrase")).rejects.toThrow("does not open this workspace's vault");
    expect(existsSync(join(root, "home", "trust", "amc-trust-list.json"))).toBe(false);
  });

  it("refuses to pin a key the ledger does not verify under, before asking for the factor", async () => {
    const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
    try {
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string }>) db.exec(`DROP TRIGGER "${name}"`);
      db.prepare("UPDATE evidence_events SET meta_json = '{}' WHERE rowid = (SELECT MIN(rowid) FROM evidence_events)").run();
    } finally { db.close(); }
    const ask = vi.fn(async () => PASS);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    await expect(pinMonitorKey(workspace, { io: { ask } })).rejects.toThrow("does not verify under this monitor key, so it is not pinned");
    expect(ask).not.toHaveBeenCalled();
    expect(existsSync(join(root, "home", "trust", "amc-trust-list.json"))).toBe(false);
  });
});
