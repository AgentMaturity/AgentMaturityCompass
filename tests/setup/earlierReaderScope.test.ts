import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import Database from "better-sqlite3";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { A4BlobError } from "../../src/a4/a4Blobs.js";
import { a4Fail, sendA4Error } from "../../src/a4/a4RouterError.js";
import { A4TransitionPublicationError } from "../../src/a4/a4TransitionSigning.js";
import { createIncidentStore } from "../../src/incidents/incidentStore.js";
import { openLedgerConnection } from "../../src/ledger/ledgerConnection.js";
import { runMigrations } from "../../src/ledger/ledgerSchema.js";
import { readBoundedSubjectEvidence, subjectSearchDeadline, visitSubjectEvidence } from "../../src/session/subjectSearchHistory.js";
import { beforeCommandUpdate, readsEarlierWorkspace, withCommandUpdates } from "../../src/setup/updateNotice.js";
import { duplicate, isKnownCurrentStore, probeUpdate, updateMark, updateMessage } from "../../src/setup/updateProbe.js";
import { closeAllSqlitePools } from "../../src/storage/sqlitePool.js";
import { lockVault } from "../../src/vault/vault.js";
import { appendSession, checkpointWorkspace } from "../helpers/checkpointWorkspace.js";

vi.mock("../../src/setup/updateProbe.js", async load => {
  const real = await load<typeof import("../../src/setup/updateProbe.js")>();
  return { ...real, duplicate: vi.fn(real.duplicate) };
});
const actual = await vi.importActual<typeof import("../../src/setup/updateProbe.js")>("../../src/setup/updateProbe.js");

const roots: string[] = [];
afterEach(() => {
  closeAllSqlitePools();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.mocked(duplicate).mockImplementation(actual.duplicate);
});

function example(signed = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "reading-")));
  roots.push(root);
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_HOME", join(root, "home"));
  const workspace = join(root, "workspace"), file = join(workspace, ".amc/evidence.sqlite");
  if (signed) {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
    vi.stubEnv("AMC_SESSION_STORE", "sqlite");
    mkdirSync(workspace);
    checkpointWorkspace([], workspace);
    appendSession(workspace, "sample", ["one"]);
    lockVault(workspace);
    rmSync(join(workspace, updateMark));
    // Prepare a different file from the one the fixture writer knows is current.
    const original = join(root, "signed.sqlite");
    renameSync(file, original);
    copyFileSync(original, file);
  } else mkdirSync(join(workspace, ".amc"), { recursive: true });
  const db = new Database(file);
  try {
    db.pragma("journal_mode = WAL");
    runMigrations(db);
    db.exec("DROP INDEX idx_events_session_rowid; DELETE FROM schema_migrations WHERE version=21");
  } finally { db.close(); }
  const command = new Command().option("--dry-run").parse(["--dry-run"], { from: "user" });
  const read = async (operation: () => void) => withCommandUpdates(async () => {
    await beforeCommandUpdate("retention run", command);
    operation();
  });
  return { read, workspace, file };
}

test("session search checks the signed history of an earlier folder without creating SQLite side files", async () => {
  const { workspace, file } = example(true);
  const before = readFileSync(file);
  await withCommandUpdates(async () => {
    await beforeCommandUpdate("session search", new Command());
    expect(readsEarlierWorkspace(workspace)).toBe(true);
    const progress = { rowsChecked: 0, sessionsChecked: 0, peakEventRows: null };
    visitSubjectEvidence(workspace, subjectSearchDeadline(), undefined, progress, () => {});
    expect(progress.rowsChecked).toBe(2);
    expect(readBoundedSubjectEvidence(workspace).rows).toHaveLength(2);
  });
  expect(readFileSync(file).equals(before)).toBe(true);
  for (const suffix of ["-wal", "-shm", "-journal"]) expect(existsSync(file + suffix)).toBe(false);
});

test("a preview shares a private read of committed records and closes it at the command boundary", async () => {
  const { read, workspace, file } = example();
  const writer = new Database(file);
  try {
    writer.exec("INSERT INTO schema_meta VALUES('a','seen')");
    const before = readFileSync(file + "-shm");
    let copy = "";
    await read(() => {
      expect(readsEarlierWorkspace(workspace)).toBe(true);
      const { db } = openLedgerConnection(workspace, { unsignedSignatures: false });
      try {
        expect(db.readonly).toBe(true);
        expect(() => db.exec("BEGIN IMMEDIATE")).toThrow();
        expect(db.prepare("SELECT value FROM schema_meta WHERE key='a'").pluck().get()).toBe("seen");
        const incidents = createIncidentStore(db);
        incidents.initTables();
        expect(incidents.getIncident("example")).toBeNull();
        expect(incidents.getIncidentsByAgent("default")).toEqual([]);
        copy = db.name;
        expect(copy).not.toBe(file);
        expect(existsSync(copy)).toBe(true);
      } finally { db.close(); }
    });
    expect(existsSync(copy)).toBe(false);
    expect(readFileSync(file + "-shm")).toEqual(before);
  } finally { writer.close(); }
  expect(readsEarlierWorkspace(workspace)).toBe(false);
  expect(existsSync(join(workspace, updateMark))).toBe(false);
  const notice = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const writerAfter = openLedgerConnection(workspace, { unsignedSignatures: true });
  try { expect(writerAfter.db.readonly).toBe(false); }
  finally { writerAfter.lease!.release(); }
  expect(notice).toHaveBeenCalledWith(expect.stringContaining("amc backup create"));
  expect(readFileSync(join(workspace, updateMark), "utf8")).toBe("done\n");
  expect(probeUpdate(workspace, false).store).toBe("current");
  expect(isKnownCurrentStore(workspace)).toBe(true);
  await read(() => expect(readsEarlierWorkspace(workspace)).toBe(false));
});

test.each([["chat", "done\n", 0], ["history", "done\n", 0], ["history", "pending\n", 1]] as const)(
  "amc %s in a new folder whose records still lie in the log, mark %j, holds %i copies of them", async (path, mark, count) => {
  const { workspace, file } = example(), temporary = join(workspace, "../temporary"), turn = () => new Promise(resolve => setImmediate(() => setImmediate(resolve))); // the listeners stand for one whole turn
  rmSync(file);
  mkdirSync(temporary);
  for (const name of ["CI", "AMC_CONTAINER", "KUBERNETES_SERVICE_HOST"]) vi.stubEnv(name, undefined);
  vi.stubEnv("TMPDIR", temporary);
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  vi.spyOn(process, "stdin", "get").mockReturnValue(Object.assign(Readable.from([]), { isTTY: true }) as unknown as typeof process.stdin);
  const writer = new Database(file);
  try {
    writer.pragma("journal_mode = WAL");
    writer.pragma("wal_autocheckpoint = 0");
    runMigrations(writer);
    writeFileSync(join(workspace, updateMark), mark);
    expect(isKnownCurrentStore(workspace), "the file alone says nothing yet").toBe(false);
    await turn();
    const before = process.listeners("SIGTERM");
    await withCommandUpdates(async () => {
      await beforeCommandUpdate(path, new Command());
      expect(readsEarlierWorkspace(workspace)).toBe(false);
      const copies = readdirSync(temporary);
      expect(copies).toHaveLength(count);
      expect(readsEarlierWorkspace(workspace)).toBe(false);
      expect(readdirSync(temporary)).toEqual(copies);
      expect(isKnownCurrentStore(workspace)).toBe(count === 0);
    });
    expect(readdirSync(temporary)).toEqual([]);
    await turn();
    expect(process.listeners("SIGTERM")).toEqual(before);
  } finally { writer.close(); }
});

test.each([
  ["changes twice while AMC copies it", 2, null, undefined],
  ["changes at each try", 3, "Another program keeps writing to the records of this folder. Let it finish or close it, then try again.", undefined],
  ["does not fit into the temporary folder", 1, /^The temporary folder .+ has no room for a copy of the records\. Choose another one with TMPDIR, then try again\.$/, "ENOSPC"],
  ["cannot be read for a cause without words of AMC", 1, "AMC could not check the records. Check the folder and try again.", "EIO"]
] as const)("a record that %s", async (_, times, words, code) => {
  const { read, workspace, file } = example(), temporary = join(workspace, "../temporary"), writer = new Database(file);
  mkdirSync(temporary);
  vi.stubEnv("TMPDIR", temporary);
  const write = writer.prepare("INSERT INTO schema_meta VALUES(?,'seen')");
  try {
    write.run("before");
    let copies = 0;
    vi.mocked(duplicate).mockImplementation((...copy) => {
      actual.duplicate(...copy);
      if (copy[1].endsWith("-wal") || ++copies > times) return;
      if (code) throw Object.assign(new Error(code + ": raw words of the system"), { code });
      write.run("during " + copies);
    });
    const look = read(() => {
      expect(readsEarlierWorkspace(workspace)).toBe(true);
      const { db } = openLedgerConnection(workspace, { unsignedSignatures: false });
      try { expect(db.prepare("SELECT count(*) FROM schema_meta WHERE value='seen'").pluck().get()).toBe(1 + times); }
      finally { db.close(); }
      expect(readdirSync(temporary)).toHaveLength(1);
    });
    if (words === null) await look;
    else await expect(look).rejects.toThrow(words);
    expect(copies).toBe(words === null ? times + 1 : times);
    expect(readdirSync(temporary)).toEqual([]);
  } finally { writer.close(); }
});

test("a link in place of the records is named as the reason", async () => {
  const { read, file } = example();
  renameSync(file, file + ".moved");
  symlinkSync(file + ".moved", file);
  await expect(read(() => readsEarlierWorkspace(resolve(file, "../..")))).rejects.toThrow(`${file} is a link. AMC keeps its records only in real files and folders.`);
});

test.each([
  [[], true], [["anthropic"], true],
  [["anthropic", "https://ai.firm.example/v1"], false], [["anthropic", "--remove"], false], [["anthropic", "--test"], false], [["--reset"], false]
])("amc models address %j only reads an earlier folder: %s", async (words, reads) => {
  const { workspace } = example(), told = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  const command = new Command().argument("[company]").argument("[address]").option("--remove").option("--test").option("--reset").parse(words, { from: "user" });
  await withCommandUpdates(async () => {
    await beforeCommandUpdate("models address", command);
    expect(readsEarlierWorkspace(workspace)).toBe(reads);
  });
  expect(told.mock.calls.join("").includes(updateMessage)).toBe(!reads);
});

test("a preview that needs to record an event stops and gives the two commands", async () => {
  const { workspace, read, file } = example();
  const before = readFileSync(file);
  expect(isKnownCurrentStore(workspace)).toBe(false);
  await expect(read(() => {
    const { db } = openLedgerConnection(workspace, { unsignedSignatures: false });
    try { db.prepare("INSERT INTO schema_meta VALUES('test','record')").run(); }
    finally { db.close(); }
  })).rejects.toThrow(/Nothing changed[\s\S]*amc backup create[\s\S]*amc up/);
  await expect(read(() => openLedgerConnection(workspace, { existingOnly: true, unsignedSignatures: false }))).rejects.toThrow("Nothing changed");
  await expect(read(() => { throw new Error("unrelated"); })).rejects.toThrow("unrelated");
  expect(readFileSync(file).equals(before)).toBe(true);
  expect(existsSync(join(workspace, updateMark))).toBe(false);
  writeFileSync(file + "-journal", "busy");
  await expect(read(() => readsEarlierWorkspace(workspace))).rejects.toThrow("could not check");
});

test("local A4 commands explain an update and keep other refusals distinct", async () => {
  const { workspace, read } = example();
  const answer = (error: unknown) => {
    let status = 0, body = "";
    sendA4Error({ writeHead(code: number) { status = code; }, end(value: string) { body = value; } } as unknown as ServerResponse, error, "project");
    return { status, ...JSON.parse(body) as { code: string; error: string; detail?: unknown } };
  };
  const missing = new Database.SqliteError("no such table: a4_projects", "SQLITE_ERROR");
  await read(() => {
    expect(readsEarlierWorkspace(workspace)).toBe(true);
    expect(answer(missing)).toMatchObject({ status: 409, code: "UPDATE_REQUIRED", error: expect.stringContaining("amc backup create") });
    expect(answer(new Error("vault locked"))).toMatchObject({ status: 423, code: "A4_VAULT_LOCKED" });
    expect(answer(new Error("blocked in agent mode"))).toMatchObject({ status: 403, code: "AGENT_MODE" });
    for (const [code, status] of [["VAULT_LOCKED", 423], ["SECRET_SCAN_REFUSED", 400], ["BLOB_MISSING", 409]] as const) {
      expect(answer(new A4BlobError(code, "refused"))).toMatchObject({ status, code });
    }
    expect(answer(a4Fail(409, "A4_INTEGRITY_FAILED", "refused", ["private"])).detail).toEqual({
      status: "BLOCKED", reasonCodes: ["A4_INTEGRITY_FAILED"]
    });
    expect(answer(a4Fail(409, "A4_STALE_HEAD", "read again", 3))).toMatchObject({ head: 3, diff: "/api/v1/a4/projects/project/transitions" });
    const progress = { signCalls: 1, signatures: 1, lockAttempts: 1, lockEntered: 1, lockReturned: 0, nativeEntered: 0, nativeReturned: 0 };
    const gate = a4Fail(409, "A4_NOT_READY", "check first", { reasonCodes: ["missing"], items: [], private: true });
    expect(answer(new A4TransitionPublicationError(progress, gate)).detail).toEqual({ progress, completed: false, reasonCodes: ["missing"], items: [] });
    expect(answer(new A4TransitionPublicationError(progress, new Error("other"))).detail).toEqual({ progress, completed: false });
  });
  expect(answer(missing)).toMatchObject({ status: 500, code: "A4_INTERNAL" });
  expect(answer(missing).error).not.toContain("a4_projects");
});
