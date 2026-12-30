/** What a copy says about the records in it, and what AMC says when somebody opens that copy (src/ops/backup/recordCheck.ts). */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { encryptExistingLedger } from "../src/ledger/encryption/encryptMigration.js";
import { openLedger } from "../src/ledger/ledger.js";
import * as audit from "../src/ops/audit.js";
import { backupReplacementTrust, createBackup, createBackupAsync, inspectBackup, restoreBackup } from "../src/ops/backup/backupEngine.js";
import type { BackupManifest } from "../src/ops/backup/backupSchema.js";
import { recordsBeside } from "../src/ops/backup/copyWorker.js";
import { checkRecords, recordKeys, type RecordsToCheck } from "../src/ops/backup/recordCheck.js";
import { checkedCopy } from "../src/ops/backup/verifyBackupPayload.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { SessionService } from "../src/session/sessionService.js";
import { rotateBlobKey } from "../src/storage/blobs/blobKeys.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { unlockVault } from "../src/vault/vault.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";

ownWorkspace();
const password = randomUUID(), SOUND = { damaged: 0, unreadable: 0, unchecked: 0, records: "checked" };
let made = 0;
beforeEach(() => {
  vi.stubEnv("HOME", at.home);
  unlockVault(at.project);
});
afterEach(() => { vi.useRealTimers(); });

/** A chat whose earlier words AMC replaced by a short summary. */
function chat(close = true): void {
  const session = new SessionService(at.project);
  session.open({ agentId: "default", harnessVersion: "test", compositionDigest: "c", policyDigest: "p" });
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("question ".repeat(80));
  session.startStep();
  session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "answer ".repeat(80), stopReason: "end_turn" });
  session.endStep({ stopReason: "end_turn", usage: null });
  session.endTurn({ reason: "complete" });
  session.sealTurn();
  session.compactSurfaceRange({ originEventIds: session.liveSurfaceEntries().map(entry => entry.originEventId),
    replacement: "A short summary.", summaryRole: "user", reason: "context pressure" });
  if (close) session.close({ reason: "complete" }); else session.disposeWithoutClosing();
}

const blobs = () => join(at.project, ".amc", "blobs"), texts = () => readdirSync(blobs()).filter(file => /\.(?:blob|txt)$/.test(file));

/** Makes a copy, reads its signed list and opens it for reading, as a person does with `amc backup open`. */
async function copy(make: typeof createBackupAsync | typeof createBackup = createBackupAsync) {
  closeAllSqlitePools();
  const outFile = join(at.home, `${++made}.amcbackup`), trust = workspaceKeyTrust(at.project);
  await make({ workspace: at.project, outFile, passphrase: password });
  const { verification, files } = inspectBackup({ backupFile: outFile, passphrase: password, trust }, "replacement");
  // Whoever opens a copy may not have the passphrase of the workspace.
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  const { ledger } = await restoreBackup({ workspace: at.project, backupFile: outFile, passphrase: password, trust,
    toDir: join(at.home, `read-${made}`), readingOnly: true });
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "settings-fixture");
  return { manifest: verification.manifest!, said: checkedCopy(verification.manifest!, files!, at.project), opened: ledger };
}

function changePolicy(part: "backups" | "encryption", change: Record<string, unknown>): void {
  const { opsPolicy } = loadOpsPolicy(at.project);
  writeFileSync(opsPolicyPath(at.project), YAML.stringify({ opsPolicy: { ...opsPolicy, [part]: { ...opsPolicy[part], ...change } } }));
  signOpsPolicy(at.project);
}

test.each(["sqlite", "jsonl"])("sound records make a whole copy, and its opening says what stays locked (%s)", async kept => {
  vi.stubEnv("AMC_SESSION_STORE", kept);
  chat();
  rotateBlobKey(at.project);
  chat(false);
  const { manifest, said, opened } = await copy();
  expect(manifest.recordCheck).toEqual(SOUND);
  expect(Object.keys(manifest).at(-1)).toBe("recordCheck");
  expect(said).toMatchObject({ whole: true, lacks: 0, summary: "The copy is whole." });
  expect(opened).toEqual({ ok: true, status: "verified", errors: [], locked: texts().length, checkedBefore: true });
}, 60_000);

test("the signed result of opening a copy counts the texts that nobody checked", async () => {
  chat();
  const rows = vi.spyOn(audit, "appendOpsAuditEvent"), result = () => rows.mock.calls.map(([row]) => row).filter(row => row.auditType === "BACKUP_RESTORE_RESULT").at(-1)!.payload;
  await copy();
  expect(result()).not.toHaveProperty("notChecked");
  // A copy from before AMC checked the records while it made one.
  const { opened } = await copy(createBackup);
  expect(opened.locked).toBeGreaterThan(0);
  expect(result()).toMatchObject({ ledger: "verified", notChecked: opened.locked });
}, 60_000);

test("a file named only by a history outside SQLite counts too", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  chat();
  const [lost, cut] = texts();
  rmSync(join(blobs(), lost!));
  writeFileSync(join(blobs(), cut!), "");
  const { said, opened } = await copy();
  expect(said).toMatchObject({ whole: false, lacks: 2, summary: "This folder was missing 1 file named in the records (see amc verify). "
    + "1 file named in the records is damaged (see amc verify). The copy holds it as it is." });
  expect(opened).toMatchObject({ ok: false, status: "failed" });
  expect(opened.errors.join("\n")).toMatch(/its file is not here[\s\S]*does not fit the records/);
}, 60_000);

test("notes that AMC locked after it signed them are locked, not damaged", async () => {
  chat();
  changePolicy("encryption", { ledgerEncryptionEnabled: true });
  const { receipt: { rowsEncrypted } } = await encryptExistingLedger(at.project);
  expect(rowsEncrypted).toBeGreaterThan(0);
  const { said, opened } = await copy();
  expect(said.summary).toBe("The copy is whole.");
  expect(opened).toMatchObject({ ok: true, errors: [], checkedBefore: true });
  expect(opened.locked).toBeGreaterThanOrEqual(texts().length + rowsEncrypted);
  // A copy from before the check opens as well. Nobody can say that those texts were checked.
  const earlier = await copy(createBackup);
  expect(earlier.said).toMatchObject({ whole: false, lacks: null, summary: "AMC did not check the records when it made this copy." });
  expect(earlier.opened).toMatchObject({ ok: true, errors: [], checkedBefore: false });
}, 60_000);

test("a text that needs no key is compared again when somebody opens the copy", async () => {
  changePolicy("encryption", { blobEncryptionEnabled: false });
  chat();
  const sound = await copy();
  expect(sound.opened).toEqual({ ok: true, status: "verified", errors: [], locked: 0, checkedBefore: true });
  const file = join(blobs(), texts()[0]!), bytes = readFileSync(file);
  bytes[bytes.length - 1]! ^= 1;
  writeFileSync(file, bytes);
  const { said, opened } = await copy();
  expect(said.summary).toBe("1 file named in the records is damaged (see amc verify). The copy holds it as it is.");
  expect(opened).toMatchObject({ ok: false, status: "failed", errors: [`.amc/blobs/${texts()[0]!} does not fit the records`], locked: 0 });
}, 60_000);

const store = ".amc/evidence.sqlite";
function look(): RecordsToCheck {
  closeAllSqlitePools();
  const files = [store, ...(existsSync(blobs()) ? texts() : []).map(file => `.amc/blobs/${file}`)];
  return { folder: at.project, workspace: at.project, files, trust: backupReplacementTrust(at.project), ...recordKeys(at.project, at.project) };
}

test("a chat that nobody closed is no damage, however long ago it was", () => {
  chat(false);
  // A session without a signed time limit of its own.
  const ledger = openLedger(at.project);
  try {
    ledger.startSession({ sessionId: "cut-off", runtime: "unknown", binaryPath: "fixture", binarySha256: "fixture" });
    ledger.appendEvidence({ sessionId: "cut-off", runtime: "unknown", eventType: "stdout", payload: randomUUID() });
  } finally { ledger.close(); }
  const input = look();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60 * 86_400_000 });
  expect(checkRecords(input)).toEqual({ damaged: 0, unchecked: 0, records: "checked" });
});

test("AMC says what it could not look at, and never that it checked it", async () => {
  chat();
  const input = look();
  expect(checkRecords(input)).toEqual({ damaged: 0, unchecked: 0, records: "checked" });
  expect(checkRecords({ ...input, blobKeys: new Map() })).toEqual({ damaged: 0, unchecked: texts().length, records: "checked" });
  expect(checkRecords({ ...input, dataKeys: null }).records).toBe("unchecked");
  expect(checkRecords({ ...input, files: input.files.slice(1) }).records).toBe("excluded");
  const attempt = new AbortController(), begun = recordsBeside(at.project, attempt.signal);
  const notAtAll = { damaged: 0, unchecked: 0, records: "unchecked" };
  expect(await recordsBeside(at.project, attempt.signal)({ ...input, folder: join(at.home, "gone", "folder") })).toEqual(notAtAll);
  // This computer remembers where the records ended, so a store that is gone is a loss.
  for (const end of ["", "-wal", "-shm"]) rmSync(join(at.project, store + end), { force: true });
  expect(checkRecords(input).records).toBe("failed");
  expect((await begun(input)).records, "AMC reads the rows when it is asked, not when it begins").toBe("failed");
  expect(existsSync(join(at.project, store))).toBe(false);
  const ended = recordsBeside(at.project, attempt.signal);
  attempt.abort();
  expect(await ended(input)).toEqual(notAtAll);
});

test("a folder that never kept a record has nothing to lose", () => {
  chat();
  closeAllSqlitePools();
  for (const place of [join(at.project, store), join(at.home, "state")]) rmSync(place, { recursive: true, force: true });
  expect(checkRecords(look()).records, "the texts that are left show that there were rows").toBe("failed");
  rmSync(blobs(), { recursive: true });
  expect(checkRecords({ ...look(), files: [] })).toEqual({ damaged: 0, unchecked: 0, records: "checked" });
});

test.each<[string, number | null, BackupManifest["omittedRecordFiles"], Partial<NonNullable<BackupManifest["recordCheck"]>> | null]>([
  ["This folder was missing 2 files named in the records (see amc verify).", 2, { missing: 2, excluded: 0 }, {}],
  ["The signed copy rules leave out 1 file named in the records.", 0, { missing: 0, excluded: 1 }, {}],
  ["Of the files named in the records, 1 was missing here (see amc verify) and signed copy rules excluded 2.", 3, { missing: 1, excluded: 2 }, {}],
  ["2 files named in the records are damaged (see amc verify). The copy holds them as they are.", 2, undefined, { damaged: 2 }],
  ["AMC may not read 2 files named in the records, so the copy leaves them out (see amc blobs verify).", 2, undefined, { unreadable: 2 }],
  ["AMC could not check 1 file named in the records.", 1, undefined, { unchecked: 1 }],
  ["1 file named in the records is damaged (see amc verify). The copy holds it as it is. AMC copied what is here. The records do not check out (see amc verify).",
    1e9 + 1, undefined, { damaged: 1, records: "failed" }],
  ["AMC copied what is here. The signed list of the saved texts does not check out (see amc blobs verify).", 1e9, undefined, { records: "unlisted" }],
  ["AMC could not check the records when it made this copy.", 1e9, undefined, { records: "unchecked" }],
  ["The signed copy rules leave out the records.", 0, undefined, { records: "excluded" }],
  ["The records are in a shared database, so the copy does not hold them.", 0, undefined, { records: "shared" }],
  ["AMC did not check the records when it made this copy.", null, undefined, null]
])("a copy that is not whole says why: %s", (summary, lacks, omittedRecordFiles, found) => {
  const manifest = { files: [], createdTs: 1, omittedRecordFiles, ...(found && { recordCheck: { ...SOUND, ...found } }) } as unknown as BackupManifest;
  expect(checkedCopy(manifest, new Map(), at.project)).toMatchObject({ whole: false, summary, lacks });
});
