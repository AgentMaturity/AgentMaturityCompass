import Database from "better-sqlite3";
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { withReplaySource } from "../src/agent/replaySourceSnapshot.js";
import { getPrivateKeyPem, getPublicKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { openLedger } from "../src/ledger/ledger.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import * as jsonlEvents from "../src/persistence/jsonl/jsonlEventLog.js";
import { loadCompleteSessionEventHistory, loadSessionEventHistory, loadSessionEventHistoryWithTrust } from "../src/session/sessionEventHistory.js";
import { SessionService } from "../src/session/sessionService.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { publishSessionQuarantine } from "../src/session/sessionOrphanRepair.js";
import { embedEnvelope, SESSION_GENESIS } from "../src/session/sessionTypes.js";
import { readBoundedSubjectEvidence, readVerifiedSubjectMatches, searchSessionSubjects } from "../src/session/sessionSubjectSearch.js";
import * as subjectContent from "../src/session/subjectSearchContent.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import type { SessionRecord } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { setMode } from "../src/mode/mode.js";
import { CHECKPOINT_SALT_BYTES } from "../src/tools/builtin/fileCheckpoint.js";

let workspace: string;
const marker = "subject-fixture-unique";
const sessionId = "search-fixture";

beforeEach(() => {
  for (const name of [...AGENT_ENV_MARKERS, "AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-subject-search-fixture");
  vi.stubGlobal("process", Object.create(process, { stdin: { value: { isTTY: true } } }));
  workspace = mkdtempSync(join(tmpdir(), "amc-subject-search-"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  lockVault(workspace);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

function record(backend: "sqlite" | "jsonl", anchor = sessionId, message = marker) {
  const session = new SessionService(workspace, openSessionEventStore(workspace, backend));
  try {
    session.open({ sessionId: anchor, agentId: "default", harnessVersion: "synthetic-search-fixture",
      compositionDigest: sha256Hex("fixture composition"), policyDigest: sha256Hex("fixture policy") });
    session.startTurn({ trigger: "user" });
    const row = session.recordUserMessage(message);
    session.endTurn({ reason: "complete" });
    session.sealTurn();
    session.close({ reason: "completed" });
    return row.eventId;
  } finally { session.disposeWithoutClosing(); }
}

function writeOldFormatFixture(id: string, hasEvents: boolean) {
  const store = openSessionEventStore(workspace, "jsonl");
  let tail: string;
  try {
    store.startSession({ sessionId: id, runtime: "unknown", binaryPath: "legacy-fixture", binarySha256: sha256Hex("fixture executable") });
    tail = hasEvents ? store.appendSessionEvent({ sessionId: id, runtime: "unknown", eventType: "audit", meta: { fixture: "ordinary audit" } }).eventHash
      : sha256Hex("EMPTY_SESSION");
  } finally { store.close(); }
  const signature = signHexDigest(tail, getPrivateKeyPem(workspace, "ledger-row"));
  appendFileSync(jsonlEvents.jsonlSessionsPath(workspace), JSON.stringify({ op: "seal", session_id: id, ended_ts: Date.now(),
    session_final_event_hash: tail, session_seal_sig: signature }) + "\n");
}

test("searches intact JSONL evidence only after the eligible legacy-empty finding has a current quarantine", async () => {
  const eventId = record("jsonl");
  const orphan = "search-legacy-empty-fixture";
  writeOldFormatFixture(orphan, false);
  const detail = /legacy empty seal.*amc session verify --orphans.*amc session verify --quarantine/;
  expect.soft(() => readBoundedSubjectEvidence(workspace)).toThrow(detail);
  expect.soft(searchSessionSubjects(workspace, [marker])).toMatchObject({ hits: [], coverageFailures: ["history-unverified"], historyRefusal: expect.stringMatching(detail) });
  await publishSessionQuarantine(workspace, orphan, "quarantine");
  const bounded = readBoundedSubjectEvidence(workspace);
  expect(bounded.quarantinedSessions).toEqual([orphan]);
  expect(bounded.rows.some(row => row.id === eventId)).toBe(true);
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({
    complete: false, coverageFailures: [], quarantinedSessions: [orphan], hits: [{ eventId }],
    contentOmissions: [{ code: "quarantined-sessions", count: 1, rows: [] }]
  });
  await publishSessionQuarantine(workspace, orphan, "unquarantine");
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ hits: [], coverageFailures: ["history-unverified"], historyRefusal: expect.stringMatching(detail) });
});

test("names the authenticated seal downgrade instead of search safety limits", () => {
  record("jsonl");
  writeOldFormatFixture("search-late-legacy-fixture", true);
  const detail = /TAMPERED: .*legacy seal after the session seal format cutover/;
  expect.soft(() => readBoundedSubjectEvidence(workspace)).toThrow(detail);
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ hits: [], coverageFailures: ["history-unverified"], historyRefusal: expect.stringMatching(detail) });
});

test("authenticates quarantine for a row-bearing session without searching its content or exposing an unsafe ID", async () => {
  const eventId = record("jsonl");
  const omittedId = `excluded-${marker}`;
  const store = openSessionEventStore(workspace, "jsonl");
  try {
    store.startSession({ sessionId: omittedId, runtime: "amc", binaryPath: "default", binarySha256: sha256Hex("fixture executable") });
    const envelope = { v: 1, sessionId: omittedId, turn: null, step: null, surface: { op: "none" }, synthetic: false } as const;
    const first = store.appendSessionEvent({ sessionId: omittedId, runtime: "amc", eventType: "session/open",
      meta: embedEnvelope({ agentId: "default" }, { ...envelope, seq: 0, prevSessionEventHash: SESSION_GENESIS }) });
    store.appendSessionEvent({ sessionId: omittedId, runtime: "amc", eventType: "session/close", payload: marker,
      meta: embedEnvelope({ reason: "fixture" }, { ...envelope, seq: 1, prevSessionEventHash: first.eventHash }) });
  } finally { store.close(); }
  const rejected = searchSessionSubjects(workspace, [marker]);
  expect(rejected).toMatchObject({ hits: [], coverageFailures: ["history-unverified"], historyRefusal: expect.stringMatching(/session\/close.*seal.*--quarantine/) });
  expect(JSON.stringify(rejected)).not.toContain(marker);
  await publishSessionQuarantine(workspace, omittedId, "quarantine");
  const read = vi.spyOn(subjectContent, "readSubjectRowContent");
  try {
    const result = searchSessionSubjects(workspace, [marker]);
    expect(result).toMatchObject({ hits: [{ eventId }], coverageFailures: [], quarantinedSessions: [],
      contentOmissions: [{ code: "quarantined-sessions", count: 1, rows: [] }] });
    expect(read.mock.calls.map(([, row]) => row.session_id)).toEqual(Array.from({ length: result.rowsScanned }, () => sessionId));
    expect(result.rowsChecked).toBe(result.rowsScanned + 2);
    expect(JSON.stringify(result)).not.toContain(marker);
  } finally { read.mockRestore(); }
});

test.each(["sqlite", "jsonl"] as const)("an expired %s start record without events is read past but searched only after quarantine", async backend => {
  const eventId = record(backend);
  const recordOnly = "start-without-events";
  const raw = openSessionEventStore(workspace, backend);
  try { raw.startSession({ sessionId: recordOnly, runtime: "amc", binaryPath: "default", binarySha256: sha256Hex("fixture executable") }); }
  finally { raw.close(); }
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
  try {
    const canonical = realpathSync(workspace);
    expect(loadSessionEventHistory({ workspace }).verification.quarantinedSessions).toBeUndefined();
    expect(loadSessionEventHistoryWithTrust({ workspace: canonical }, workspaceSelfTrust(canonical)).history.events.some(row => row.id === eventId)).toBe(true);
    expect(loadCompleteSessionEventHistory({ workspace }).events.some(row => row.id === eventId)).toBe(true);
    const detail = /MISSING: .*start record has no signed events.*amc session verify --orphans.*amc session verify --quarantine/;
    expect(() => readBoundedSubjectEvidence(workspace)).toThrow(detail);
    expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ hits: [], coverageFailures: ["history-unverified"], historyRefusal: expect.stringMatching(detail) });

    await publishSessionQuarantine(workspace, recordOnly, "quarantine");
    expect(loadSessionEventHistory({ workspace }).verification.quarantinedSessions).toEqual([recordOnly]);
    expect(loadCompleteSessionEventHistory({ workspace }).events.some(row => row.id === eventId)).toBe(true);
    expect(readBoundedSubjectEvidence(workspace).quarantinedSessions).toEqual([recordOnly]);
    expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: false, coverageFailures: [], hits: [{ eventId }],
      quarantinedSessions: [recordOnly], contentOmissions: [{ code: "quarantined-sessions", count: 1, rows: [] }] });
  } finally { clock.mockRestore(); }
});

function simulateLostRowsWithSeal(backend: "sqlite" | "jsonl"): void {
  const lost = "sealed-session-with-missing-rows";
  if (backend === "jsonl") {
    const events = join(workspace, ".amc", "jsonl", "events.jsonl");
    const prefix = readFileSync(events);
    record(backend, lost, "other session");
    writeFileSync(events, prefix);
    return;
  }
  const file = join(workspace, ".amc", "evidence.sqlite");
  const prefix = join(workspace, ".amc", "event-prefix.sqlite");
  let ledger = openLedger(workspace);
  try { ledger.db.prepare("VACUUM INTO ?").run(prefix); }
  finally { ledger.close(); }
  record(backend, lost, "other session");
  ledger = openLedger(workspace);
  let seal: SessionRecord;
  try { seal = ledger.db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(lost) as SessionRecord; }
  finally { ledger.close(); }
  closeSqlitePool(`ledger:${workspace}:${file}`);
  // Restore only the event prefix. Keep the later, legitimately sealed lifecycle record.
  const restored = new Database(prefix);
  try {
    restored.prepare(`INSERT INTO sessions (session_id, started_ts, ended_ts, runtime, binary_path, binary_sha256,
      session_final_event_hash, session_seal_sig) VALUES (@session_id, @started_ts, @ended_ts, @runtime,
      @binary_path, @binary_sha256, @session_final_event_hash, @session_seal_sig)`).run(seal);
  } finally { restored.close(); }
  renameSync(prefix, file);
}

test.each(["sqlite", "jsonl"] as const)("search refuses %s rows absent from a sealed session", backend => {
  const eventId = record(backend);
  expect(searchSessionSubjects(workspace, [marker]).hits.map(hit => hit.eventId)).toEqual([eventId]);
  simulateLostRowsWithSeal(backend);
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: false, hits: [],
    omissions: ["history-unverified"], trustRoot: null });
});

test.each(["sqlite", "jsonl"] as const)("bounded DSAR refuses %s rows absent from a sealed session", backend => {
  record(backend);
  expect(readBoundedSubjectEvidence(workspace).sealedSessionIds).toEqual(new Set([sessionId]));
  simulateLostRowsWithSeal(backend);
  expect(() => readBoundedSubjectEvidence(workspace)).toThrow(expect.objectContaining({ code: "history-unverified" }));
});

test.each(["sqlite", "jsonl"] as const)("trusted replay refuses %s rows absent from a sealed session", async backend => {
  record(backend);
  const replayWorkspace = mkdtempSync(join(tmpdir(), "amc-subject-replay-"));
  try {
    initWorkspace({ workspacePath: replayWorkspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
    const expectedMonitorFingerprint = sha256Hex(getPublicKeyPem(workspace, "monitor"));
    const input = { workspace, replayWorkspace, sessionId, expectedMonitorFingerprint };
    const read = vi.fn(({ history }) => history.sessionId);
    await expect(withReplaySource(input, read)).resolves.toBe(sessionId);
    read.mockClear();
    simulateLostRowsWithSeal(backend);
    await expect(withReplaySource(input, read)).rejects.toMatchObject({ code: "TAMPERED" });
    expect(read).not.toHaveBeenCalled();
  } finally { rmSync(replayWorkspace, { recursive: true, force: true }); }
});

test.each(["sqlite", "jsonl"] as const)("keeps an empty %s store unverified", backend => {
  openSessionEventStore(workspace, backend).close();
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: false, hits: [], rowsChecked: 0,
    omissions: ["history-unverified"], trustRoot: null });
});

test.each(["sqlite", "jsonl"] as const)("searches verified %s and returns no content or identifier", backend => {
  const eventId = record(backend, sessionId, `This mentions ${marker} and nobody needs the rest`);
  const file = join(workspace, backend === "sqlite" ? ".amc/evidence.sqlite" : ".amc/jsonl/events.jsonl");
  const before = readFileSync(file);
  const companion = backend === "sqlite" ? file + "-wal" : join(workspace, ".amc/jsonl/sessions.jsonl");
  const companionBefore = readFileSync(companion);
  const result = searchSessionSubjects(workspace, [marker.toUpperCase()]);
  expect(result.complete).toBe(true);
  expect(result.hits).toEqual([{ sessionId, eventId, eventHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    field: "blob", identifierIndex: 0, matchKind: "normalized", wholeField: false }]);
  expect(JSON.stringify(result)).not.toContain(marker);
  expect(JSON.stringify(result)).not.toContain("nobody needs the rest");
  expect(readFileSync(file)).toEqual(before);
  expect(readFileSync(companion)).toEqual(companionBefore);
  const access = readVerifiedSubjectMatches(workspace, result.hits, [marker.toUpperCase()]);
  expect(access.matches).toEqual([{ ...result.hits[0], value: marker }]);
  expect(readVerifiedSubjectMatches(workspace, [{ ...result.hits[0]!, eventHash: "0".repeat(64) }], [marker.toUpperCase()]).matches).toEqual([]);
  expect(searchSessionSubjects(workspace, [marker], "0".repeat(64))).toMatchObject({complete: false, hits: [], omissions: ["history-unverified"]});
  const pin = sha256Hex(getPublicKeyPem(workspace, "monitor"));
  expect(searchSessionSubjects(workspace, [marker], pin).trustRoot).toEqual({ monitorFingerprint: pin, anchored: true });
});

test("refuses malformed monitor pins and treats an empty environment pin as unset", () => {
  record("sqlite");
  const pin = sha256Hex(getPublicKeyPem(workspace, "monitor"));
  const refused = { complete: false, hits: [], omissions: ["history-unverified"], trustRoot: null };
  expect(searchSessionSubjects(workspace, [marker], "")).toMatchObject(refused);
  expect(searchSessionSubjects(workspace, [marker], pin.toUpperCase())).toMatchObject(refused);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", pin.toUpperCase());
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject(refused);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "");
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: true, trustRoot: { anchored: false } });
});

test("verifies inline bytes and searches signed metadata but excludes unsigned receipt fields", () => {
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
    ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "audit", inline: true,
      payload: marker, meta: { note: marker, receipt_sha256: "excluded-fixture-word" } });
  } finally { ledger.close(); }
  const result = searchSessionSubjects(workspace, [marker, "excluded-fixture-word"]);
  expect(result.hits.map(({field, matchKind, wholeField}) => ({field, matchKind, wholeField}))).toEqual([
    { field: "metadata", matchKind: "exact", wholeField: false }, { field: "inline", matchKind: "exact", wholeField: true }]);
});

test("withholds unsafe result addresses and refuses processes carrying an agent marker", () => {
  record("sqlite", marker, marker);
  const result = searchSessionSubjects(workspace, [marker]);
  expect(result.hits).toEqual([]);
  expect(result.omissions).toContain("unsafe-address");
  expect(result).toMatchObject({ coverageFailures: [], contentOmissions: [{ code: "unsafe-address", count: 6, rows: [] }] });
  vi.stubEnv("AMC_LEASE", "synthetic-agent-marker");
  expect(() => searchSessionSubjects(workspace, [marker])).toThrow("A person must run this command at a terminal.");
  vi.stubEnv("AMC_LEASE", undefined);
  setMode(workspace, "agent");
  expect(() => searchSessionSubjects(workspace, [marker])).toThrow("A person must run this command at a terminal.");
});

test("records archived and oversized signed rows as addressable manual omissions", () => {
  const ledger = openLedger(workspace);
  let oversized: string;
  let archived: string;
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
    oversized = ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit", inline: true,
      meta: { oversized: "x".repeat(256 * 1024) } }).id;
    archived = ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit", inline: true, payload: marker }).id;
    const triggers = ledger.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'evidence_events'").all() as { name: string }[];
    for (const { name } of triggers) ledger.db.exec(`DROP TRIGGER "${name.replaceAll('"', '""')}"`);
    ledger.db.prepare("UPDATE evidence_events SET archived = 1 WHERE id = ?").run(archived);
  } finally { ledger.close(); }
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: false, hits: [], coverageFailures: [],
    contentOmissions: [
      { code: "byte-limit", count: 1, rows: [{ sessionId, eventId: oversized }] },
      { code: "archived-or-pruned", count: 1, rows: [{ sessionId, eventId: archived }] }
    ] });
});

test("withholds a matching disk blob whose bytes or location do not verify", () => {
  const eventId = record("sqlite");
  const row = readBoundedSubjectEvidence(workspace).rows.find(candidate => candidate.id === eventId)!;
  const path = join(workspace, row.payload_path!);
  const original = readFileSync(path);
  writeFileSync(path, `tampered ${marker}`);
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({complete: false, hits: [], omissions: ["payload-unavailable"]});
  unlinkSync(path);
  const copy = join(workspace, "same-authentic-blob");
  writeFileSync(copy, original, { mode: 0o600 });
  symlinkSync(copy, path);
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({complete: false, hits: [], omissions: ["payload-unavailable"]});
});

test("refuses a 10,000-session workspace before authenticating or returning any rows and leaves evidence unchanged", () => {
  record("sqlite");
  const file = join(workspace, ".amc", "evidence.sqlite");
  const db = new Database(file);
  try {
    db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 9999)
      INSERT INTO sessions (session_id, started_ts, runtime, binary_path, binary_sha256)
      SELECT 'large-fixture-' || n, 1, 'unknown', 'fixture', 'fixture' FROM seq`);
  } finally { db.close(); }
  const wal = `${file}-wal`, before = readFileSync(file), beforeWal = readFileSync(wal);
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: false, hits: [], rowsScanned: 0, omissions: ["history-limit"] });
  expect(readFileSync(file)).toEqual(before);
  expect(readFileSync(wal)).toEqual(beforeWal);
});

test("authenticates and searches JSONL through bounded event visits", () => {
  record("jsonl");
  // The retained erasure path still uses the original bounded history reader.
  expect(readBoundedSubjectEvidence(workspace).sealedSessionIds.has(sessionId)).toBe(true);
  const wholeLog = vi.spyOn(jsonlEvents, "readEventRows");
  const events = vi.spyOn(jsonlEvents, "visitEventRows");
  try {
    const result = searchSessionSubjects(workspace, [marker]);
    expect(result.complete).toBe(true);
    expect(events).toHaveBeenCalledWith(realpathSync(workspace), expect.any(Function));
    expect(wholeLog).not.toHaveBeenCalled();
    expect(result.peakEventRows).toBeLessThan(128);
  } finally { events.mockRestore(); wholeLog.mockRestore(); }
});

test("withholds a provisional match when a later signed row fails authentication", () => {
  const eventId = record("jsonl");
  const file = join(workspace, ".amc/jsonl/events.jsonl");
  const lines = readFileSync(file, "utf8").trimEnd().split("\n");
  lines[lines.length - 1] = JSON.stringify({ ...JSON.parse(lines.at(-1)!), writer_sig: "invalid-signature" });
  writeFileSync(file, `${lines.join("\n")}\n`);
  const read = vi.spyOn(subjectContent, "readSubjectRowContent");
  try {
    expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: false, hits: [], omissions: ["history-unverified"] });
    expect(read.mock.calls.some(([, row]) => row.id === eventId)).toBe(true);
  } finally { read.mockRestore(); }
});

test("matches person-supplied digits against the existing phone detector and excludes neighboring text from access", () => {
  const eventId = record("sqlite", sessionId, "The test contact is 212 555 0147, with other private content");
  const result = searchSessionSubjects(workspace, ["2125550147"]);
  expect(result.hits).toEqual([{ sessionId, eventId, eventHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    field: "blob", identifierIndex: 0, matchKind: "detector", wholeField: false }]);
  const access = readVerifiedSubjectMatches(workspace, result.hits, ["2125550147"]);
  expect(access.matches[0]?.value).toBe("212 555 0147");
  expect(JSON.stringify(access)).not.toContain("other private content");
});

test("searches authenticated retained tool output and salted file pre-images", () => {
  const session = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"),
    { maxInlineBytes: 128, previewHeadBytes: 32, previewTailBytes: 16 });
  try {
    session.open({ sessionId, agentId: "default", harnessVersion: "synthetic-search-fixture",
      compositionDigest: sha256Hex("fixture composition"), policyDigest: sha256Hex("fixture policy") });
    session.startTurn({ trigger: "user" }); session.startStep();
    session.recordToolCall({ toolCallId: "fixture-call", toolName: "fixture", args: "{}", dispatch: "native", parentToken: null });
    session.retainFileCheckpoint(Buffer.concat([Buffer.alloc(CHECKPOINT_SALT_BYTES, 0xff), Buffer.from(marker)]), "fixture-call", 128);
    const output = "unrelated ".repeat(24) + marker + " unrelated".repeat(24);
    session.recordToolResult({ toolCallId: "fixture-call", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: output });
    session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn();
    session.close({ reason: "completed" });
  } finally { session.disposeWithoutClosing(); }
  const result = searchSessionSubjects(workspace, [marker]);
  expect(result.complete).toBe(true);
  expect(result.hits.map(hit => [hit.field, hit.wholeField])).toEqual([["pre-image", true], ["spill", false], ["spill", false]]);
});

test("stops at 200 hits and signals incomplete search", () => {
  const terms = Array.from({ length: 8 }, (_unused, index) => "result-limit-" + index);
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
    for (let index = 0; index < 13; index++) {
      ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "audit", inline: true,
        payload: terms.join(" "), meta: { note: terms.join(" ") } });
    }
  } finally { ledger.close(); }
  const result = searchSessionSubjects(workspace, terms);
  expect(result.hits).toHaveLength(200);
  expect(result.omissions).toEqual(["hit-limit"]);
  expect(result).toMatchObject({ coverageFailures: [], rowsScanned: 13,
    contentOmissions: [{ code: "hit-limit", count: 8, rows: [{ sessionId }] }] });
  expect(result.complete).toBe(false);
});

test("signals the time limit without exposing partially checked matches", () => {
  record("sqlite");
  const clock = vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValue(4000);
  try {
    expect(searchSessionSubjects(workspace, [marker])).toMatchObject({
      complete: false, hits: [], rowsScanned: 0, rowsChecked: 0, omissions: ["time-limit"]
    });
    clock.mockReset().mockReturnValueOnce(0).mockReturnValue(4000);
    expect(searchSessionSubjects(workspace, [marker], undefined, 9000)).toMatchObject({ complete: true, hits: [{ sessionId }] });
  } finally { clock.mockRestore(); }
});

test("reports visited progress when the deadline interrupts a row", () => {
  record("sqlite");
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const read = subjectContent.readSubjectRowContent;
  const content = vi.spyOn(subjectContent, "readSubjectRowContent").mockImplementationOnce((...input) => {
    read(...input);
    clock.mockReturnValue(3001);
  });
  try {
    expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: false, hits: [], omissions: ["time-limit"],
      rowsChecked: 1, rowsScanned: 0, sessionsChecked: 0, sessionsScanned: 0 });
  } finally { content.mockRestore(); clock.mockRestore(); }
});
