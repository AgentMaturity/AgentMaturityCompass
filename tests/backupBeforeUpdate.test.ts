import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { Command } from "commander";
import inquirer from "inquirer";
import Database from "better-sqlite3";
import { afterEach, expect, test, vi } from "vitest";
import { readsBackupSource, registerCopyCommands } from "../src/cli-copy-commands.js";
import { signHexDigest } from "../src/crypto/keys.js";
import { runMigrations } from "../src/ledger/ledgerSchema.js";
import { acquireWorkspaceSetup } from "../src/lifecycle/restoreLock.js";
import { inspectBackup, createBackupAsync } from "../src/ops/backup/backupEngine.js";
import { makeCopy } from "../src/ops/backup/copyDesk.js";
import { defaultOpsPolicy, opsPolicyPath, opsPolicySigPath } from "../src/ops/policy.js";
import { destinationRegistryPath } from "../src/residency/destinationRegistry.js";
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
import { appendSession, checkpointWorkspace } from "./helpers/checkpointWorkspace.js";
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
    AMC_VAULT_PASSPHRASE: undefined, AMC_VAULT_PASSPHRASE_FILE: file };
  const run = (args: string[], cwd = workspace, tty = false) => spawnSync(process.execPath,
    tty ? ["--input-type=module", "-e", 'Object.defineProperty(process.stdin,"isTTY",{value:true});await import(process.argv[1])', cli, ...args]
      : [cli, ...args], { cwd, env, encoding: "utf8", input: tty ? "Back\n" : "", timeout: 30_000 });
  return { workspace, home, password, pubkey, run, env, outFile: join(home, "before-update.amcbackup") };
}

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
  expect(tree(workspace)).toEqual(before);
  if (version === 9) {
    expect(existsSync(join(home, "local/state/keyset-recovery"))).toBe(false);
    expect(created.stderr).not.toContain("This computer accepted the keys");
    expect(created.stderr).not.toContain("adopted unanchored");
  }
  const copy = inspectBackup({ backupFile: outFile, passphrase: password, trust: workspaceSelfTrust(workspace) });
  expect(copy.verification.ok, copy.verification.errors.join("\n")).toBe(true);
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
