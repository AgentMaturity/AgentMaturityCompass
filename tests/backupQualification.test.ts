import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, renameSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import { createBackup, restoreBackup, verifyBackup } from "../src/ops/backup/backupEngine.js";
import { backupVerifyCli } from "../src/ops/backup/backupCli.js";
import { runtimeFirewallStatus, writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { runKillSwitchDrill, signDrillReceipt, verifyDrillReceipt } from "../src/runtime/killSwitchDrill.js";
import { lockVault, unlockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { pinWorkspaceMonitor, workspaceKeyPem, workspaceKeyTrust } from "./helpers/trustContext.js";
import { createProjectKey, getPrivate, putPrivate } from "../src/a4/a4Blobs.js";
import { backupCoverage } from "../src/a4/stages/activate.js";
import { initOpsPolicy, initOpsPolicyAsync, loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { withControlFileLockAsync } from "../src/lifecycle/controlFileLock.js";

let root: string, workspace: string;
const passphrase = "throwaway-recovery-exercise";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-qualification-"));
  workspace = join(root, "source");
  mkdirSync(workspace);
  vi.stubEnv("AMC_HOME", join(root, "machine"));
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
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

test("verification explains a damaged or incomplete copy before checking its contents", () => {
  const trust = workspaceKeyTrust(workspace);
  const { outFile } = createBackup({ workspace, outFile: join(root, "whole.amcbackup") });
  const changed = readFileSync(outFile);
  changed[changed.length - 8]! ^= 1; // First byte of the gzip checksum.
  const backupFile = join(root, "changed.amcbackup");
  for (const bytes of [changed, changed.subarray(0, 32)]) {
    writeFileSync(backupFile, bytes);
    const checked = backupVerifyCli({ backupFile, passphrase, trust, checkpointWorkspace: workspace });
    expect(checked.ok).toBe(false);
    expect(checked.report.integrity.errors).toEqual(["The copy is damaged or incomplete. Try another copy."]);
  }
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

test.each(["fresh", "previous"])("a separate operator restores a signed firewall with its external checkpoint and a %s local history", async history => {
  writeRuntimeFirewallPolicy({ workspace, mode: "block" });
  const backupFile = createBackup({ workspace, outFile: join(root, "same-path.amcbackup") }).outFile;
  const operator = join(root, "operator");
  const trust = workspaceKeyTrust(workspace);
  lockVault(workspace);
  renameSync(workspace, join(root, "preserved-original"));
  mkdirSync(operator);
  // This is a new operator identity. Reattach the separately saved source pin before any restore work.
  const sourcePin = process.env.AMC_EXPECTED_MONITOR_FINGERPRINT!;
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  if (history === "fresh") vi.stubEnv("AMC_HOME", join(root, "recovery-machine"));
  initWorkspace({ workspacePath: operator, trustBoundaryMode: "isolated" });
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", sourcePin);
  try {
    const restored = await restoreBackup({ workspace: operator, backupFile, toDir: workspace, trust, passphrase });
    if (history === "fresh") {
      expect(restored.warnings.filter(warning => !warning.startsWith("INFO"))).toEqual([]);
      expect(restored.trusted).toBe(true);
    } else {
      // Even backup creation itself left more signed audit records at this path after the cutoff.
      expect(restored.ledger.ok).toBe(false);
      expect(restored.warnings.join(" ")).toMatch(/recorded evidence up to position/);
      expect(restored.trusted).toBe(false);
    }
    expect(verifyBackup({ backupFile, passphrase, trust, checkpointWorkspace: workspace }).ok).toBe(true);
    expect(runtimeFirewallStatus(workspace)).toMatchObject({ integrity: "trusted", mode: "block", policyRevision: 1 });
  } finally { lockVault(operator); }
});

test("a new workspace restores an encrypted project and its release without restoring a live project lock", async () => {
  const project = "a4p_" + "d".repeat(32);
  const draft = Buffer.from("Only draft a notice for the fictional operator.");
  const key = createProjectKey(workspace, project);
  const stored = putPrivate(workspace, project, draft, key);
  const releases = join(workspace, "a4-releases", project);
  mkdirSync(releases, { recursive: true });
  const release = JSON.stringify({ project, body: stored.bodySha256 });
  writeFileSync(join(releases, "test-release.json"), release);
  const input = { workspace, outFile: join(root, "a4.amcbackup") };
  const { outFile: backupFile } = await withControlFileLockAsync({
    root: join(workspace, "a4-projects"), name: `project-${project}`, operation: async () => createBackup(input)
  });
  const trust = workspaceKeyTrust(workspace);
  const checked = verifyBackup({ backupFile, passphrase, trust, checkpointWorkspace: workspace });
  expect(checked.ok).toBe(true);
  const paths = checked.manifest!.files.map(row => row.path);
  expect(paths).toContain(`a4-releases/${project}/test-release.json`);
  expect(paths.some(p => p.includes(`.project-${project}`))).toBe(false);
  const target = join(root, "target");
  const restored = await restoreBackup({ workspace, backupFile, toDir: target, trust, passphrase });
  expect(restored.ledger).toEqual({ ok: true, status: "verified", errors: [] });
  expect(readFileSync(join(target, "a4-releases", project, "test-release.json"), "utf8")).toBe(release);
  unlockVault(target, "throwaway-source-vault");
  expect(getPrivate(target, project, stored.blobRef, stored.bodySha256)).toEqual(draft);
  const result = spawnSync(process.execPath, [resolve("dist/cli.js"), "verify", "--json"],
    { cwd: target, encoding: "utf8", timeout: 60_000 });
  expect(result.status, result.stderr + result.stdout.slice(0, 1200)).toBe(0);
  expect(JSON.parse(result.stdout).ok).toBe(true);
  expect(backupCoverage(target)).toMatchObject({ missing: [], reason: null });
});

test("Activate respects a signed narrower backup policy including exclusions inside a project", () => {
  const policy = loadOpsPolicy(workspace);
  const save = () => {
    writeFileSync(opsPolicyPath(workspace), JSON.stringify(policy));
    signOpsPolicy(workspace);
    return backupCoverage(workspace);
  };
  policy.opsPolicy.backups.includePaths = [".amc"];
  expect(save().missing).toEqual(["a4-releases/", "a4-projects/"]);
  policy.opsPolicy.backups.includePaths.push("a4-releases", "a4-projects");
  policy.opsPolicy.backups.excludePaths.push("a4-projects-old", "a4-releases-old");
  expect(save()).toMatchObject({ missing: [], reason: null });
  policy.opsPolicy.backups.excludePaths.push("./a4-projects/private");
  expect(save()).toMatchObject({ missing: ["a4-projects/"], reason: "BACKUP_PATH_EXCLUDED" });
  policy.opsPolicy.backups.excludePaths.push("a4-releases");
  expect(save().missing).toEqual(["a4-releases/", "a4-projects/"]);
  policy.opsPolicy.backups.includePaths = [".amc", "./a4-releases/", "a4-projects"];
  policy.opsPolicy.backups.excludePaths = [];
  expect(save()).toMatchObject({ missing: [], reason: null });
  policy.opsPolicy.backups.includePaths = ["./"];
  expect(save()).toMatchObject({ missing: [], reason: null });
  for (const path of ["/", "../", "/a4-releases", "C:/private"]) {
    policy.opsPolicy.backups.includePaths = [".", path];
    expect(save()).toMatchObject({ missing: ["a4-releases/", "a4-projects/"], reason: "BACKUP_PATH_INVALID" });
  }
  policy.opsPolicy.backups.includePaths = [".amc", "./a4-releases/", "a4-projects"];
  policy.opsPolicy.backups.excludePaths = [".amc/vault.amcvault"];
  expect(save().reason).toBe("BACKUP_CORE_EXCLUDED");
  writeFileSync(opsPolicyPath(workspace), JSON.stringify({ ...policy, changed: true }));
  expect(backupCoverage(workspace)).toMatchObject({ includePaths: null, reason: "BACKUP_POLICY_UNVERIFIED" });
});

test("the archived files agree with Activate for leading and trailing slashes in signed exclusions", () => {
  const inputs = ["a4-projects/example/private", "a4-releases/example/private", "a4-releases/example/private-neighbor"];
  for (const input of inputs) {
    mkdirSync(join(workspace, input), { recursive: true });
    writeFileSync(join(workspace, input, "sample"), "example");
  }
  const policy = loadOpsPolicy(workspace);
  policy.opsPolicy.backups.includePaths.push("./a4-projects/", "./a4-releases/");
  policy.opsPolicy.backups.excludePaths.push("/a4-projects", "./a4-releases/example/private/");
  writeFileSync(opsPolicyPath(workspace), JSON.stringify(policy));
  signOpsPolicy(workspace);
  const { outFile: backupFile } = createBackup({ workspace, outFile: join(root, "selected.amcbackup") });
  const checked = verifyBackup({ backupFile, passphrase, trust: workspaceKeyTrust(workspace), checkpointWorkspace: workspace });
  expect.soft(checked.ok).toBe(true);
  expect.soft(checked.manifest?.files.map(row => row.path).filter(path => path.startsWith("a4-")))
    .toEqual(["a4-releases/example/private-neighbor/sample"]);
  expect.soft(backupCoverage(workspace)).toMatchObject({ missing: ["a4-releases/", "a4-projects/"], reason: "BACKUP_PATH_EXCLUDED" });
});

test("initial setup leaves folders with pre-existing files outside the new default scope", () => {
  const next = join(root, "target");
  mkdirSync(join(next, "a4-projects"), { recursive: true });
  writeFileSync(join(next, "a4-projects", "notes.txt"), "unrelated notes");
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  initWorkspace({ workspacePath: next, trustBoundaryMode: "isolated" });
  expect(loadOpsPolicy(next).opsPolicy.backups.includePaths).toEqual([".amc"]);
  initOpsPolicy(next);
  expect(loadOpsPolicy(next).opsPolicy.backups.includePaths).toEqual([".amc"]);
  expect(backupCoverage(next).missing).toEqual(["a4-releases/", "a4-projects/"]);
});

test("repeating ops setup retains a signed selection even when the folders do not exist yet", async () => {
  const policy = loadOpsPolicy(workspace);
  policy.opsPolicy.backups.includePaths = [".amc", "a4-projects"];
  policy.opsPolicy.backups.excludePaths.push("a4-projects/held");
  writeFileSync(opsPolicyPath(workspace), YAML.stringify(policy));
  signOpsPolicy(workspace);
  await initOpsPolicyAsync(workspace);
  expect(loadOpsPolicy(workspace).opsPolicy.backups).toEqual(policy.opsPolicy.backups);
  expect(backupCoverage(workspace).missing).toEqual(["a4-releases/", "a4-projects/"]);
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
