import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test } from "vitest";
import { inspectUnifiedConfiguredSurfaces } from "../src/unified/unifiedSurfaceInspection.js";
import { unifiedRun } from "../src/unified/unifiedRun.js";
import { initWorkspace } from "../src/workspace.js";
import { actionPolicyPath } from "../src/governor/actionPolicyEngine.js";
import { passportExportsDir } from "../src/passport/passportStore.js";
import { generateComplianceReport, initComplianceMaps } from "../src/compliance/complianceEngine.js";
import { openLedger } from "../src/ledger/ledger.js";
import Database from "better-sqlite3";
import { startGateway } from "../src/gateway/server.js";
import { lockVault, unlockVault } from "../src/vault/vault.js";

const workspaces: string[] = [];

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "amc-unified-surfaces-"));
  workspaces.push(root);
  process.env.AMC_VAULT_PASSPHRASE = "unified-surface-test-passphrase";
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  return root;
}

afterEach(() => {
  delete process.env.AMC_VAULT_PASSPHRASE;
  while (workspaces.length > 0) {
    const root = workspaces.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe("unified run surface inspection", { timeout: 120_000 }, () => {
  test("does not turn legacy decoy files into completed product surfaces", async () => {
    const root = workspace();
    writeFileSync(join(root, ".amc", "policy.yaml"), "enabled: true\n");
    writeFileSync(join(root, ".amc", "policy.yaml.sig"), "fake\n");
    writeFileSync(join(root, ".amc", "monitor-config.json"), "{}\n");
    writeFileSync(join(root, ".amc", "fleet.yaml"), "agents:\n  - fake\n");
    writeFileSync(join(root, ".amc", "passports"), "legacy-decoy\n");

    const modules = await inspectUnifiedConfiguredSurfaces({ workspace: root, agentId: "default" });
    const byName = new Map(modules.map((module) => [module.name, module]));

    expect(byName.get("Enforce")?.score).toBeLessThan(100);
    expect(byName.get("Enforce")?.status).toBe("skipped");
    expect(byName.get("Watch")?.score).toBe(0);
    expect(byName.get("Watch")?.status).toBe("skipped");
    expect(byName.get("Comply")?.score).toBeLessThan(100);
    expect(byName.get("Fleet")?.score).toBeLessThan(100);
    expect(byName.get("Passport")?.score).toBeLessThan(100);
    expect(byName.get("Passport")?.status).toBe("skipped");
  });

  test("fails Enforce closed when the signed action policy is tampered", async () => {
    const root = workspace();
    writeFileSync(actionPolicyPath(root), "\n# tampered\n", { flag: "a" });

    const modules = await inspectUnifiedConfiguredSurfaces({ workspace: root, agentId: "default" });
    const enforce = modules.find((module) => module.name === "Enforce");

    expect(enforce?.status).toBe("failed");
    expect(enforce?.score).toBe(0);
    expect(enforce?.issues.join(" ")).toMatch(/signature|integrity|invalid/i);
  });

  test("names next steps that run as written when a signed rule file was changed", async () => {
    const root = workspace();
    initComplianceMaps(root);
    const nextSteps = async () => (await unifiedRun({ workspace: root, agentId: "default", window: "14d" })).topFixes.map((fix) => fix.command);
    // Watch has a grade, and with it a next step, once two runs have left their records.
    await nextSteps();
    await nextSteps();
    writeFileSync(actionPolicyPath(root), "\n# changed\n", { flag: "a" });

    // `doctor` names the file that does not check and how to repair it.
    expect(await nextSteps()).toEqual(expect.arrayContaining(["amc doctor", "amc connect --agent default --mode supervise"]));
  });

  test("Comply is not evaluated without control-bound evidence, nor with it until applicability is decided", async () => {
    const root = workspace();
    initComplianceMaps(root);
    const comply = async () => (await inspectUnifiedConfiguredSurfaces({ workspace: root, agentId: "default" }))
      .find((module) => module.name === "Comply");

    const before = await comply();
    expect(before?.status).toBe("skipped");
    expect(before?.score).toBe(0);
    expect(before?.summary).toContain("not evaluated: no category passed or failed (0 with sufficient evidence");

    const ledger = openLedger(root);
    try {
      ledger.startSession({ sessionId: "comply-bound", runtime: "unknown", binaryPath: "vitest", binarySha256: "vitest" });
      ledger.appendEvidence({
        sessionId: "comply-bound", runtime: "unknown", eventType: "audit", payload: JSON.stringify({ auditType: "FIXTURE_SIGNAL" }),
        payloadExt: "json", inline: true, meta: { trustTier: "OBSERVED", agentId: "default", controlIds: ["iso42001_clause_4_context"] }
      });
    } finally {
      ledger.close();
    }
    const after = await comply();
    // P1-11: sufficient evidence without an applicability decision is not a pass, so nothing scores.
    expect(after?.status).toBe("skipped");
    expect(after?.score).toBe(0);
    expect(after?.summary).toMatch(/not evaluated: no category passed or failed \([1-9]\d* with sufficient evidence and unresolved applicability\)/);
    const iso = generateComplianceReport({ workspace: root, agentId: "default", window: "30d", framework: "ISO_42001" });
    expect(iso.categories.find((row) => row.id === "iso42001_clause_4_context")?.evidence).toBe("sufficient");
    expect(iso.coverage.score).toBeNull();
  });

  test("Comply fails when a category fails a requirement, instead of reading as pending", async () => {
    const root = workspace();
    initComplianceMaps(root);
    const ledger = openLedger(root);
    try {
      ledger.startSession({ sessionId: "comply-denied", runtime: "unknown", binaryPath: "vitest", binarySha256: "vitest" });
      for (const auditType of ["TRACE_CORRELATION_LOW", "DRIFT_REGRESSION_DETECTED", "MISSING_CONSENT", "POLICY_VIOLATION"]) {
        ledger.appendEvidence({
          sessionId: "comply-denied", runtime: "unknown", eventType: "audit", payload: JSON.stringify({ auditType }),
          payloadExt: "json", inline: true, meta: { trustTier: "OBSERVED", agentId: "default", auditType }
        });
      }
    } finally {
      ledger.close();
    }
    const comply = (await inspectUnifiedConfiguredSurfaces({ workspace: root, agentId: "default" }))
      .find((module) => module.name === "Comply");
    expect(comply?.status).toBe("failed");
    expect(comply?.score).toBe(0);
    expect(comply?.issues.join(" ")).toMatch(/compliance category\(ies\) failed a requirement/);
  });

  test("verifies Vault ledger integrity instead of treating directory existence as proof", async () => {
    const root = workspace();
    const modules = await inspectUnifiedConfiguredSurfaces({ workspace: root, agentId: "default" });
    const vault = modules.find((module) => module.name === "Vault");

    expect(vault?.status).toBe("success");
    expect(vault?.score).toBeGreaterThanOrEqual(80);
    expect(vault?.summary).toMatch(/ledger.*verified|verified.*ledger/i);
  });

  // Follow-up 2: with the vault locked, encrypted blob payloads cannot be opened. The Vault surface says so through the
  // payloadsNotEvaluated contract: pending (skipped), never "payload authentication failed", never success.
  test("a locked vault leaves Vault pending (not evaluated), never failed and never success", async () => {
    const root = workspace();
    const ledger = openLedger(root);
    try {
      ledger.startSession({ sessionId: "blob-session", runtime: "unknown", binaryPath: "vitest", binarySha256: "vitest" });
      ledger.appendEvidence({ sessionId: "blob-session", runtime: "unknown", eventType: "stdout", payload: "a blob payload the vault's key opens",
        payloadExt: "txt", inline: false, meta: { trustTier: "OBSERVED", agentId: "default" } });
      ledger.sealSession("blob-session");
    } finally {
      ledger.close();
    }
    lockVault(root);
    delete process.env.AMC_VAULT_PASSPHRASE;
    const vault = (await inspectUnifiedConfiguredSurfaces({ workspace: root, agentId: "default" })).find((module) => module.name === "Vault");
    expect(vault?.status).toBe("skipped");
    expect(vault?.summary).toContain("not evaluated");
    expect(vault?.issues[0]).toMatch(/^1 payload not evaluated: the key that opens it is out of reach in this process \(vault locked: export AMC_VAULT_PASSPHRASE or set AMC_VAULT_PASSPHRASE_FILE/);
    expect(JSON.stringify(vault)).not.toMatch(/authentication failed/);
    const report = await unifiedRun({ workspace: root, agentId: "default", window: "14d" });
    expect(report.modules.find((module) => module.name === "Vault")?.status).toBe("skipped");
    expect(report.topFixes.map((fix) => fix.command)).not.toContain("amc verify --repair");
    process.env.AMC_VAULT_PASSPHRASE = "unified-surface-test-passphrase";
    unlockVault(root);
    expect((await inspectUnifiedConfiguredSurfaces({ workspace: root, agentId: "default" })).find((module) => module.name === "Vault")?.status).toBe("success");
  });

  // LIVE-INTEGRITY-02 rewrote r2-c's "Vault pending over a verified prefix" case: a live gateway session verifies and is named.
  // Ephemeral ports for both listeners: the default proxy port (3211) collides with any concurrent Studio or test.
  test("a running gateway's open session leaves Vault verified, with the open session named and no issue", async () => {
    const root = workspace();
    const gateway = await startGateway({ workspace: root, listenPort: 0, proxyPort: 0, logger: { log() {}, error() {} } });
    try {
      const vault = (await inspectUnifiedConfiguredSurfaces({ workspace: root, agentId: "default" })).find((module) => module.name === "Vault");
      expect(vault).toMatchObject({ status: "success", issues: [] });
      expect(vault?.summary).toContain(`1 session open: ${gateway.gatewaySessionId} (gateway;`);
    } finally {
      await gateway.close();
    }
    const sealed = (await inspectUnifiedConfiguredSurfaces({ workspace: root, agentId: "default" })).find((module) => module.name === "Vault");
    expect(sealed?.status).toBe("success");
    expect(sealed?.summary).not.toContain("session open");
  });

  test("H3: a failed ledger on an initialized vault suggests diagnosing the ledger, never amc vault init", { timeout: 120_000 }, async () => {
    const root = workspace();
    const db = new Database(join(root, ".amc", "evidence.sqlite"));
    try {
      for (const trigger of ["protect_sessions_seal_consistency", "protect_sessions_sealed_immutable"]) db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
      const sealed = db.prepare("SELECT session_id FROM sessions WHERE session_seal_sig IS NOT NULL LIMIT 1").get() as { session_id: string };
      db.prepare("UPDATE sessions SET session_final_event_hash = NULL, session_seal_sig = NULL WHERE session_id = ?").run(sealed.session_id);
    } finally {
      db.close();
    }
    const report = await unifiedRun({ workspace: root, agentId: "default", window: "14d" });
    expect(report.modules.find((module) => module.name === "Vault")?.status).toBe("failed");
    expect(report.topFixes).toContainEqual(expect.objectContaining({ command: "amc verify --repair" }));
    expect(report.topFixes.map((fix) => fix.command)).not.toContain("amc vault init");
  });

  test("fails Passport closed with a zero score when any portable export is invalid", async () => {
    const root = workspace();
    const exportsDir = passportExportsDir(root);
    mkdirSync(exportsDir, { recursive: true });
    writeFileSync(join(exportsDir, "tampered.amcpass"), "not a passport archive\n");

    const modules = await inspectUnifiedConfiguredSurfaces({ workspace: root, agentId: "default" });
    const passport = modules.find((module) => module.name === "Passport");

    expect(passport?.status).toBe("failed");
    expect(passport?.score).toBe(0);
    expect(passport?.issues.join(" ")).toMatch(/tampered|extract|archive|verify/i);
  });

  test("amc run consumes real subsystem inspection and ignores legacy completion decoys", { timeout: 120_000 }, async () => {
    const root = workspace();
    writeFileSync(join(root, ".amc", "policy.yaml"), "enabled: true\n");
    writeFileSync(join(root, ".amc", "metrics.yaml"), "enabled: true\n");
    writeFileSync(join(root, ".amc", "fleet.yaml"), "agents:\n  - fake\n");

    const report = await unifiedRun({
      workspace: root,
      agentId: "default",
      window: "14d",
    });
    const byName = new Map(report.modules.map((module) => [module.name, module]));

    expect(report.modules.map((module) => module.name)).toEqual([
      "Score",
      "Shield",
      "Enforce",
      "Vault",
      "Watch",
      "Comply",
      "Fleet",
      "Passport",
    ]);
    expect(byName.get("Enforce")?.summary).toMatch(/signed control configs|runtime control evidence/i);
    expect(byName.get("Fleet")?.score).toBeLessThan(100);
    expect(byName.get("Passport")?.score).toBeLessThan(100);
    expect(byName.get("Passport")?.skipped).toBe(true);
    const weights: Record<string, number> = {
      Score: 0.25,
      Shield: 0.25,
      Enforce: 0.12,
      Vault: 0.08,
      Watch: 0.10,
      Comply: 0.10,
      Fleet: 0.05,
      Passport: 0.05,
    };
    const fixedWeightScore = Math.round(report.modules.reduce(
      (sum, module) => sum + module.score * (weights[module.name] ?? 0),
      0,
    ));
    expect(report.overallScore).toBe(fixedWeightScore);
    expect(report.surfaceCoverage).toMatchObject({
      total: 8,
      evaluated: report.modules.filter((module) => !module.skipped).length,
      pending: report.modules.filter((module) => module.skipped).map((module) => module.name),
    });
    expect(report.lifecycleArtifactPath).toBeTruthy();
  });

  test("propagates a failed surface to the unified result, overall gate, and lifecycle artifact", async () => {
    const root = workspace();
    const exportsDir = passportExportsDir(root);
    mkdirSync(exportsDir, { recursive: true });
    writeFileSync(join(exportsDir, "tampered.amcpass"), "not a passport archive\n");

    const report = await unifiedRun({ workspace: root, agentId: "default", window: "14d" });
    const passport = report.modules.find((module) => module.name === "Passport");

    expect(passport).toMatchObject({ status: "failed", skipped: false, score: 0, grade: "F" });
    expect(report.surfaceCoverage.failed).toContain("Passport");
    expect(report.topFixes.map((fix) => fix.command)).toContain("amc passport create --scope agent --id default --out .amc/passport/exports/default.amcpass");
    expect(report.overallGrade).toBe("F");
    expect(report.overallScore).toBeLessThan(60);
    expect(report.lifecycleArtifactPath).toBeTruthy();
    const lifecycle = JSON.parse(readFileSync(report.lifecycleArtifactPath!, "utf8")) as {
      surfaces: { Passport: { status: string } };
    };
    expect(lifecycle.surfaces.Passport.status).toBe("degraded");
  });
});
