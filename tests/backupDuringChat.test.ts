import Database from "better-sqlite3";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { handleKeepingRoute } from "../src/api/keepingRouter.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { openLedger } from "../src/ledger/ledger.js";
import { createBackupAsync, inspectBackup, restoreBackup } from "../src/ops/backup/backupEngine.js";
import { prepareEarlierCopy } from "../src/ops/backup/beforeUpdate.js";
import { copyFolder, readBack } from "../src/ops/backup/copyDesk.js";
import { snapshotSqliteFiles } from "../src/ops/backup/sqliteSnapshot.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { verifyBlobIndexChain } from "../src/storage/blobs/blobStore.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { NativeTaskDescriptors, nativeTaskId, taskBodyHash, type NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";
import { lockVault } from "../src/vault/vault.js";
import { checkpointWorkspace } from "./helpers/checkpointWorkspace.js";
import { callRoute } from "./helpers/routeCall.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

const roots: string[] = [];
afterEach(() => {
  closeAllSqlitePools();
  for (const root of roots.splice(0)) {
    lockVault(root);
    rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function example() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "backup-turn-")));
  vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_HOME", join(home, "local"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", randomUUID());
  const workspace = join(home, "source");
  mkdirSync(workspace);
  checkpointWorkspace(roots, workspace);
  roots.push(home);
  const add = (sessionId: string) => {
    const ledger = openLedger(workspace);
    try {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "fixture" });
      ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdout", payload: randomUUID() });
      ledger.sealSession(sessionId);
    } finally { ledger.close(); }
  };
  add("before");
  return { add, workspace, outFile: join(home, "copy.amcbackup"), toDir: join(home, "restored") };
}

test.each([true, false])("a private snapshot counts each retained file once (earlier than retention rules: %s)", earlier => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "copy-retained-")));
  roots.push(root);
  mkdirSync(join(root, ".amc"));
  const file = ".amc/evidence.sqlite", path = join(root, file);
  const db = new Database(path);
  try {
    db.exec(`CREATE TABLE evidence_events (payload_path TEXT, payload_inline TEXT);
      INSERT INTO evidence_events VALUES ('.amc/blobs/one', NULL), ('.amc/blobs/one', NULL), (NULL, 'inline')`);
    if (!earlier) db.exec(`ALTER TABLE evidence_events ADD COLUMN payload_pruned INTEGER DEFAULT 0;
      ALTER TABLE evidence_events ADD COLUMN archived INTEGER DEFAULT 1;
      ALTER TABLE evidence_events ADD COLUMN canonical_payload_path TEXT;
      INSERT INTO evidence_events VALUES (NULL, NULL, 1, 1, '.amc/blobs/pruned')`);
  } finally { db.close(); }
  expect(snapshotSqliteFiles(root, [file], () => root, () => path).get(file)?.references).toEqual([".amc/blobs/one"]);
});

test("a signed restore has every payload in the snapshot while another chat adds rows", async () => {
  const { workspace, outFile, toDir, add } = example();
  const trust = workspaceKeyTrust(workspace);
  const duplicate = vi.fn(() => { throw new Error("unexpected duplicate"); });
  expect(prepareEarlierCopy(workspace, outFile, duplicate)).toBeNull();
  expect(duplicate).not.toHaveBeenCalled();
  const pendingName = ".amc/blobs/.0123456789ab.tmp", keptName = ".amc/blobs/.notes.tmp";
  writeFileSync(join(workspace, pendingName), "unfinished");
  writeFileSync(join(workspace, keptName), "notes");
  const pending = createBackupAsync({ workspace, outFile }, { retryInputDrift: true });
  add("later");
  expect((await pending).readBack).toMatchObject({ whole: true, summary: "The copy is whole." });
  const restored = await restoreBackup({ workspace, backupFile: outFile, toDir, trust });
  expect(restored.ledger).toEqual({ ok: true, status: "verified", errors: [] });
  expect(existsSync(join(toDir, pendingName))).toBe(false);
  expect(readFileSync(join(toDir, keptName), "utf8")).toBe("notes");
  expect(verifyBlobIndexChain(toDir)).toMatchObject({ ok: true, rows: 1 });
  const db = new Database(join(toDir, ".amc/evidence.sqlite"), { readonly: true });
  try {
    expect(db.prepare("SELECT count(*) FROM sessions WHERE session_id='later'").pluck().get()).toBe(0);
    const path = db.prepare("SELECT payload_path FROM evidence_events WHERE session_id='before' AND payload_path IS NOT NULL").pluck().get();
    expect(path).toMatch(/^\.amc[/\\]blobs[/\\]blob_[a-z2-7]+\.blob$/);
    expect(existsSync(join(toDir, String(path)))).toBe(true);
  } finally { db.close(); }
}, 60_000);

test.each([
  ["lost", "This folder was missing 1 file named in the records (see amc verify)."],
  ["rules", "The signed copy rules leave out 2 files named in the records."],
  ["both", "Of the files named in the records, 1 was missing here (see amc verify) and signed copy rules excluded 1."]
] as const)("the terminal and Settings explain which files the copy holds (%s)", async (kind, summary) => {
  const { workspace, outFile, toDir, add } = example();
  add("second");
  const trust = workspaceKeyTrust(workspace), password = randomUUID();
  const db = new Database(join(workspace, ".amc/evidence.sqlite"), { readonly: true });
  const rows = (() => {
    try { return db.prepare("SELECT id, payload_path AS path FROM evidence_events WHERE payload_path IS NOT NULL ORDER BY rowid")
      .all() as { id: string; path: string }[]; }
    finally { db.close(); }
  })();
  expect(rows).toHaveLength(2);
  if (kind !== "rules") renameSync(join(workspace, rows[0]!.path), join(workspace, "..", "held"));
  if (kind !== "lost") {
    const { opsPolicy } = loadOpsPolicy(workspace);
    const backups = { ...opsPolicy.backups, excludePaths: [...opsPolicy.backups.excludePaths, kind === "rules" ? "/.amc/blobs/" : rows[1]!.path] };
    writeFileSync(opsPolicyPath(workspace), YAML.stringify({ opsPolicy: { ...opsPolicy, backups } }));
    signOpsPolicy(workspace);
  }
  const created = spawnSync(process.execPath, [resolve("dist/amc.js"), "backup", "create", "--out", outFile],
    { cwd: workspace, env: { ...process.env, AMC_BACKUP_PASSPHRASE: password }, input: "", encoding: "utf8" });
  expect(created.status, created.stderr).toBe(0);
  expect(created.stdout).toContain(summary);
  expect(created.stdout).not.toContain("whole");
  expect(readBack(workspace, outFile, password)).toMatchObject({ whole: false, summary });
  const nativeTasks = { owner: { userId: "owner", username: "Ana", confirm: vi.fn() }, executionAllowed: () => true } as unknown as NativeTaskApiContext;
  const reply = await callRoute((path, method, req, res) => handleKeepingRoute(path, method, req, res, { workspace, nativeTasks }),
    workspace, "POST", "/api/v1/keeping/copies", { password });
  expect(reply.status, reply.json?.error).toBe(200);
  expect(reply.json?.data.made).toMatchObject({ summary });
  const backupFile = join(copyFolder(), reply.json?.data.made.file);
  const { verification, files } = inspectBackup({ backupFile, trust, passphrase: password });
  expect(verification.ok, verification.errors.join("\n")).toBe(true);
  expect(verification.manifest!.files.map(entry => entry.path).sort()).toEqual([...files!.keys()].sort());
  expect(files!.has(rows[0]!.path)).toBe(false);
  expect(files!.has(rows[1]!.path)).toBe(kind === "lost");
  const restored = await restoreBackup({ workspace, backupFile, toDir, trust, passphrase: password });
  expect(restored.ledger.ok).toBe(false);
  expect(restored.ledger.errors).toContain(`Missing blob file for event ${rows[0]!.id}`);
  expect(existsSync(join(toDir, rows[1]!.path))).toBe(kind === "lost");
  expect(existsSync(join(workspace, rows[0]!.path))).toBe(kind === "rules");
  expect(existsSync(join(workspace, rows[1]!.path))).toBe(true);
}, 60_000);

test.each(["signature", "policy", "payload"])("a change to a captured %s stops a live copy", async item => {
  const { workspace, outFile, add } = example();
  const path = item === "payload" ? (() => {
    const db = new Database(join(workspace, ".amc/evidence.sqlite"), { readonly: true });
    try { return String(db.prepare("SELECT payload_path FROM evidence_events WHERE payload_path IS NOT NULL").pluck().get()); }
    finally { db.close(); }
  })() : item === "policy" ? ".amc/ops-policy.yaml" : ".amc/blobs/index.jsonl.sig";
  const pending = createBackupAsync({ workspace, outFile }, { retryInputDrift: true });
  add("after");
  const file = join(workspace, path);
  writeFileSync(file, item === "signature" ? "{}" : Buffer.concat([readFileSync(file), Buffer.from(" ")]));
  await expect(pending).rejects.toThrow(/changed|policy/);
  expect(existsSync(outFile)).toBe(false);
});

test("Studio pins signed settings before yielding to another request", async () => {
  const { workspace, outFile } = example();
  for (let i = 0; i < 140; i++) writeFileSync(join(workspace, ".amc/blobs", String(i)), "record");
  const settings = join(workspace, ".amc", "trust.yaml");
  const pending = createBackupAsync({ workspace, outFile }, { retryInputDrift: true, background: true });
  writeFileSync(settings, Buffer.concat([readFileSync(settings), Buffer.from("\n")]));
  await expect(pending).rejects.toThrow(/changed/);
  expect(existsSync(outFile)).toBe(false);
}, 60_000);

test.each([true, false])("a later chat update carries its own signature (%s)", async signed => {
  const { workspace, outFile } = example();
  const tasks = new NativeTaskDescriptors(workspace);
  const clientRequestId = randomUUID(), taskId = nativeTaskId("owner-fixture", clientRequestId);
  const body: NativeTaskDescriptor = {
    kind: "amc/studio-native-task/v1", taskId, principalId: "owner-fixture", agentId: "default",
    demo: true, sessionId: "before", provider: "stub", model: null, tools: "none", toolsDigest: null,
    maxSteps: 2, maxTokens: 64, createdAt: 1, updatedAt: 1, revision: 1, pendingTurn: true, closed: false,
    submissions: [{ clientRequestId, bodyHash: taskBodyHash({ request: clientRequestId }), revision: 1 }]
  };
  tasks.write(body);
  const pending = createBackupAsync({ workspace, outFile }, { retryInputDrift: true });
  writeFileSync(join(tasks.directory, `.runtime-${taskId}.lock`), "running");
  writeFileSync(join(tasks.directory, `.runtime-${taskId}.${randomUUID()}.json`), "waiting");
  if (signed) {
    tasks.write({ ...body, pendingTurn: false, updatedAt: 2 });
    expect((await pending).readBack?.whole).toBe(true);
  } else {
    writeFileSync(join(tasks.directory, taskId + ".json"), JSON.stringify({ descriptor: body, signature: "" }));
    await expect(pending).rejects.toThrow(/signed chat changed/);
    expect(existsSync(outFile)).toBe(false);
  }
});
