import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { Command } from "commander";
import inquirer from "inquirer";
import Database from "better-sqlite3";
import { afterEach, describe, expect, test, vi } from "vitest";
import { readsBackupSource, registerCopyCommands } from "../src/cli-copy-commands.js";
import { signHexDigest } from "../src/crypto/keys.js";
import * as signer from "../src/crypto/signing/signer.js";
import { highWaterPath, type HighWaterEntry } from "../src/keys/highWater.js";
import { runMigrations } from "../src/ledger/ledgerSchema.js";
import { acquireWorkspaceSetup } from "../src/lifecycle/restoreLock.js";
import * as audit from "../src/ops/audit.js";
import { inspectBackup, createBackupAsync, restoreBackup } from "../src/ops/backup/backupEngine.js";
import { makeCopy } from "../src/ops/backup/copyDesk.js";
import * as copyWorker from "../src/ops/backup/copyWorker.js";
import { defaultOpsPolicy, loadOpsPolicy, opsPolicyPath, opsPolicySigPath, signOpsPolicy } from "../src/ops/policy.js";
import { destinationRegistryPath } from "../src/residency/destinationRegistry.js";
import { headScope, readStoreHead } from "../src/session/ledgerHeadAnchor.js";
import { chatProgram } from "../src/setup/nativeChatProgram.js";
import { beforeCommandUpdate } from "../src/setup/updateNotice.js";
import { updateMark, updateMessage } from "../src/setup/updateProbe.js";
import { keepingOperations } from "../src/studio/keepingOpenapi.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { transparencyLogPath, transparencySealPath, transparencySealSigPath } from "../src/transparency/logChain.js";
import { entryTreeRoot } from "../src/transparency/merkle.js";
import { merkleCurrentRootPath, merkleCurrentRootSigPath } from "../src/transparency/merklePaths.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { sha256Hex } from "../src/utils/hash.js";
import { rememberVaultPassphrase } from "../src/vault/passphraseStore.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { lockVault } from "../src/vault/vault.js";
import { appendSession, breakRowSignatures, checkpointWorkspace } from "./helpers/checkpointWorkspace.js";
import { cliProgram } from "./helpers/cliProgram.js";
import { v1Workspace } from "./helpers/legacyVault.js";

const cli = resolve("dist/amc.js"), ledger = ".amc/evidence.sqlite";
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

function tree(folder: string) {
  return readdirSync(folder, { recursive: true, withFileTypes: true }).map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [relative(folder, path), entry.isFile() ? sha256Hex(readFileSync(path)) : entry.isDirectory() ? "dir" : "link"];
  }).sort();
}

function contents(path: string) {
  const db = new Database(path, { fileMustExist: true });
  try {
    return {
      version: db.prepare("SELECT MAX(version) FROM schema_migrations").pluck().get(),
      meta: db.prepare("SELECT * FROM schema_meta ORDER BY key").all(),
      rows: db.prepare("SELECT * FROM evidence_events ORDER BY rowid").all(),
      sessions: db.prepare("SELECT * FROM sessions ORDER BY rowid").all()
    };
  } finally { db.close(); }
}

// Each migration is a transaction. Stop at the chosen release, including its triggers and indexes.
function earlierStore(file: string, version: number, previous?: string) {
  const db = new Database(file);
  try {
    db.pragma("journal_mode = WAL");
    db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_ts INTEGER NOT NULL);
      CREATE TEMP TRIGGER stop_here BEFORE INSERT ON schema_migrations WHEN NEW.version > ${version}
      BEGIN SELECT RAISE(ABORT, 'release boundary'); END;`);
    expect(() => runMigrations(db)).toThrow("release boundary");
    db.exec("INSERT INTO schema_meta VALUES ('sample', 'before update')");
    if (previous) {
      db.prepare("ATTACH DATABASE ? AS previous").run(previous);
      db.exec("INSERT INTO sessions SELECT * FROM previous.sessions; INSERT INTO evidence_events SELECT * FROM previous.evidence_events");
    }
  } finally { db.close(); }
}

function example(version: 9 | 17 | "current") {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "copy-before-")));
  const secret = randomUUID(), password = randomUUID(), file = join(home, "vault-pass");
  writeFileSync(file, secret, { mode: 0o600 });
  vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_HOME", join(home, "local"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", secret);
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", password);
  vi.stubEnv("AMC_VAULT_REMEMBER", "0");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  const workspace = join(home, "source");
  if (version === 9) {
    const { root, roles } = v1Workspace(secret);
    renameSync(root, workspace);
    for (const role of Object.keys(roles)) writeFileSync(join(workspace, ".amc/keys", role + "_history.json"), "[]");
    const ts = Date.now();
    const signed = (path: string, sigPath: string, value: object) => {
      mkdirSync(dirname(path), { recursive: true });
      const body = JSON.stringify(value), digestSha256 = sha256Hex(body);
      writeFileSync(path, body);
      writeFileSync(sigPath, JSON.stringify({ signer: "auditor", signedTs: ts, digestSha256,
        signature: signHexDigest(digestSha256, roles.auditor.privatePem) }));
    };
    signed(opsPolicyPath(workspace), opsPolicySigPath(workspace), defaultOpsPolicy());
    signed(transparencySealPath(workspace), transparencySealSigPath(workspace),
      { v: 1, ts, lastHash: "", signerFingerprint: sha256Hex(roles.auditor.publicPem) });
    writeFileSync(transparencyLogPath(workspace), "");
    signed(merkleCurrentRootPath(workspace), merkleCurrentRootSigPath(workspace),
      { v: 1, ts, lastEntryHash: "", leafCount: 0, root: entryTreeRoot("amc-legacy-v1", []) });
    earlierStore(join(workspace, ledger), version);
  } else {
    mkdirSync(workspace);
    checkpointWorkspace(roots, workspace);
    appendSession(workspace, "first", ["one", "two"]);
    if (version !== "current") {
      const previous = join(home, "previous.sqlite");
      renameSync(join(workspace, ledger), previous);
      earlierStore(join(workspace, ledger), version, previous);
      rmSync(join(workspace, updateMark), { force: true });
    }
  }
  roots.push(home);
  const pubkey = join(workspace, ".amc/keys/auditor_ed25519.pub");
  const monitor = sha256Hex(readFileSync(join(workspace, ".amc/keys/monitor_ed25519.pub")));
  const env = { ...process.env, AMC_HOME: join(home, "local"), CI: "", AMC_NO_AUTO_REBUILD: "1", AMC_EXPECTED_MONITOR_FINGERPRINT: monitor,
    AMC_VAULT_PASSPHRASE: undefined as string | undefined, AMC_VAULT_PASSPHRASE_FILE: file };
  const run = (args: string[], cwd = workspace, tty = false) => spawnSync(process.execPath,
    tty ? ["--input-type=module", "-e", 'Object.defineProperty(process.stdin,"isTTY",{value:true});await import(process.argv[1])', cli, ...args]
      : [cli, ...args], { cwd, env, encoding: "utf8", input: tty ? "Back\n" : "", timeout: 30_000 });
  return { workspace, home, password, pubkey, run, env, outFile: join(home, "before-update.amcbackup") };
}

test("opening and trying a copy first explain where to set up AMC", async () => {
  const { workspace, home, outFile, run } = example("current");
  await createBackupAsync({ workspace, outFile });
  const empty = join(home, "empty");
  mkdirSync(empty);
  for (const action of ["open", "try"]) {
    const result = run(["backup", action, outFile], empty, true);
    expect.soft(result.status).toBe(1);
    expect.soft(result.stderr).toContain(`AMC is not set up in ${empty}. Type amc init in an empty folder first, then this command there.`);
    expect.soft(result.stdout + result.stderr).not.toMatch(/Is it yours|password of this copy|Missing public key/i);
    expect(tree(empty)).toEqual([]);
  }
}, 60_000);

test.each([9, 17] as const)("opening and trying a copy leave a version %i folder as it is", version => {
  const { workspace, outFile, run } = example(version);
  const before = tree(workspace);
  expect(run(["backup", "create", "--out", outFile]).status).toBe(0);
  const taken = run(["backup", "create", "--out", outFile]);
  expect(taken.status).toBe(1);
  expect(taken.stderr).toContain("Choose a new file outside this folder with --out, for example --out ../before-update-2.amcbackup.");
  for (const action of ["open", "try"]) {
    const result = run(["backup", action, outFile], workspace, version === 9);
    expect.soft(result.status).toBe(1);
    expect.soft(result.stderr).toContain("This folder is from an earlier AMC. To read a copy, type this command in a folder that this AMC has set up.");
    expect.soft(result.stdout + result.stderr).not.toMatch(/AMC will update|Go on|Is it yours|password of this copy/i);
    expect(tree(workspace)).toEqual(before);
  }
}, 60_000);

test.each([true, false])("only a restore keeps the computer's marks for a copy (encrypted blobs: %s)", async encrypted => {
  const { workspace, home, outFile, run, pubkey, env } = example("current");
  if (!encrypted) {
    // A policy leaving the words open has its signature checked as soon as it is read.
    const { opsPolicy } = loadOpsPolicy(workspace);
    const encryption = { ...opsPolicy.encryption, blobEncryptionEnabled: false };
    writeFileSync(opsPolicyPath(workspace), JSON.stringify({ opsPolicy: { ...opsPolicy, encryption } }));
    signOpsPolicy(workspace);
  }
  await createBackupAsync({ workspace, outFile });
  const tried = run(["backup", "try", outFile]);
  expect(tried.status, tried.stderr).toBe(0);
  expect(tried.stdout).toContain("is whole.");
  const marks = () => (JSON.parse(readFileSync(highWaterPath(), "utf8")) as { entries: Record<string, HighWaterEntry> }).entries;
  const before = marks(), prior = readStoreHead(workspace, "sqlite");
  const opened = join(home, "opened");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", "process.umask(0o022); await import(process.argv[1])",
    cli, "backup", "open", outFile, "--to", opened], { cwd: workspace, env, encoding: "utf8", input: "", timeout: 30_000 });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("for reading");
  expect(result.stderr).not.toContain(".amc-backup-scratch-");
  const afterOpen = marks(), current = readStoreHead(workspace, "sqlite");
  expect(Object.keys(afterOpen)).toEqual(Object.keys(before));
  // Only the operator's ledger advances, by four hold checks and the signed result.
  const changed = Object.keys(before).filter(name => JSON.stringify(afterOpen[name]) !== JSON.stringify(before[name]));
  expect(changed).toEqual([expect.stringContaining(`ledger-head:sqlite:${headScope(workspace)}:`)]);
  expect(current.count).toBe(prior.count + 5);
  expect(afterOpen[changed[0]!]).toMatchObject({ sequence: current.count, sha256: current.last });
  expect(existsSync(join(opened, "state/high-water.json"))).toBe(false);
  expect(existsSync(join(opened, ledger))).toBe(true);
  if (process.platform !== "win32") expect(statSync(opened).mode & 0o777).toBe(0o700);
  // The staged restore signs a row of its own, in addition to the operator's record.
  env.AMC_VAULT_PASSPHRASE = process.env.AMC_VAULT_PASSPHRASE;
  const restore = run(["backup", "restore", outFile, "--workspace", workspace, "--to", join(home, "restored"), "--pubkey", pubkey]);
  expect(restore.status, restore.stdout + restore.stderr).toBe(2);
  const kept = marks();
  // The private folder of the check is gone again. The notice comes with the first command in the folder that stays.
  expect(restore.stderr).not.toContain("This computer accepted the keys");
  const used = run(["keys", "list"], join(home, "restored"));
  expect(used.stderr).toContain(`This computer accepted the keys in "${join(home, "restored")}" for the first time.`);
  expect(Object.keys(kept).filter(name => !Object.hasOwn(afterOpen, name))).toEqual(expect.arrayContaining([
    expect.stringMatching(/^keyset-adopted:/), expect.stringMatching(/^revocation-list:keys:/)
  ]));
}, 60_000);

test("reading a copy leaves the whole mark store unchanged between the operator's signed rows", async () => {
  const { workspace, home, outFile, password } = example("current");
  await createBackupAsync({ workspace, outFile });
  const append = audit.appendOpsAuditEvent, digest = () => sha256Hex(readFileSync(highWaterPath()));
  const rows: string[] = [];
  let last = digest();
  vi.spyOn(audit, "appendOpsAuditEvent").mockImplementation(input => {
    expect(digest()).toBe(last);
    const event = append(input);
    rows.push(input.auditType);
    last = digest();
    return event;
  });
  const result = await restoreBackup({ workspace, backupFile: outFile, passphrase: password,
    trust: workspaceSelfTrust(workspace), toDir: join(home, "read"), readingOnly: true });
  expect(result.outcomeEventHash).toMatch(/^[a-f0-9]{64}$/);
  expect(rows).toEqual(["DELETION_ALLOWED", "DELETION_ALLOWED", "DELETION_ALLOWED", "DELETION_ALLOWED", "BACKUP_RESTORE_RESULT"]);
  expect(digest()).toBe(last);
});

test("reading a copy still checks its file, the remembered keys and the signed rows", async () => {
  const { workspace, home, outFile, run, pubkey } = example("current");
  await createBackupAsync({ workspace, outFile });
  const other = join(home, "other"), target = join(home, "files");
  mkdirSync(other);
  checkpointWorkspace(roots, other);
  closeAllSqlitePools();
  const damaged = join(home, "damaged.amcbackup");
  writeFileSync(damaged, readFileSync(outFile).subarray(0, 32));
  const broken = run(["backup", "open", damaged, "--to", target]);
  expect(broken.status).toBe(1);
  expect(broken.stderr).toContain("damaged");
  expect(existsSync(target)).toBe(false);
  const wrongKey = run(["backup", "open", outFile, "--to", target, "--pubkey", join(other, ".amc/keys/auditor_ed25519.pub")], other);
  expect(wrongKey.status).toBe(1);
  expect(wrongKey.stderr).toContain("not-pinned");
  expect(existsSync(target)).toBe(false);
  const moved = join(home, "moved");
  renameSync(other, moved);
  const knownPath = run(["backup", "open", outFile, "--to", other]);
  expect(knownPath.status).toBe(1);
  expect(knownPath.stderr).toContain("FORK_DETECTED");
  expect(existsSync(other)).toBe(false);
  const altered = join(home, "altered.amcbackup");
  breakRowSignatures(workspace, "first");
  await createBackupAsync({ workspace, outFile: altered });
  const rows = run(["backup", "open", altered, "--to", target, "--pubkey", pubkey], moved);
  expect(rows.status).toBe(1);
  expect(rows.stderr).toContain("RESTORE_WARNING.txt");
  expect(readFileSync(join(target, ".amc/RESTORE_WARNING.txt"), "utf8")).toMatch(/ledger: .*signature/i);
}, 60_000);

test.each([17, 9] as const)("the command in the notice keeps the version %i folder and its records intact", version => {
  const { workspace, home, run, env, outFile, password, pubkey } = example(version);
  const original = contents(join(workspace, ledger)), before = tree(workspace);
  expect(original.version).toBe(version);
  if (version === 17) expect(original.rows.length).toBeGreaterThanOrEqual(2);
  const command = ["amc", "backup", "create", ...(version === 9 ? [] : ["--workspace", '"$PWD"']), "--out", "../before-update.amcbackup"];
  expect(run(["up", "--no-open"], workspace, true).stderr).toContain(command.join(" "));
  expect(tree(workspace)).toEqual(before);
  const created = run(command.slice(1).map(word => word === '"$PWD"' ? workspace : word), workspace, version === 17);
  expect.soft(created.stderr).not.toContain(updateMessage);
  expect(created.status, created.stderr).toBe(0);
  expect(created.stdout).toContain("copy itself is the record");
  expect(created.stdout).toContain("is whole.");
  expect(tree(workspace)).toEqual(before);
  if (version === 9) {
    expect(existsSync(join(home, "local/state/keyset-recovery"))).toBe(false);
    expect(created.stderr).not.toContain("This computer accepted the keys");
    expect(created.stderr).not.toContain("adopted unanchored");
  }
  const copy = inspectBackup({ backupFile: outFile, passphrase: password, trust: workspaceSelfTrust(workspace) });
  expect(copy.verification.ok, copy.verification.errors.join("\n")).toBe(true);
  expect(copy.verification.manifest!.recordCheck).toEqual({ damaged: 0, unreadable: 0, unchecked: 0, records: "checked" });
  const db = join(home, "from-copy.sqlite");
  writeFileSync(db, copy.files!.get(ledger)!.bytes);
  expect(contents(db)).toEqual(original);
  expect(copy.files!.get(".amc/vault.amcvault")!.bytes).toEqual(readFileSync(join(workspace, ".amc/vault.amcvault")));
  const verified = run(["backup", "verify", outFile, "--pubkey", pubkey]);
  expect(verified.status, verified.stderr).toBe(0);
  expect(tree(workspace)).toEqual(before);
  // A recovery machine has the recorded public keys, but no live path for this store.
  env.AMC_HOME = join(home, "recovery");
  vi.stubEnv("AMC_HOME", env.AMC_HOME);
  const operator = join(home, "operator");
  mkdirSync(operator);
  checkpointWorkspace(roots, operator);
  closeAllSqlitePools();
  for (const action of ["restore", "open"]) {
    const target = join(home, action);
    const result = run(["backup", action, outFile, "--pubkey", pubkey, "--to", target,
      ...(action === "restore" ? ["--workspace", operator] : [])], operator);
    expect(result.stdout + result.stderr).toContain(target);
    expect(result.status, result.stdout + result.stderr).toBe(action === "restore" ? 2 : 0);
    expect(contents(join(target, ledger))).toEqual(original);
    expect(existsSync(join(target, updateMark))).toBe(false);
    expect(readFileSync(join(target, ".amc/vault.amcvault"))).toEqual(readFileSync(join(workspace, ".amc/vault.amcvault")));
    expect(run(["up", "--no-open"], target, true).stderr).toContain(updateMessage);
  }
  expect(tree(workspace)).toEqual(before);
}, 120_000);

test("preview, a taken name and an active restore leave the folder alone", async () => {
  const { workspace, run, outFile } = example(17);
  const before = tree(workspace), preview = run(["backup", "preview", "--workspace", workspace]);
  expect(preview.status, preview.stderr).toBe(0);
  expect(preview.stdout).toContain(ledger);
  expect(preview.stderr).not.toContain(updateMessage);
  expect(tree(workspace)).toEqual(before);
  writeFileSync(outFile, "taken");
  const failed = run(["backup", "create", "--out", outFile]);
  expect(failed.status).toBe(1);
  expect(failed.stderr).toMatch(/new (name|file)/i);
  expect(readFileSync(outFile, "utf8")).toBe("taken");
  expect(tree(workspace)).toEqual(before);
  const target = join(workspace, "copy");
  await expect(createBackupAsync({ workspace, outFile: target })).rejects.toThrow(/outside/);
  const release = acquireWorkspaceSetup(workspace);
  try { await expect(createBackupAsync({ workspace, outFile: outFile + "2" })).rejects.toThrow(/setup/i); }
  finally { release(); }
  expect(tree(workspace)).toEqual(before);
  writeFileSync(join(workspace, ".amc-restore.lock"), "held");
  const held = tree(workspace);
  await expect(createBackupAsync({ workspace, outFile: outFile + "3" })).rejects.toThrow(/restore/i);
  expect(tree(workspace)).toEqual(held);
});

test("an enclosing restore and a refusal of storage both keep the older folder closed", async () => {
  const { workspace, home, outFile } = example(17);
  const lock = join(home, ".amc-restore.lock");
  writeFileSync(lock, "held");
  const before = tree(workspace);
  await expect(createBackupAsync({ workspace, outFile })).rejects.toThrow(/restore/i);
  expect(tree(workspace)).toEqual(before);
  rmSync(lock);
  const registry = destinationRegistryPath(workspace);
  mkdirSync(dirname(registry), { recursive: true });
  writeFileSync(registry, "schemaVersion: amc.residency-destinations/v1\n");
  const denied = tree(workspace);
  const backup = new Command("backup");
  registerCopyCommands(backup);
  await expect(backup.parseAsync(["preview", "--workspace", workspace], { from: "user" })).rejects.toThrow(/registry_unverifiable/);
  await expect(createBackupAsync({ workspace, outFile })).rejects.toThrow(/registry_unverifiable/);
  expect(existsSync(outFile)).toBe(false);
  expect(tree(workspace)).toEqual(denied);
});

test("a linked ledger is refused and the copy made from Settings keeps the earlier records unchanged", async () => {
  const { workspace, home, outFile, password } = example(17);
  const before = tree(workspace);
  expect(await makeCopy(workspace, password)).toMatchObject({ beforeUpdate: true });
  expect(tree(workspace)).toEqual(before);
  const place = join(home, "other.sqlite");
  renameSync(join(workspace, ledger), place);
  symlinkSync(place, join(workspace, ledger));
  const linked = tree(workspace);
  await expect(createBackupAsync({ workspace, outFile })).rejects.toThrow(/link/i);
  expect(tree(workspace)).toEqual(linked);
  expect(existsSync(outFile)).toBe(false);
});

test("a tagged folder without a migration table keeps its original tables", async () => {
  const { workspace, home, password, outFile } = example(9);
  const source = new Database(join(workspace, ledger));
  try { source.exec("DROP TABLE schema_migrations"); } finally { source.close(); }
  const before = tree(workspace);
  expect(await createBackupAsync({ workspace, outFile })).toMatchObject({ beforeUpdate: true });
  expect(tree(workspace)).toEqual(before);
  const { files } = inspectBackup({ backupFile: outFile, passphrase: password, trust: workspaceSelfTrust(workspace) });
  const recovered = join(home, "early.sqlite");
  writeFileSync(recovered, files!.get(ledger)!.bytes);
  const db = new Database(recovered);
  try {
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='schema_migrations'").get()).toBeUndefined();
    expect(db.prepare("SELECT value FROM schema_meta WHERE key='sample'").pluck().get()).toBe("before update");
  } finally { db.close(); }
});

test("committed records in the journal reach the copy without a change to the open folder", async () => {
  const { workspace, home, password, outFile } = example(17);
  const db = new Database(join(workspace, ledger));
  try {
    db.pragma("wal_autocheckpoint = 0");
    db.exec("INSERT INTO schema_meta VALUES ('committed', 'in the journal')");
    expect(readFileSync(join(workspace, ledger + "-wal")).length).toBeGreaterThan(0);
    const before = tree(workspace);
    expect(await createBackupAsync({ workspace, outFile })).toMatchObject({ beforeUpdate: true });
    expect(tree(workspace)).toEqual(before);
    const { files } = inspectBackup({ backupFile: outFile, passphrase: password, trust: workspaceSelfTrust(workspace) });
    const recovered = join(home, "recovered.sqlite");
    writeFileSync(recovered, files!.get(ledger)!.bytes);
    expect(contents(recovered).meta).toContainEqual({ key: "committed", value: "in the journal" });
  } finally { db.close(); }
});

test("a tagged folder needs both passwords and signs only the files in the preview", async () => {
  const { workspace, home, outFile, password } = example(9);
  const before = tree(workspace);
  expect(readsBackupSource("backup create", workspace)).toBe(true);
  await expect(createBackupAsync({ workspace, outFile }, { vaultPhrase: randomUUID() })).rejects.toThrow();
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", "");
  await expect(createBackupAsync({ workspace, outFile })).rejects.toThrow(/AMC_BACKUP_PASSPHRASE/);
  expect(tree(workspace)).toEqual(before);
  expect(existsSync(outFile)).toBe(false);
  expect(existsSync(join(home, "local/state/keyset-recovery"))).toBe(false);
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", password);
  const io = vi.spyOn(console, "log").mockImplementation(() => {});
  const backup = new Command("backup");
  registerCopyCommands(backup);
  await backup.parseAsync(["preview", "--workspace", workspace], { from: "user" });
  const preview = io.mock.calls.slice(1).map(([line]) => line);
  expect(preview).toContain(ledger);
  await backup.parseAsync(["create", "--workspace", workspace, "--out", outFile], { from: "user" });
  expect(io).toHaveBeenCalledWith(expect.stringContaining("copy itself is the record"));
  const { verification } = inspectBackup({ backupFile: outFile, passphrase: password, trust: workspaceSelfTrust(workspace) });
  expect(verification.manifest!.files.map(({ path }) => path)).toEqual(preview);
  expect(tree(workspace)).toEqual(before);
});

test("Settings describes the optional record notice on a new copy", () => {
  const paths = keepingOperations();
  expect(paths["/api/v1/keeping/copies"]?.post?.responses?.["200"]).toMatchObject({ content: {
    "application/json": { schema: { properties: { data: { properties: { made: {
      properties: { beforeUpdate: { type: "boolean" } }, required: ["file", "madeTs", "bytes", "planned", "files"]
    } } } } } }
  } });
});

test("a current folder records its signed copy", async () => {
  const { workspace, outFile } = example("current");
  expect(readsBackupSource("backup create", workspace)).toBe(false);
  const made = await createBackupAsync({ workspace, outFile });
  closeAllSqlitePools();
  expect(contents(join(workspace, ledger)).rows).toContainEqual(expect.objectContaining({ meta_json: expect.stringContaining("BACKUP_CREATED"),
    payload_inline: expect.stringContaining(made.backupId) }));
});

test("a command from another folder checks the keys of the folder named by the owner", async () => {
  const { workspace, home, outFile, env } = example(9);
  const previous = process.cwd(), caller = join(home, "caller");
  mkdirSync(caller);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", env.AMC_VAULT_PASSPHRASE_FILE);
  const before = tree(workspace);
  const io = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    process.chdir(caller);
    const program = await cliProgram();
    await program.parseAsync(["backup", "create", "--workspace", workspace, "--out", outFile], { from: "user" });
    expect(io).toHaveBeenCalledWith(expect.stringContaining("copy itself is the record"));
    expect(existsSync(outFile)).toBe(true);
    expect(tree(workspace)).toEqual(before);
    expect(tree(caller)).toEqual([]);
  } finally { process.chdir(previous); }
}, 60_000);

test("the first chat question carries the update decision into the answering command", async () => {
  const { workspace, home } = example(17);
  const tell = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  await beforeCommandUpdate("studio start", new Command().option("--workspace <dir>").option("--yes").parse(["--workspace", workspace, "--yes"], { from: "user" }));
  const entry = join(home, "model-check.mjs");
  writeFileSync(entry, 'if (process.env.AMC_UPDATE_REVIEW) process.exitCode = 1;');
  const models = chatProgram(["models", "list", "--credentials-home", home], { stream: true },
    { workspace, entry, agentId: "default", passphrase: null, needs: null, about: {} }).start();
  expect(await new Promise(done => models.on("close", done))).toBe(0);
  const turn = chatProgram(["agent-loop", "run", "Hello", "--provider", "stub", "--tools", "none", "--trust-workspace", "--json"], {},
    { workspace, entry: cli, agentId: null, passphrase: null, needs: null, about: {} }).start();
  let said = "";
  turn.stdout!.resume();
  turn.stderr!.on("data", line => { said += line; });
  const code = await new Promise(resolveCode => turn.on("close", resolveCode));
  expect(code, said).toBe(0);
  expect(tell).toHaveBeenCalledWith(expect.stringContaining(updateMessage));
  expect(said).not.toContain(updateMessage);
  expect(contents(join(workspace, ledger)).version).toBe(21);
}, 60_000);

test.each(["file", "remembered", "decline", "agent"])("signing a tagged copy asks a person before using a saved passphrase (%s)", async choice => {
  const { workspace, home, outFile } = example(9);
  const phrase = process.env.AMC_VAULT_PASSPHRASE!;
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined);
  vi.stubEnv("AMC_VAULT_REMEMBER_FILE", join(home, "saved"));
  if (choice === "remembered") {
    vi.stubEnv("AMC_VAULT_REMEMBER", "1");
    rememberVaultPassphrase(workspace, phrase);
  } else writeFileSync(join(workspace, ".amc/local-vault-passphrase"), phrase, { mode: 0o600 });
  if (choice === "agent") vi.stubEnv("AMC_STARTED_BY_AI", "1");
  const original = tree(workspace), tty = process.stdin.isTTY, code = process.exitCode;
  const prompt = vi.spyOn(inquirer, "prompt").mockResolvedValue({ useSaved: choice !== "decline" });
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    process.stdin.isTTY = true;
    process.exitCode = 0;
    const backup = new Command("backup");
    registerCopyCommands(backup);
    await backup.parseAsync(["create", "--workspace", workspace, "--out", outFile], { from: "user" });
    const accepted = choice === "file" || choice === "remembered";
    if (choice === "agent") expect(prompt).not.toHaveBeenCalled();
    else expect(prompt).toHaveBeenCalledWith([expect.objectContaining({ type: "confirm", default: false, name: "useSaved" })]);
    expect(process.exitCode).toBe(accepted ? 0 : 1);
    expect(existsSync(outFile)).toBe(accepted);
    expect(output.mock.calls.flat().join(" ").includes(phrase)).toBe(false);
    expect(tree(workspace)).toEqual(original);
  } finally { process.stdin.isTTY = tty; process.exitCode = code; }
});

describe("no copy is made before an update", () => {
  async function refused({ workspace, outFile }: ReturnType<typeof example>, words: RegExp) {
    await expect(createBackupAsync({ workspace, outFile })).rejects.toThrow(words);
    expect(existsSync(outFile)).toBe(false);
  }

  test("while AMC cannot read the list of holds", async () => {
    const folder = example(17), holds = join(folder.workspace, ".amc/residency/legal-holds");
    mkdirSync(holds, { recursive: true });
    writeFileSync(join(holds, "broken.json"), "{");
    await refused(folder, /AMC cannot read the list of holds/);
  });

  test("when the signed copy rules leave out the records", async () => {
    const folder = example(17), { opsPolicy } = loadOpsPolicy(folder.workspace);
    const backups = { ...opsPolicy.backups, excludePaths: [...opsPolicy.backups.excludePaths, "/" + ledger] };
    writeFileSync(opsPolicyPath(folder.workspace), JSON.stringify({ opsPolicy: { ...opsPolicy, backups } }));
    signOpsPolicy(folder.workspace);
    await refused(folder, /The signed copy rules leave out the records/);
  });

  test("when another program writes a record while AMC signs", async () => {
    const folder = example(17), sign = signer.signDigestWithPolicyAsync;
    vi.spyOn(signer, "signDigestWithPolicyAsync").mockImplementationOnce(async input => {
      const db = new Database(join(folder.workspace, ledger));
      try { db.exec("INSERT INTO schema_meta VALUES ('late', 'while AMC signs')"); } finally { db.close(); }
      return sign(input);
    });
    await refused(folder, /updating or using this folder/);
  });

  test("when the prepared file changes after its check", async () => {
    const check = copyWorker.checkBundle;
    vi.spyOn(copyWorker, "checkBundle").mockImplementationOnce(async (temp, ...rest) => {
      const checked = await check(temp, ...rest);
      appendFileSync(join(temp, "prepared.amcbackup"), "x");
      return checked;
    });
    await refused(example(17), /AMC could not read the whole copy/);
  });
});
