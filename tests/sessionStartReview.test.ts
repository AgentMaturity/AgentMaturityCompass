/**
 * Regression tests from the independent review of the session start check (lanes-1118/review-ledger/REVIEW.md):
 * F5 the refusal-record dedupe counts only authenticated, not future-dated rows and keys on every finding; F6 a session
 * this machine saw sealed (or recorded) that lost its seal (or record) refuses the start, as `amc verify` does; F8 a
 * mark dated in the future is replaced after a full pass under the current clock, and an incremental pass never moves it.
 */
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import * as eventChecks from "../src/ledger/ledgerEventChecks.js";
import * as startPolicy from "../src/session/sessionStartPolicy.js";
import { highWaterPath } from "../src/keys/highWater.js";
import * as highWater from "../src/keys/highWater.js";
import { SessionService } from "../src/session/sessionService.js";
import { lastFullStartReason, lastStartVerification, sessionsDroppedSinceLastStart, verifySessionStartHistory } from "../src/session/sessionStartMark.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { lockVault } from "../src/vault/vault.js";
import { saveStartSummary, StartSummaryInvalid } from "../src/session/sessionStartSummary.js";
import { acceptOlderLedgerHead } from "../src/session/ledgerHeadAcceptance.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { oneLineText } from "../src/utils/terminalEscape.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";

const OPEN = { agentId: "default", harnessVersion: "review", compositionDigest: "c", policyDigest: "p" };
const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks();
  for (const root of roots.splice(0)) { lockVault(join(root, "workspace")); rmSync(root, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
});

function workspaceAt(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-start-review-"))), home = join(root, "home"), workspace = join(root, "workspace");
  roots.push(root); mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("HOME", home); vi.stubEnv("AMC_HOME", home); vi.stubEnv("AMC_VAULT_PASSPHRASE", `review-${randomUUID()}`);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints")); vi.stubEnv("AMC_NO_SIGN", "0");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite"); vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return workspace;
}

function startAndClose(workspace: string): string {
  const session = new SessionService(workspace);
  try { session.open(OPEN); } catch (error) { session.disposeWithoutClosing(); throw error; }
  session.close({ reason: "completed" });
  return session.sessionId;
}

function refusal(open: () => unknown): Error {
  try { open(); } catch (error) { return error as Error; }
  throw new Error("the session start was not refused");
}

function controlSession(workspace: string, name = `control-${randomUUID()}`): string {
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId: name, runtime: "unknown", binaryPath: "review", binarySha256: sha256Hex("review") });
    const id = ledger.appendEvidence({ sessionId: name, runtime: "unknown", eventType: "audit", payload: "control", payloadExt: "txt", inline: true, meta: { auditType: "REVIEW_CONTROL" } });
    ledger.sealSession(name);
    return id;
  } finally { ledger.close(); }
}

/** Raw SQL with every trigger lifted and put back: what a workspace writer without keys can do. */
function raw(workspace: string, run: (db: Database.Database) => void): void {
  const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
  try {
    const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string; sql: string }>;
    for (const trigger of triggers) db.exec(`DROP TRIGGER "${trigger.name}"`);
    try { run(db); } finally { for (const trigger of triggers) db.exec(trigger.sql); }
  } finally { db.close(); }
}

const check = (workspace: string) => verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
const verify = (workspace: string) => verifyLedgerIntegrity(workspace, { trust: workspaceSelfTrust(workspace), sessionQuarantine: true });
const refusalRows = (workspace: string) => {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.getAllEvents().filter(event => JSON.parse(event.meta_json).auditType === "SESSION_START_REFUSED" && event.writer_sig !== "planted")
      .map(event => JSON.parse(event.payload_inline ?? "{}") as Record<string, unknown>);
  } finally { ledger.close(); }
};

describe("F5: the refusal-record dedupe", () => {
  test("a planted, unsigned refusal row dated a year ahead does not silence the record of a real refusal", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const damaged = controlSession(workspace);
    raw(workspace, db => db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE id = ?").run(damaged));
    const first = refusal(() => startAndClose(workspace));
    const recorded = refusalRows(workspace);
    expect(recorded).toHaveLength(1);
    const planted = { ...recorded[0], sessionId: "planted" };
    raw(workspace, db => {
      const last = db.prepare("SELECT event_hash FROM evidence_events ORDER BY rowid DESC LIMIT 1").pluck().get() as string;
      db.prepare(`INSERT INTO evidence_events (id, ts, session_id, runtime, event_type, payload_path, payload_inline, payload_sha256, meta_json, prev_event_hash, event_hash, writer_sig)
        VALUES (?, ?, 'planted', 'unknown', 'audit', NULL, ?, ?, ?, ?, ?, 'planted')`).run(randomUUID(), Date.now() + 365 * 86_400_000, JSON.stringify(planted),
        sha256Hex(JSON.stringify(planted)), JSON.stringify({ auditType: "SESSION_START_REFUSED" }), last, "f".repeat(64));
    });
    // An hour later the genuine refusal is recorded again: the planted future row does not count.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    refusal(() => startAndClose(workspace));
    expect(refusalRows(workspace)).toHaveLength(2);
    expect(first.message).toContain(`Event ${damaged} writer signature invalid`);
  });

  test("a planted, unsigned refusal row dated now that names the exact findings does not count as recorded", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const damaged = controlSession(workspace), plantedId = randomUUID();
    raw(workspace, db => db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE id = ?").run(damaged));
    const plant = (findingsSha256: string) => raw(workspace, db => {
      const payload = JSON.stringify({ sessionId: "planted", code: "AMC_EVIDENCE_INTEGRITY", firstFailure: `Event ${damaged} writer signature invalid`, findingsSha256 });
      const last = db.prepare("SELECT event_hash FROM evidence_events WHERE id != ? ORDER BY rowid DESC LIMIT 1").pluck().get(plantedId) as string;
      db.prepare("DELETE FROM evidence_events WHERE id = ?").run(plantedId);
      db.prepare(`INSERT INTO evidence_events (id, ts, session_id, runtime, event_type, payload_path, payload_inline, payload_sha256, meta_json, prev_event_hash, event_hash, writer_sig)
        VALUES (?, ?, 'planted', 'unknown', 'audit', NULL, ?, ?, ?, ?, ?, 'planted')`).run(plantedId, Date.now(), payload, sha256Hex(payload),
        JSON.stringify({ auditType: "SESSION_START_REFUSED" }), last, "f".repeat(64));
    });
    // The planted row's own findings name only its id, so it can carry the digest of the findings it causes.
    plant("0".repeat(64));
    plant(sha256Hex(canonicalize(check(workspace).chain.errors)));
    refusal(() => startAndClose(workspace));
    expect(refusalRows(workspace)).toHaveLength(1);
  });

  test("a refusal with a different set of findings is recorded even when its first finding is the same", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const first = controlSession(workspace), second = controlSession(workspace);
    raw(workspace, db => db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE id = ?").run(first));
    refusal(() => startAndClose(workspace));
    raw(workspace, db => db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE id = ?").run(second));
    refusal(() => startAndClose(workspace));
    const rows = refusalRows(workspace);
    expect(rows).toHaveLength(2);
    expect(rows.map(row => row.firstFailure)).toEqual([`Event ${first} writer signature invalid`, `Event ${first} writer signature invalid`]);
    expect(new Set(rows.map(row => row.findingsSha256)).size).toBe(2);
  });
});

describe("F6: what this machine saw sealed or recorded", () => {
  test("a closed native session this machine saw sealed, whose seal was stripped, refuses the start as amc verify does", () => {
    const workspace = workspaceAt();
    const sealed = startAndClose(workspace);
    startAndClose(workspace);
    raw(workspace, db => db.prepare("UPDATE sessions SET session_seal_sig = NULL, session_final_event_hash = NULL, ended_ts = NULL WHERE session_id = ?").run(sealed));
    const expected = `Session ${sealed} was sealed when this machine last verified the store, and its seal is gone`;
    expect(check(workspace).chain.errors).toContain(expected);
    expect(refusal(() => startAndClose(workspace)).message).toContain(expected);
    expect(verify(workspace).ok).toBe(false);
  });

  test("a deleted record of an open session this machine saw refuses the incremental start", () => {
    const workspace = workspaceAt();
    const open = new SessionService(workspace);
    open.open(OPEN);
    startAndClose(workspace);
    raw(workspace, db => db.prepare("DELETE FROM sessions WHERE session_id = ?").run(open.sessionId));
    const verdict = check(workspace);
    expect(lastStartVerification().mode).toBe("incremental");
    expect(verdict.chain.errors).toContain(`Session ${open.sessionId} had a record when this machine last verified the store, and its record is gone`);
    expect(verify(workspace).ok).toBe(false);
    open.disposeWithoutClosing();
  });

  test("a deleted sealed record this machine saw, whose rows remain, refuses the full start that the changed sealed records force", () => {
    const workspace = workspaceAt();
    const name = `recorded-${randomUUID()}`;
    controlSession(workspace, name);
    startAndClose(workspace);
    raw(workspace, db => db.prepare("DELETE FROM sessions WHERE session_id = ?").run(name));
    const verdict = check(workspace);
    expect(lastStartVerification().mode).toBe("full");
    expect(lastFullStartReason()).toBe("sealed-records-changed");
    expect(verdict.chain.errors).toContain(`Session ${name} had a record when this machine last verified the store, and its record is gone`);
    expect(verify(workspace).ok).toBe(false);
  });

  test("without an earlier verification on this machine, a lost record is an eligible orphan: the start names it and proceeds, as the C16 design and docs say", () => {
    const workspace = workspaceAt();
    const name = `unknown-${randomUUID()}`;
    controlSession(workspace, name);
    raw(workspace, db => db.prepare("DELETE FROM sessions WHERE session_id = ?").run(name));
    const verdict = check(workspace);
    expect(verdict.chain.ok).toBe(true);
    expect(verdict.sessions.orphans?.map(orphan => orphan.sessionId)).toEqual([name]);
    expect(verify(workspace).ok).toBe(false);
  });
});

describe("the start summary: digests, save-time validation, and a pointer independent of the mark key", () => {
  test("an over-long session id is kept by digest, and losing its record is still detected", () => {
    const workspace = workspaceAt();
    const long = `long-${"x".repeat(600)}`;
    controlSession(workspace, long);
    startAndClose(workspace);
    raw(workspace, db => db.prepare("DELETE FROM sessions WHERE session_id = ?").run(long));
    // The id is shown as one line of bounded length (oneLineText), as every finding names it.
    expect(check(workspace).chain.errors).toEqual([`Session ${oneLineText(long)} had a record when this machine last verified the store, and its record is gone`]);
  });

  test("a summary that would not read back is refused at save", () => {
    expect(() => saveStartSummary({ v: 1, streams: { evidence: { count: 1, head: "GENESIS" }, outcome: { count: 0, head: "GENESIS_OUTCOME" } },
      sessions: { recorded: ["not-a-digest"], sealed: [] }, headEpoch: 0, operational: null })).toThrow(StartSummaryInvalid);
  });

  test("a corrupt summary where one was recorded is reported and refuses the full start", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const dir = join(highWaterPath(), "..", "session-start");
    for (const file of readdirSync(dir)) writeFileSync(join(dir, file), "{ corrupt");
    const verdict = check(workspace);
    expect(lastStartVerification().mode).toBe("full");
    expect(verdict.chain.errors[0]).toMatch(/^This machine's record of the store at its last verified start cannot be read, so sessions lost since cannot be checked\./);
  });

  test("a mark that cannot be read refuses the start, because AMC cannot say what is missing", () => {
    const workspace = workspaceAt();
    controlSession(workspace, "known");
    startAndClose(workspace);
    raw(workspace, db => db.prepare("DELETE FROM sessions WHERE session_id = 'known'").run());
    const read = highWater.readHighWater;
    vi.spyOn(highWater, "readHighWater").mockImplementation((key, ...rest) => {
      if (key.startsWith("session-start-pointer:")) throw new Error("not readable");
      return read(key, ...rest);
    });
    expect(check(workspace).chain).toEqual({ ok: false, errors: ["This machine's record of the store cannot be read, so sessions lost since cannot be checked."] });
  });

  test("after a person accepts an older head, sessions it dropped are named once and sessions start again", async () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const backup = join(workspace, "..", "evidence-backup.sqlite"), live = join(workspace, ".amc", "evidence.sqlite");
    const copy = openLedger(workspace, { readonly: true });
    try { copy.db.exec(`VACUUM INTO '${backup}'`); } finally { copy.close(); }
    startAndClose(workspace); startAndClose(workspace);
    closeAllSqlitePools(); // the restore happens outside this process: no pooled connection keeps the replaced file open
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${live}${suffix}`, { force: true });
    copyFileSync(backup, live);
    expect(refusal(() => startAndClose(workspace)).message).toContain("amc session accept-head");
    clearAgentMarkersForTest();
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    // The passphrase is typed at accept-head's own prompt, never taken from the environment.
    const typed = process.env.AMC_VAULT_PASSPHRASE!;
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    const shown: string[] = [];
    try { expect(await acceptOlderLedgerHead(workspace, "restored the backup on purpose", async lines => { shown.push(...lines); return true; }, { ask: async () => typed })).not.toBeNull(); }
    finally { if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY; vi.stubEnv("AMC_VAULT_PASSPHRASE", typed); }
    // Shown before the person confirmed, and signed into the acceptance row.
    expect(shown).toContain("Sessions this machine had seen that are no longer in the evidence: 1. Their id digests are recorded in the acceptance.");
    const accepted = openLedger(workspace, { readonly: true });
    try {
      const row = accepted.getAllEvents().map(event => JSON.parse(event.meta_json) as { acceptance?: { droppedSessions?: { count: number; sha256: string[] } } })
        .find(meta => meta.acceptance !== undefined);
      expect(row?.acceptance?.droppedSessions?.count).toBe(1);
      expect(row?.acceptance?.droppedSessions?.sha256).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
    } finally { accepted.close(); }
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(startAndClose(workspace)).toMatch(/^[0-9a-f-]{36}$/);
    expect(said.mock.calls.map(([text]) => String(text)).join("")).toMatch(/Accepted older head: 1 session\(s\) this machine had seen are no longer in the evidence\./);
    said.mockClear();
    startAndClose(workspace);
    expect(said.mock.calls.map(([text]) => String(text)).join("")).not.toContain("Accepted older head");
  });

  test("a missing summary file beside its pointer (a partial write) refuses the start", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const dir = join(highWaterPath(), "..", "session-start");
    for (const file of readdirSync(dir)) rmSync(join(dir, file));
    expect(check(workspace).chain.errors[0]).toMatch(/^This machine's record of the store at its last verified start cannot be read/);
  });

  test("an unreadable summary recorded after an accepted head refuses: only a later acceptance excuses it", async () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const backup = join(workspace, "..", "evidence-backup.sqlite"), live = join(workspace, ".amc", "evidence.sqlite");
    const copy = openLedger(workspace, { readonly: true });
    try { copy.db.exec(`VACUUM INTO '${backup}'`); } finally { copy.close(); }
    startAndClose(workspace);
    closeAllSqlitePools(); // the restore happens outside this process: no pooled connection keeps the replaced file open
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${live}${suffix}`, { force: true });
    copyFileSync(backup, live);
    clearAgentMarkersForTest();
    const typed = process.env.AMC_VAULT_PASSPHRASE!, tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    try { expect(await acceptOlderLedgerHead(workspace, "restored the backup on purpose", async () => true, { ask: async () => typed })).not.toBeNull(); }
    finally { if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY; vi.stubEnv("AMC_VAULT_PASSPHRASE", typed); }
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    startAndClose(workspace); // records a summary under the accepted head epoch
    const dir = join(highWaterPath(), "..", "session-start");
    for (const file of readdirSync(dir)) writeFileSync(join(dir, file), "{ corrupt");
    expect(check(workspace).chain.errors[0]).toMatch(/^This machine's record of the store at its last verified start cannot be read/);
  });

  test("a session deleted before a trust change is still detected", () => {
    const workspace = workspaceAt();
    const name = `recorded-${randomUUID()}`;
    controlSession(workspace, name);
    startAndClose(workspace);
    raw(workspace, db => db.prepare("DELETE FROM sessions WHERE session_id = ?").run(name));
    const changed = { ...workspaceSelfTrust(workspace) };
    const trust = { ...changed, distrust: [...changed.distrust, { keyId: "a".repeat(64), distrustedFrom: null, reason: "unspecified" as const, note: "unrelated", source: "test" }] };
    expect(verifySessionStartHistory(workspace, trust).chain.errors).toContain(`Session ${name} had a record when this machine last verified the store, and its record is gone`);
    expect(lastStartVerification().mode).toBe("full");
  });

  test("a session deleted before a clock epoch change is still detected", () => {
    const workspace = workspaceAt();
    const name = `recorded-${randomUUID()}`;
    controlSession(workspace, name);
    startAndClose(workspace);
    raw(workspace, db => db.prepare("DELETE FROM sessions WHERE session_id = ?").run(name));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() - 3 * 86_400_000); // the marks now read as dated in the future
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(check(workspace).chain.errors).toContain(`Session ${name} had a record when this machine last verified the store, and its record is gone`);
  });
});

describe("F8: a mark dated in the future", () => {
  test("a full pass under the current clock replaces it, says so once, and the next start is incremental again", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    vi.useFakeTimers({ toFake: ["Date"] });
    const real = Date.now();
    // Only the record is written while the clock is ahead (no session ends in the future).
    vi.setSystemTime(real + 3 * 86_400_000);
    expect(check(workspace).chain.ok).toBe(true);
    vi.setSystemTime(real);
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(check(workspace).chain).toEqual({ ok: true, errors: [] });
    expect(lastStartVerification().mode).toBe("full");
    expect(lastFullStartReason()).toBe("clock-ahead");
    expect(said.mock.calls.map(([text]) => String(text)).filter(text => text.includes("dated")).join("")).toMatch(/was recorded \d+ h ahead of this clock/);
    said.mockClear();
    expect(check(workspace).chain.ok).toBe(true);
    expect(lastStartVerification().mode).toBe("incremental");
    expect(said.mock.calls.map(([text]) => String(text)).some(text => text.includes("dated"))).toBe(false);
  });

  test("an incremental pass never lowers or re-dates a mark", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    controlSession(workspace);
    const raised = vi.spyOn(highWater, "recordHighWater");
    expect(check(workspace).chain.ok).toBe(true);
    expect(lastStartVerification().mode).toBe("incremental");
    const keys = raised.mock.calls.map(([key]) => key);
    expect(keys.some(key => key.includes(":clock"))).toBe(false);
    expect(keys.some(key => key.endsWith(":full"))).toBe(false);
    const state = JSON.parse(readFileSync(highWaterPath(), "utf8")) as { entries: Record<string, { sequence: number }> };
    for (const [key, entry] of Object.entries(state.entries)) if (key.startsWith("session-start-verified-v2:") && key.endsWith(":full")) expect(entry.sequence).toBeLessThanOrEqual(Date.now());
  });
});

describe("start versus amc verify over the review tamper set", () => {
  test.each([
    ["a sealed session's seal stripped", (workspace: string, ids: { sealed: string; recorded: string; row: string }) =>
      raw(workspace, db => db.prepare("UPDATE sessions SET session_seal_sig = NULL, session_final_event_hash = NULL, ended_ts = NULL WHERE session_id = ?").run(ids.sealed))],
    ["a recorded session's record deleted", (workspace: string, ids: { sealed: string; recorded: string; row: string }) =>
      raw(workspace, db => db.prepare("DELETE FROM sessions WHERE session_id = ?").run(ids.recorded))],
    ["a row's signature damaged after the mark", (workspace: string, ids: { sealed: string; recorded: string; row: string }) =>
      raw(workspace, db => db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE id = ?").run(ids.row))]
  ])("%s: the start refuses whenever amc verify refuses", (_name, tamper) => {
    const workspace = workspaceAt();
    const recorded = `recorded-${randomUUID()}`;
    controlSession(workspace, recorded);
    const sealed = startAndClose(workspace);
    startAndClose(workspace);
    const row = controlSession(workspace);
    tamper(workspace, { sealed, recorded, row });
    expect(verify(workspace).ok).toBe(false);
    expect(check(workspace).chain.ok).toBe(false);
  });
});

function fullOnce(): void {
  vi.spyOn(startPolicy, "startAuthenticationPolicy").mockReturnValueOnce({ mode: "full", reason: "workspace-config" });
}

/** Run a second connection once while this start collects its machine-local marks. `late`: this start has read the mark already. */
function whileReadingMark(matches: (key: string) => boolean, write: () => void, late = false): () => boolean {
  const read = highWater.readHighWater;
  let ran = false;
  vi.spyOn(highWater, "readHighWater").mockImplementation((key, options) => {
    const known = read(key, options);
    if (ran || !matches(key)) return known;
    ran = true;
    write();
    return late ? known : read(key, options);
  });
  return () => ran;
}

const pointer = (key: string) => key.startsWith("session-start-pointer:");
const rowsMark = (key: string) => key.startsWith("session-start-verified-") && key.endsWith(":rows");

describe("session starts alongside another writer", () => {
  test("full starts compare the marked position in store order when row ids have gaps", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    expect(check(workspace).chain.ok).toBe(true);
    raw(workspace, db => db.exec("UPDATE evidence_events SET rowid = rowid + 10000"));
    for (let pass = 0; pass < 2; pass++) {
      expect(check(workspace).chain).toEqual({ ok: true, errors: [] });
      expect(lastStartVerification().mode).toBe("full");
    }
  });

  test("a seal with no additional evidence row stays known to the next incremental start", () => {
    const workspace = workspaceAt(), writer = openLedger(workspace);
    try {
      writer.startSession({ sessionId: "one", runtime: "unknown", binaryPath: "test", binarySha256: sha256Hex("test") });
      writer.appendEvidence({ sessionId: "one", runtime: "unknown", eventType: "audit", payload: "one", inline: true });
      expect(check(workspace).chain.ok).toBe(true);
      writer.sealSession("one");
    } finally { writer.close(); }
    expect(check(workspace).chain.ok).toBe(true);
    expect(check(workspace).chain.ok).toBe(true);
    expect(lastStartVerification().mode).toBe("incremental");
    raw(workspace, db => db.exec("UPDATE sessions SET session_seal_sig = NULL, session_final_event_hash = NULL, ended_ts = NULL WHERE session_id = 'one'"));
    expect(check(workspace).chain.errors).toContain("Session one was sealed when this machine last verified the store, and its seal is gone");
  });

  test("a full pass retains the sessions known by either summary", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    const read = () => JSON.parse(readFileSync(highWaterPath(), "utf8")) as { entries: Record<string, highWater.HighWaterEntry> };
    const before = read(), key = Object.keys(before.entries).find(pointer)!;
    const open = new SessionService(workspace);
    try {
      open.open(OPEN);
      expect(check(workspace).chain.ok).toBe(true);
      const current = read();
      writeFileSync(highWaterPath(), canonicalize({ ...current, entries: { ...current.entries, [key]: before.entries[key] } }));
      raw(workspace, db => db.prepare("DELETE FROM sessions WHERE session_id = ?").run(open.sessionId));
      expect(check(workspace).chain.errors).toContain(`Session ${open.sessionId} had a record when this machine last verified the store, and its record is gone`);
      expect(lastStartVerification().mode).toBe("full");
    } finally { open.disposeWithoutClosing(); }
  });

  test.each(["incremental", "full"])("%s starts see a chat recorded during the mark read", mode => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    let other;
    const ran = whileReadingMark(mode === "full" ? pointer : rowsMark, () => {
      controlSession(workspace);
      other = check(workspace).chain;
    });
    if (mode === "full") fullOnce();
    const result = check(workspace);
    expect(ran()).toBe(true);
    expect(other).toEqual({ ok: true, errors: [] });
    expect(result.chain).toEqual({ ok: true, errors: [] });
  });

  test.each(["incremental", "full"])("%s starts keep the newest summary when an earlier snapshot finishes last", mode => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    controlSession(workspace);
    const verifyEvents = eventChecks.verifyEvents;
    let other;
    vi.spyOn(eventChecks, "verifyEvents").mockImplementationOnce((...args) => {
      controlSession(workspace, "parallel");
      other = check(workspace).chain;
      verifyEvents(...args);
    });
    if (mode === "full") fullOnce();
    const result = check(workspace);
    expect(other).toEqual({ ok: true, errors: [] });
    expect(result.chain).toEqual({ ok: true, errors: [] });
    raw(workspace, db => db.exec("DELETE FROM sessions WHERE session_id = 'parallel'"));
    expect(sessionsDroppedSinceLastStart(workspace)).toEqual([sha256Hex("parallel")]);
    fullOnce();
    expect(check(workspace).chain.errors).toContain("Session parallel had a record when this machine last verified the store, and its record is gone");
  });

  test.each(["incremental", "full"])("%s starts never forget a chat that another start has seen, also when its record goes meanwhile", mode => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    let other;
    const ran = whileReadingMark(pointer, () => {
      controlSession(workspace, "parallel");
      other = check(workspace).chain;
      raw(workspace, db => db.exec("DELETE FROM sessions WHERE session_id = 'parallel'"));
      controlSession(workspace);
    }, true);
    if (mode === "full") fullOnce();
    check(workspace);
    expect(ran()).toBe(true);
    expect(other).toEqual({ ok: true, errors: [] });
    expect(check(workspace).chain.errors).toContain("Session parallel had a record when this machine last verified the store, and its record is gone");
  });

  test("a session sealed while a snapshot is open is judged on the next incremental start", () => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    controlSession(workspace);
    vi.useFakeTimers({ toFake: ["Date"] });
    const verifyEvents = eventChecks.verifyEvents;
    vi.spyOn(eventChecks, "verifyEvents").mockImplementationOnce((...args) => {
      controlSession(workspace);
      vi.setSystemTime(Date.now() + 1_000);
      verifyEvents(...args);
    });
    expect(check(workspace).chain.ok).toBe(true);
    expect(check(workspace).chain.ok).toBe(true);
    expect(lastStartVerification().mode).toBe("incremental");
  });

  test.each(["pointer", "rows", "sessions", "full"])("the reader after writing %s uses a full pass until the summary is published", part => {
    const workspace = workspaceAt();
    startAndClose(workspace);
    controlSession(workspace);
    const record = highWater.recordHighWater;
    let result, pass;
    let ran = false;
    vi.spyOn(highWater, "recordHighWater").mockImplementation((key, ...args) => {
      const raised = record(key, ...args);
      if (!ran && (part === "pointer" ? pointer(key) : key.startsWith("session-start-verified-") && key.endsWith(`:${part}`))) {
        ran = true;
        result = check(workspace).chain;
        pass = lastStartVerification().mode;
      }
      return raised;
    });
    fullOnce();
    expect(check(workspace).chain.ok).toBe(true);
    expect(result).toEqual({ ok: true, errors: [] });
    expect(pass).toBe("full");
    expect(check(workspace).chain.ok).toBe(true);
    expect(lastStartVerification().mode).toBe("incremental");
  });

  describe.each(["incremental", "full"])("%s comparisons", mode => {
    test.each([
      ["missing marked row", "DELETE FROM evidence_events WHERE session_id = 'known'", /The evidence row this machine verified at position \d+ is gone/],
      ["changed marked row", "UPDATE evidence_events SET writer_sig = '00' WHERE session_id = 'known'", /Event \S+ (differs from the row this machine verified|writer signature invalid)/],
      ["missing session", "DELETE FROM sessions WHERE session_id = 'known'", /Session known had a record when this machine last verified the store, and its record is gone/],
      ["missing seal", "UPDATE sessions SET session_seal_sig = NULL, session_final_event_hash = NULL, ended_ts = NULL WHERE session_id = 'known'",
        /Session known was sealed when this machine last verified the store, and its seal is gone/],
      ["changed seal", "UPDATE sessions SET session_seal_sig = '00' WHERE session_id = 'known'", /Session known seal signature invalid/]
    ] as const)("refuse a %s during the read of the marks", (_name, sql, finding) => {
      const workspace = workspaceAt();
      startAndClose(workspace);
      controlSession(workspace, "known");
      expect(check(workspace).chain.ok).toBe(true);
      const ran = whileReadingMark(mode === "full" ? pointer : rowsMark, () => raw(workspace, db => db.exec(sql)));
      if (mode === "full") fullOnce();
      const result = check(workspace);
      expect(ran()).toBe(true);
      expect(result.chain.ok).toBe(false);
      expect(result.chain.errors).toContainEqual(expect.stringMatching(finding));
    });
  });
});
