import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { openLedger, verifyLedgerIntegrity } from "../../src/ledger/ledger.js";
import { createIncidentStore } from "../../src/incidents/incidentStore.js";
import { attempt } from "../../src/keys/provider.js";
import { runKillSwitchDrill } from "../../src/runtime/killSwitchDrill.js";
import { createBackup, verifyBackup } from "../../src/ops/backup/backupEngine.js";
import { startMetricsServer } from "../../src/ops/metrics/metricsServer.js";
import { recordHttpRequestMetric } from "../../src/ops/metrics/metricsMiddleware.js";
import { resetMetricsRegistry } from "../../src/ops/metrics/metricsRegistry.js";
import { pinWorkspaceMonitor, workspaceKeyTrust } from "../helpers/trustContext.js";
import { lockVault } from "../../src/vault/vault.js";

test("an authorized scrape distinguishes missing, verified, failed and unresolved work without payload labels", async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-recovery-metrics-"));
  const workspace = join(root, "source");
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_METRICS_STATE_DIR", join(root, "metrics"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "metrics-test-vault");
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", "metrics-test-backup");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  const server = await startMetricsServer({ workspace, host: "127.0.0.1", port: 0 });
  const scrape = async () => {
    // One connection for each scrape: the work between two of them can outlast an idle connection.
    const r = await fetch("http://127.0.0.1:" + server.port + "/metrics", { headers: { connection: "close" } });
    expect(r.status).toBe(200);
    return r.text();
  };
  try {
    expect(await scrape()).toContain("amc_last_good_backup_age_seconds -1");
    expect(verifyLedgerIntegrity(workspace).ok).toBe(true);
    expect(await scrape()).toContain("amc_last_verification_success -1");
    const run = (...args: string[]) => spawnSync(process.execPath, [resolve("dist/cli.js"), "verify", "--json", ...args],
      { cwd: workspace, encoding: "utf8" });
    const passed = run();
    expect(passed.status, passed.stderr + passed.stdout).toBe(0);
    const { outFile } = createBackup({ workspace, outFile: join(root, "ok.amcbackup") });
    const check = verifyBackup({ backupFile: outFile, checkpointWorkspace: workspace, trust: workspaceKeyTrust(workspace) });
    expect(check.ok, check.errors.join(" ")).toBe(true);
    resetMetricsRegistry();
    const healthy = await scrape();
    expect(healthy).toContain("amc_last_verification_success 1");
    expect(healthy).toMatch(/amc_last_verification_timestamp_seconds [1-9]\d+/);
    expect(healthy).toMatch(/amc_last_good_backup_age_seconds \d+/);
    expect(healthy).toContain("amc_open_outcome_unknown 0");
    await expect(attempt("aws-kms", "describe", async () => { throw Error("private fixture"); })).rejects.toThrow();
    recordHttpRequestMetric("/auth/login", "POST", 429, 0);
    recordHttpRequestMetric("/cli/exec", "POST", 403, 0);
    await runKillSwitchDrill({ workspace, actions: 1 });
    const ledger = openLedger(workspace);
    try {
      createIncidentStore(ledger.db).initTables();
      ledger.db.exec(`CREATE TEMP TRIGGER fail_detector BEFORE INSERT ON incidents
        BEGIN SELECT RAISE(ABORT, 'private fixture'); END`);
      ledger.startSession({ sessionId: "alert", runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
      ledger.appendEvidence({ sessionId: "alert", runtime: "unknown", eventType: "audit", payload: "{}", inline: true,
        meta: { agentId: "default", auditType: "DRIFT_REGRESSION_DETECTED", driftAdvisoryId: "alert" } });
      ledger.sealSession("alert");
      ledger.db.exec(`INSERT INTO action_executions
        (execution_id,workspace_id,agent_id,tool_name,action_class,state,created_ts,updated_ts,last_receipt_digest)
        VALUES ('test','fixture','private fixture','test','test','outcome_unknown',1,1,'fixture')`);
    } finally { ledger.close(); }
    expect(run("--expect-monitor", "0".repeat(64)).status).not.toBe(0);
    verifyLedgerIntegrity(workspace);
    const body = await scrape();
    expect(body).toContain("amc_last_verification_success 0");
    expect(body).toContain("amc_open_outcome_unknown 1");
    expect(body).toContain("amc_key_provider_errors_total 1");
    for (const kind of ["privileged_refusal", "login_lockout", "detector_failure", "kill_switch_change"]) {
      expect(body).toContain('amc_security_events_total{kind="' + kind + '"} ' + (kind === "kill_switch_change" ? 2 : 1));
    }
    expect(body).not.toContain("private fixture");
    expect(body).not.toContain(workspace);
  } finally {
    await server.close();
    lockVault(workspace);
    resetMetricsRegistry();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 90000);
