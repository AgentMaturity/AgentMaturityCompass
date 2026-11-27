import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyLedgerForIssuance } from "../src/ledger/issuanceVerification.js";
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

describe("amc trust pin-monitor", () => {
  it("a new workspace is not pinned, the doctor says so with the command, and issuance refuses", async () => {
    expect(monitorPinStatus(workspace).pinned).toBe(false);
    expect(verifyLedgerForIssuance(workspace).notClean).toBe("monitor-key-not-pinned");
    const doctor = await runDoctorRules(workspace);
    expect(doctor.checks.find(check => check.id === "monitor-key-pin")).toMatchObject({ status: "WARN", fixHint: "Run: amc trust pin-monitor" });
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
