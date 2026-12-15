import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, renameSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import { createBackup, restoreBackup, verifyBackup } from "../src/ops/backup/backupEngine.js";
import { runtimeFirewallStatus, writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { runKillSwitchDrill, signDrillReceipt, verifyDrillReceipt } from "../src/runtime/killSwitchDrill.js";
import { lockVault, unlockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { pinWorkspaceMonitor, workspaceKeyPem, workspaceKeyTrust } from "./helpers/trustContext.js";

let root: string, workspace: string;
const passphrase = "throwaway-recovery-exercise";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-qualification-"));
  workspace = join(root, "source");
  mkdirSync(workspace);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "throwaway-source-vault");
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", passphrase);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
});
afterEach(() => {
  lockVault(workspace);
  lockVault(join(root, "target"));
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

test("offline backup verify refuses signed control history missing external checkpoints", async () => {
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  const trust = workspaceKeyTrust(workspace);
  const { outFile } = createBackup({ workspace, outFile: join(root, "control.amcbackup") });
  const check = verifyBackup({ backupFile: outFile, passphrase, trust });
  expect(check.errors.join(" ")).toMatch(/checkpoint/i);
  expect(check.ok).toBe(false);
  const input = { backupFile: outFile, passphrase, trust, checkpointWorkspace: workspace };
  const withArchive = verifyBackup(input);
  expect(withArchive.ok, withArchive.errors.join(" ")).toBe(true);
  const toDir = join(root, "elsewhere");
  await expect(restoreBackup({ ...input, workspace, toDir })).rejects.toThrow(/checkpoint/i);
  const offline = await restoreBackup({ ...input, workspace, toDir, inspectionSource: workspace });
  expect(offline.trusted).toBe(false);
  expect(offline.warnings.join(" ")).toMatch(/inspection only/i);
  await expect(restoreBackup({ ...input, workspace, toDir, inspectionSource: workspace, force: true })).rejects.toThrow(/new directory/i);
  writeRuntimeFirewallPolicy({ workspace, mode: "block" });
  expect(verifyBackup(input).ok).toBe(false);
  await expect(restoreBackup({ ...input, workspace, toDir: join(root, "stale"), inspectionSource: workspace })).rejects.toThrow(/checkpoint/i);
});

test("a separate operator restores a signed firewall at the original workspace path with its matching external checkpoint", async () => {
  writeRuntimeFirewallPolicy({ workspace, mode: "block" });
  const backupFile = createBackup({ workspace, outFile: join(root, "same-path.amcbackup") }).outFile;
  const operator = join(root, "operator");
  const trust = workspaceKeyTrust(workspace);
  lockVault(workspace);
  renameSync(workspace, join(root, "preserved-original"));
  mkdirSync(operator);
  initWorkspace({ workspacePath: operator, trustBoundaryMode: "isolated" });
  try {
    const restored = await restoreBackup({ workspace: operator, backupFile, toDir: workspace, trust, passphrase });
    expect(restored.warnings.filter(warning => !warning.startsWith("INFO"))).toEqual([]);
    expect(verifyBackup({ backupFile, passphrase, trust, checkpointWorkspace: workspace }).ok).toBe(true);
    expect(runtimeFirewallStatus(workspace)).toMatchObject({ integrity: "trusted", mode: "block", policyRevision: 1 });
  } finally { lockVault(operator); }
});

test("possession of the vault file and backup password cannot unlock the vault", () => {
  lockVault(workspace);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  expect(() => unlockVault(workspace, passphrase)).toThrow();
  unlockVault(workspace, "throwaway-source-vault");
});

test.runIf(process.platform !== "win32")("the scheduler publishes a verified pair and refuses a missing mount marker", () => {
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  const mount = join(root, "offhost");
  mkdirSync(mount);
  symlinkSync(resolve("dist/cli.js"), join(root, "amc"));
  const pin = join(root, "auditor.pub"), secret = join(root, "backup-pass");
  writeFileSync(pin, workspaceKeyPem(workspace, "auditor"));
  writeFileSync(secret, passphrase, { mode: 0o600 });
  const invoke = () => spawnSync("sh", [resolve("scripts/scheduled-backup.sh")], {
    cwd: workspace, encoding: "utf8", timeout: 60000, env: {
      ...process.env, PATH: root + ":" + process.env.PATH, AMC_WORKSPACE: workspace,
      AMC_BACKUP_MOUNT: mount, AMC_AUDITOR_PUB: pin, AMC_BACKUP_PASSPHRASE_FILE: secret
    }
  });
  expect(invoke().status).toBe(1);
  expect(readdirSync(mount)).toEqual([]);
  writeFileSync(join(mount, ".amc-backup-volume"), "");
  const result = invoke();
  expect(result.status, result.stderr + result.stdout).toBe(0);
  const folders = readdirSync(mount).filter(name => !name.startsWith("."));
  expect(folders).toHaveLength(1);
  const report = readFileSync(join(mount, folders[0]!, "verification.json"), "utf8");
  expect(report).toContain('"trusted": true');
}, 90000);

const writer = `
  import { openLedger } from "./dist/ledger/ledger.js";
  const ledger = openLedger(process.argv[1]);
  let n = 0;
  const write = ledger.db.transaction(() => {
    const sessionId = "drill-" + ++n;
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "drill", binarySha256: "fixture" });
    ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdout", inline: true, payload: sessionId });
    ledger.sealSession(sessionId);
  });
  const timer = setInterval(() => {
    write.immediate();
    console.log(Date.now());
  }, 40);
  process.stdin.once("end", () => { clearInterval(timer); ledger.close(); });
  process.stdin.resume();
`;

test("a concurrent snapshot restores into a clean workspace and passes compiled amc verify", async () => {
  const trust = workspaceKeyTrust(workspace);
  const child = spawn(process.execPath, ["--input-type=module", "--eval", writer, workspace]);
  let out = "", err = "";
  child.stderr.on("data", chunk => { err += chunk; });
  child.stdout.on("data", chunk => { out += chunk; });
  const closed = new Promise<number | null>(done => child.on("close", done));
  let started = 0, finished = 0;
  const backupFile = join(root, "live.amcbackup");
  try {
    await new Promise<void>((ready, fail) => {
      child.stdout.once("data", () => ready());
      child.once("error", fail);
      child.once("close", () => fail(new Error(err || "Writer stopped early")));
    });
    started = Date.now();
    createBackup({ workspace, outFile: backupFile });
    finished = Date.now();
  } finally {
    child.stdin.end();
    expect(await closed, err).toBe(0);
  }
  const writesDuringBackup = out.trim().split("\n").map(Number).filter(t => t > started && t < finished).length;
  expect(writesDuringBackup).toBeGreaterThan(0);
  const check = verifyBackup({ backupFile, trust, passphrase });
  expect(check.ok, check.errors.join(" ")).toBe(true);
  const toDir = join(root, "target");
  const before = Date.now();
  const restored = await restoreBackup({ workspace, backupFile, toDir, trust, passphrase });
  expect(restored.ledger.ok, restored.ledger.errors.join(" ")).toBe(true);
  const ledger = openLedger(toDir);
  try {
    expect(ledger.db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(ledger.db.prepare("SELECT count(*) FROM sessions WHERE session_id LIKE 'drill-%'").pluck().get()).toBeGreaterThan(0);
  } finally { ledger.close(); }
  const result = spawnSync(process.execPath, [resolve("dist/cli.js"), "verify", "--json"],
    { cwd: toDir, encoding: "utf8", timeout: 60000 });
  expect(result.status, result.stderr + result.stdout.slice(0, 1200)).toBe(0);
  const restore = await signDrillReceipt(workspace, { schema: "amc.drill/1", drillId: randomUUID(),
    kind: "restore", result: "pass", backupSha256: check.report.artifact.sha256, writesDuringBackup,
    startedAt: new Date(started).toISOString(), restoreAndVerifyMs: Date.now() - before, verifyExit: result.status });
  const kill = await runKillSwitchDrill({ workspace, actions: 3 });
  expect(kill.body.result).toBe("pass");
  expect(verifyDrillReceipt(workspace, restore)).toBe(true);
  expect(verifyDrillReceipt(workspace, kill)).toBe(true);
  const output = process.env.AMC_DRILL_RECEIPT_DIR;
  if (output) {
    mkdirSync(output, { recursive: true });
    for (const receipt of [restore, kill]) {
      writeFileSync(join(output, receipt.body.kind + "-" + receipt.body.drillId + ".json"),
        JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    }
  }
}, 120000);
