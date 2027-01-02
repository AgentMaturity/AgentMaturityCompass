import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { issuedLeases } from "../../src/leases/issuedLeases.js";
import { issuedDirectory } from "../../src/leases/leaseIssuance.js";
import { issueLeaseToken } from "../../src/leases/leaseSigner.js";
import { leaseRevocationPaths, revokeLease } from "../../src/leases/leaseStore.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { writeStudioAuditEvent } from "../../src/studio/studioAudit.js";
import { lockVault } from "../../src/vault/vault.js";
import { profileCli } from "../../src/watch/profileCli.js";
import { recordSamples } from "../../src/watch/workspaceProfile.js";
import { initWorkspace } from "../../src/workspace.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
const exitCode = process.exitCode, roots: string[] = [];
afterEach(() => {
  process.exitCode = exitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "signed-history-"));
  roots.push(root);
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_HOME", join(root, "operator"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials.yaml"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_NO_SIGN", "0");
  const workspace = join(root, "workspace");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  return workspace;
}

test("profiler distinguishes missing data, invalid requests, ready samples and a truncated window", async () => {
  const workspace = setup();
  const agent = "sample";
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => { lines.push(line); });
  vi.spyOn(console, "error").mockImplementation((line: string) => { lines.push(line); });
  async function run(command: Parameters<typeof profileCli>[1], options: { json?: boolean; sensitivity?: string; limit?: string }, code: number) {
    lines.length = 0;
    process.exitCode = 0;
    await profileCli(workspace, command, { agent, ...options });
    expect(process.exitCode).toBe(code);
    return lines.join("\n");
  }
  try {
    expect(await run("status", {}, 2)).toContain("No samples yet");
    expect(await run("start", { sensitivity: "unknown" }, 1)).toContain("Choose low, medium or high sensitivity.");
    for (const limit of ["0", "101", "01"]) {
      expect(JSON.parse(await run("anomalies", { json: true, limit }, 1)))
        .toEqual({ state: "error", message: "Choose an alert limit from 1 to 100." });
    }
    const started = await run("start", {}, 0);
    expect(started).toContain("Sensitivity medium");
    expect(started).toContain("does not start a background collector");
    expect(started).toContain("requires 50 timed samples");
    const samples = Array.from({ length: 50 }, (_, i) => ({ eventType: "response", latencyMs: i % 2 ? 20 : 22 }));
    const saved = await recordSamples(workspace, { agentId: agent, events: [...samples,
      { eventType: "response", latencyMs: 8000 }, { eventType: "response", latencyMs: 80000 }] });
    expect(saved.anomalies.length).toBeGreaterThanOrEqual(2);
    const status = await run("status", {}, 0);
    expect(status).toContain("95th percentile latency");
    expect(status).toContain("Signed history " + saved.historyHash);
    const shown = JSON.parse(await run("anomalies", { json: true, limit: "1" }, 0));
    expect(shown).toMatchObject({ provenance: "self_reported", sensitivity: "medium", sampleCount: 52 });
    expect(shown.anomalies).toEqual(saved.anomalies.slice(0, 1));
    expect(await run("anomalies", {}, 0)).toContain(saved.anomalies[0]!.description);
    await recordSamples(workspace, { agentId: agent, events: Array(256).fill({ eventType: "response" }) });
    expect(await run("status", {}, 2)).toContain("Only the newest 256 samples are included.");
  } finally { lockVault(workspace); }
}, LOADED_MS);

test("passes include older signed Studio issuances once, mark revocations and refuse an unreadable revocation list", () => {
  const workspace = setup();
  try {
    const { payload } = issueLeaseToken({ workspace, agentId: "default", ttlMs: 3_600_000, scopes: ["gateway:llm"],
      routeAllowlist: ["/openai"], modelAllowlist: ["*"], maxTokensPerMinute: 5000, maxRequestsPerMinute: 10, maxCostUsdPerDay: null });
    const { leaseId, agentId, issuedTs, expiresTs, scopes } = payload;
    const older = "lease_" + randomUUID().replaceAll("-", "");
    const audit = (id: string, expiry: number) => writeStudioAuditEvent({ workspace, agentId, auditType: "CONSOLE_LEASE_ISSUED",
      payload: { leaseId: id, scopes, issuedTs: issuedTs - 1000, expiresTs: expiry } });
    audit(older, expiresTs);
    audit(leaseId, expiresTs);
    audit("lease_" + "0".repeat(32), issuedTs);
    const dir = join(workspace, issuedDirectory);
    writeFileSync(join(dir, "notes.txt"), "ignored");
    const initial = issuedLeases(workspace);
    expect(initial).not.toHaveProperty("warning");
    expect(initial.complete).toBe(false);
    expect(initial.leases).toEqual([{ leaseId, agentId, scopes, expiresTs, revoked: false },
      { leaseId: older, agentId, scopes, expiresTs, revoked: false }]);
    revokeLease(workspace, leaseId, "End access");
    expect(issuedLeases(workspace).leases.map(row => row.revoked)).toEqual([true, false]);
    writeFileSync(join(dir, "copy.json"), readFileSync(join(dir, leaseId + ".json")));
    const damaged = () => {
      const { warning, leases } = issuedLeases(workspace);
      expect(leases.map(row => row.leaseId)).toEqual([leaseId, older]);
      return warning;
    };
    expect(damaged()).toBe("AMC could not check every pass record.");
    unlinkSync(join(dir, "copy.json"));
    expect(damaged()).toBeUndefined();
    writeFileSync(join(dir, "broken.json"), "{");
    expect(damaged()).toBe("AMC could not check every pass record.");
    unlinkSync(join(dir, "broken.json"));
    // A pass that somebody wrote into the ledger file later has no valid signature. It is reported, never listed.
    const forged = "lease_" + "f".repeat(32);
    audit(forged, expiresTs);
    expect(issuedLeases(workspace).leases.map(row => row.leaseId)).toContain(forged);
    const ledger = openLedger(workspace);
    try {
      ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
      ledger.db.prepare("UPDATE evidence_events SET meta_json=replace(meta_json,'gateway:llm','toolhub:execute') WHERE meta_json LIKE ?")
        .run("%" + forged + "%");
    } finally { ledger.close(); }
    expect(damaged()).toBe("AMC could not check every pass record.");
    writeFileSync(leaseRevocationPaths(workspace).file, "{}");
    expect(() => issuedLeases(workspace)).toThrow("Check revoked passes.");
  } finally { lockVault(workspace); }
}, LOADED_MS);
