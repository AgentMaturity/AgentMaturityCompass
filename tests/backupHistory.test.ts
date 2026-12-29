import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createBackupAsync } from "../src/ops/backup/backupEngine.js";
import { listCopies, makeCopy } from "../src/ops/backup/copyDesk.js";
import * as tar from "../src/security/safeTarArchive.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { appendSession, checkpointWorkspace } from "./helpers/checkpointWorkspace.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  closeAllSqlitePools();
  for (const root of roots.splice(0)) {
    lockVault(root);
    rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function example() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "backup-history-")));
  vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_HOME", join(home, "local"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", randomUUID());
  const workspace = join(home, "source");
  mkdirSync(workspace);
  checkpointWorkspace(roots, workspace);
  roots.push(home);
  appendSession(workspace, "first", ["line"]);
  const records = join(workspace, ".amc", "records");
  mkdirSync(records);
  const outFile = join(home, "history.amcbackup");
  const env = { ...process.env, AMC_EXPECTED_MONITOR_FINGERPRINT: sha256Hex(readFileSync(join(workspace, ".amc/keys/monitor_ed25519.pub"))) };
  const run = (...args: string[]) => spawnSync(process.execPath, [resolve("dist/amc.js"), "backup", ...args],
    { cwd: workspace, env, input: "", encoding: "utf8", timeout: 180_000 });
  return { home, workspace, records, outFile, run, env };
}

test.each(["many", "large"])("a copy with %s records opens and restores with its signed contents", kind => {
  const { home, workspace, records, outFile, run } = example();
  const many = kind === "many";
  if (many) {
    for (let i = 0; i < 10_500; i++) writeFileSync(join(records, String(i)), String(i));
  } else {
    writeFileSync(join(records, "large"), "first");
    truncateSync(join(records, "large"), 129 * 1024 * 1024);
  }
  const created = run("create", "--out", outFile);
  expect(created.status, created.stderr).toBe(0);
  expect(created.stdout).toContain("is whole.");
  expect(created.stdout).not.toMatch(/missing|leave out/);
  expect(created.stdout).toMatch(/AMC opened it and compared all \d+ files/);
  const pubkey = join(workspace, ".amc/keys/auditor_ed25519.pub");
  const verified = run("verify", outFile, "--pubkey", pubkey);
  expect(verified.status, verified.stdout + verified.stderr).toBe(0);
  for (const action of ["open", "restore"]) {
    const target = join(home, action);
    const result = run(action, outFile, "--to", target, "--pubkey", pubkey, ...(action === "restore" ? ["--workspace", workspace] : []));
    expect(result.status, result.stdout + result.stderr).toBe(action === "restore" ? 2 : 0);
    const contents = join(target, ".amc", "records");
    expect(readdirSync(contents)).toHaveLength(many ? 10_500 : 1);
    if (many) expect(readFileSync(join(contents, "10499"), "utf8")).toBe("10499");
    else expect(statSync(join(contents, "large")).size).toBe(129 * 1024 * 1024);
  }
}, 240_000);

test("the terminal and Settings explain which selection is too large before creating an archive", async () => {
  const { workspace, records, outFile, run } = example();
  const large = join(records, "large");
  writeFileSync(large, "");
  truncateSync(large, 2 ** 31);
  const result = run("create", "--out", outFile);
  expect(result.status).toBe(1);
  expect(result.stdout).not.toContain("Backup created");
  expect(result.stderr).toMatch(/mostly \.amc\/records\/ \(2\.2 GB\), needs 2\.2 GB\. The limit is about 2 GB\. Run amc backup preview.*excludePaths/);
  expect(existsSync(outFile)).toBe(false);
  const pack = vi.spyOn(tar, "createTarGzipArchive");
  await expect(makeCopy(workspace, randomUUID())).rejects.toThrow(/amc backup preview/);
  expect(pack).not.toHaveBeenCalled();
  expect(listCopies(workspace)).toEqual([]);
});

test("a prepared copy must pass its full read before publication", async () => {
  const { workspace, outFile } = example();
  const pack = tar.createTarGzipArchive;
  vi.spyOn(tar, "createTarGzipArchive").mockImplementation((source, file) => {
    pack(source, file);
    if (file.endsWith("prepared.amcbackup")) truncateSync(file, 16);
  });
  await expect(createBackupAsync({ workspace, outFile })).rejects.toThrow(/read.*copy/i);
  expect(existsSync(outFile)).toBe(false);
});
