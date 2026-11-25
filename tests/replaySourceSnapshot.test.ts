import { generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { replayNativeSession } from "../src/agent/nativeRecordedReplay.js";
import { withReplaySource } from "../src/agent/replaySourceSnapshot.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { recordHarnessRecord } from "../src/harness/harnessEvidence.js";
import { readHighWater, recordHighWater, workspaceScope } from "../src/keys/highWater.js";
import { openLedger } from "../src/ledger/ledger.js";
import { loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { SessionService } from "../src/session/sessionService.js";
import { sessionJournalMarkKey } from "../src/session/writerFence.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import { loadTrustContext } from "../src/trust/trustContext.js";
import { signTrustList } from "../src/trust/trustList.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";
import { LOOP_MODEL, LOOP_PROVIDER, loopHarness, textStep } from "./helpers/agentLoopHarness.js";

const roots: string[] = [];
const workspaces: string[] = [];
function root(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "amc-replay-snapshot-")));
  roots.push(path);
  return path;
}

function workspace(path: string): string {
  mkdirSync(path);
  workspaces.push(path);
  initWorkspaceWithoutActionPolicy({ workspacePath: path, agentId: "default" });
  return path;
}

function closePool(path: string): void {
  closeSqlitePool(`ledger:${resolve(path)}:${join(path, ".amc", "evidence.sqlite")}`);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const path of workspaces.splice(0)) closePool(path);
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

function record(path: string): string {
  const service = new SessionService(path);
  const identity = sha256Hex("snapshot-fixture");
  service.open({ agentId: "default", harnessVersion: "test", compositionDigest: identity, policyDigest: identity });
  service.recordSystemPrompt("recorded");
  service.assertDispatchFence();
  const id = service.sessionId;
  service.close({ reason: "completed" });
  return id;
}

function fixture(keepWal = false) {
  const sandbox = root();
  const ownerHome = join(sandbox, "owner-home");
  vi.stubEnv("AMC_HOME", ownerHome);
  const workspacePath = workspace(join(sandbox, "source"));
  const replayWorkspace = workspace(join(sandbox, "replay"));
  const db = join(workspacePath, ".amc", "evidence.sqlite");
  const sessionId = record(workspacePath);
  if (!keepWal) closePool(workspacePath);
  const pem = getPublicKeyPem(workspacePath, "monitor");
  const expectedMonitorFingerprint = sha256Hex(pem);
  const amcHome = join(sandbox, "replay-home");
  mkdirSync(amcHome);
  vi.stubEnv("AMC_HOME", amcHome);
  return { input: { workspace: workspacePath, replayWorkspace, sessionId, expectedMonitorFingerprint }, amcHome, ownerHome, db, pem };
}

function snapshot(path: string): string[] {
  return readdirSync(path, { withFileTypes: true, recursive: true }).map(item => {
    const file = join(item.parentPath, item.name);
    const state = item.isFile() ? sha256Hex(readFileSync(file)) : "directory";
    const stat = statSync(file);
    return `${relative(path, file)}:${stat.mode}:${stat.mtimeMs}:${stat.ctimeMs}:${state}`;
  }).sort();
}

function markKeys(home: string): string[] {
  const file = join(home, "state", "high-water.json");
  return existsSync(file) ? Object.keys(JSON.parse(readFileSync(file, "utf8")).entries).sort() : [];
}

it("leaves the cold source untouched and records the destination's normal marks in AMC home", async () => {
  const sandbox = root();
  const sourceHome = join(sandbox, "source-home");
  vi.stubEnv("AMC_HOME", sourceHome);
  const run = loopHarness({ scripts: [textStep("recorded reply")] });
  workspaces.push(run.dir);
  roots.push(run.dir);
  recordHarnessRecord(run.session, { route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 256 } }, sources: [] });
  run.driver.followup("recorded input");
  await run.driver.whenIdle();
  run.finish();
  closePool(run.dir);
  const replayWorkspace = workspace(join(sandbox, "replay"));
  const input = { workspace: realpathSync(run.dir), sessionId: run.sessionId, replayWorkspace,
    expectedMonitorFingerprint: sha256Hex(getPublicKeyPem(run.dir, "monitor")) };
  const amcHome = root();
  // Preserve source folder consent without importing the source's high-water marks.
  mkdirSync(join(amcHome, "state"));
  writeFileSync(join(amcHome, "state", "workspace-trust.json"),
    readFileSync(join(sourceHome, "state", "workspace-trust.json")), { mode: 0o600 });
  const amc = join(input.workspace, ".amc");
  const mode = statSync(amc).mode & 0o777;
  const normalHome = root();
  // Both runs will write to the destination initialized under sourceHome. Carry only that store's cutover.
  const destinationCutover = `session-seal-boundary:sqlite:${sha256Hex(realpathSync(replayWorkspace))}`;
  const mark = readHighWater(destinationCutover, { amcHome: sourceHome });
  expect(mark).not.toBeNull();
  for (const home of [normalHome, amcHome]) expect(recordHighWater(destinationCutover, mark!.sequence, mark!.sha256, { amcHome: home })).toBe(true);
  expect(markKeys(amcHome)).toEqual([destinationCutover]);
  vi.stubEnv("AMC_HOME", normalHome);
  const normalSession = record(input.replayWorkspace);
  const normalJournal = sessionJournalMarkKey(input.replayWorkspace, normalSession);
  const normalMarks = markKeys(normalHome);
  expect(normalMarks).toContain(normalJournal);
  vi.stubEnv("AMC_HOME", amcHome);
  chmodSync(amc, 0o555);
  try {
    const sourceBefore = snapshot(input.workspace);
    expect(sourceBefore.some(entry => entry.includes("evidence.sqlite-wal") || entry.includes("evidence.sqlite-shm"))).toBe(false);
    const receipt = await replayNativeSession(input);
    expect(snapshot(input.workspace)).toEqual(sourceBefore);
    const replayJournal = sessionJournalMarkKey(input.replayWorkspace, receipt.sessionId);
    const replayMarks = markKeys(amcHome);
    expect(replayMarks).toContain(replayJournal);
    expect(replayMarks).toEqual(normalMarks.map(key => key === normalJournal ? replayJournal : key).sort());
    expect(replayMarks.filter(key => key.includes(workspaceScope(input.workspace)))).toEqual([]);
    expect(receipt).toMatchObject({ result: "reproduced", requests: 1 });
  } finally { chmodSync(amc, mode); }
});

it("refuses a write-open against the source ledger while its snapshot is in scope", async () => {
  const { input } = fixture();
  await withReplaySource(input, ({ history }) => {
    expect(() => openLedger(history.workspace).close()).toThrow(/permits only reads of its verified SQLite snapshot/);
  });
});

it("uses the normal verifier's monitor pin precedence and prevents self-reported bypasses", async () => {
  const { input: { expectedMonitorFingerprint, ...input } } = fixture();
  const read = vi.fn(({ authority }: Parameters<Parameters<typeof withReplaySource>[1]>[0]) => authority);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "a".repeat(64));
  await expect(withReplaySource(input, read)).rejects.toMatchObject({ code: "MONITOR_PIN_MISMATCH" });
  await expect(withReplaySource({ ...input, allowSelfReported: true }, read)).rejects.toMatchObject({ code: "MONITOR_PIN_MISMATCH" });
  expect(read).not.toHaveBeenCalled();
  const pinned = { fingerprint: expectedMonitorFingerprint, kind: "explicit-pin", trustListId: null };
  expect(await withReplaySource({ ...input, expectedMonitorFingerprint }, read)).toEqual(pinned);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", ` ${expectedMonitorFingerprint.toUpperCase()} `);
  expect(await withReplaySource({ ...input, allowSelfReported: true }, read)).toEqual(pinned);
});

it("keeps scratch private, reclaims a dead process's copy, and preserves an active process's copy", async () => {
  const { input } = fixture();
  const amc = join(input.replayWorkspace, ".amc");
  const dead = "replay-source-2147483647-Killed";
  const unrelated = "replay-source-2147483647-Manual";
  const live = `replay-source-${process.pid}-Active`;
  mkdirSync(join(amc, dead), { mode: 0o700 });
  mkdirSync(join(amc, unrelated), { mode: 0o700 });
  mkdirSync(join(amc, live), { mode: 0o700 });
  writeFileSync(join(amc, dead, "evidence.sqlite"), "stale scratch fixture");
  for (const name of [dead, live]) writeFileSync(join(amc, name, "snapshot-owner"), "amc-replay-source-v1\n", { mode: 0o600 });
  writeFileSync(join(amc, unrelated, "markerless-file"), "another program's data");
  const notice = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  await withReplaySource(input, () => {
    const names = readdirSync(amc).filter(name => name.startsWith("replay-source-")).sort();
    expect(names).toContain(unrelated);
    expect(names).toHaveLength(3);
    expect(names).toContain(live);
    expect(names).not.toContain(dead);
    const scratch = join(amc, names.find(name => name !== live && name !== unrelated)!);
    expect(statSync(scratch).mode & 0o777).toBe(0o700);
    expect(readdirSync(scratch)).toContain("evidence.sqlite");
    expect(readFileSync(join(scratch, "snapshot-owner"), "utf8")).toBe("amc-replay-source-v1\n");
    expect(statSync(join(scratch, "snapshot-owner")).mode & 0o777).toBe(0o600);
  });
  expect(readdirSync(amc).filter(name => name.startsWith("replay-source-")).sort()).toEqual([live, unrelated].sort());
  expect(readFileSync(join(amc, unrelated, "markerless-file"), "utf8")).toBe("another program's data");
  expect(notice.mock.calls.flat().join("")).toContain("Removed an abandoned replay snapshot.");
});

it("cleans the private copy when interrupted by a termination signal", async () => {
  const { input } = fixture();
  const amc = join(input.replayWorkspace, ".amc");
  const signal = "SIGTERM";
  const previous = process.listeners(signal);
  const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
  await withReplaySource(input, () => {
    const handler = process.listeners(signal).find(candidate => !previous.includes(candidate));
    expect(handler).toBeTypeOf("function");
    expect(readdirSync(amc).some(name => name.startsWith("replay-source-"))).toBe(true);
    handler!(signal);
    expect(readdirSync(amc).some(name => name.startsWith("replay-source-"))).toBe(false);
  });
  expect(process.listeners(signal)).toEqual(previous);
  if (previous.length === 0) expect(kill).toHaveBeenCalledWith(process.pid, signal);
});

it("keeps the bound on replay markers and preserves large markers for normal history readers", async () => {
  const { input } = fixture();
  const marker = join(input.workspace, ".amc", "session-store.json");
  writeFileSync(marker, JSON.stringify({ v: 1, backend: "sqlite" }) + " ".repeat(4096));
  expect(loadSessionEventHistory({ workspace: input.workspace, sessionId: input.sessionId }).sealed).toBe(true);
  await expect(withReplaySource(input, vi.fn())).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
});

it("refuses a hard-linked source marker before preparing recorded replay", async () => {
  const { input } = fixture();
  const marker = join(input.workspace, ".amc", "session-store.json");
  linkSync(marker, join(root(), "marker-copy.json"));

  expect(loadSessionEventHistory({ workspace: input.workspace, sessionId: input.sessionId }).sealed).toBe(true);
  const prepare = vi.fn();
  await expect(withReplaySource(input, prepare)).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
  expect(prepare).not.toHaveBeenCalled();
});

it("includes a sealed session still in committed WAL frames without touching either SQLite sidecar", async () => {
  const { input, db, ownerHome, amcHome } = fixture(true);
  // Force the live connection to retain committed frames instead of a final close checkpoint.
  vi.stubEnv("AMC_HOME", ownerHome);
  const ledger = openLedger(input.workspace);
  try {
    ledger.db.pragma("wal_checkpoint(TRUNCATE)");
    ledger.db.pragma("wal_autocheckpoint = 0");
    const checkpoint = sha256Hex(readFileSync(db));
    const sessionId = record(input.workspace);
    expect(sha256Hex(readFileSync(db))).toBe(checkpoint);
    expect(readFileSync(`${db}-wal`).byteLength > 32).toBe(true);
    const before = snapshot(input.workspace);
    vi.stubEnv("AMC_HOME", amcHome);
    await withReplaySource({ ...input, sessionId }, ({ history }) => {
      expect(history.sessionId).toBe(sessionId);
      expect(history.events.map(row => row.event_type)).toEqual(["session/open", "system/prompt", "session/close"]);
    });
    expect(snapshot(input.workspace)).toEqual(before);
  } finally { ledger.close(); }
});

it("distinguishes missing paths, other folders, overlap, and monitor pin mismatch", async () => {
  const { input, db } = fixture();
  const use = vi.fn();
  await expect(withReplaySource({ ...input, workspace: join(input.workspace, "absent") }, use)).rejects.toMatchObject({ code: "SOURCE_PATH_MISSING" });
  await expect(withReplaySource({ ...input, workspace: root() }, use)).rejects.toMatchObject({ code: "SOURCE_NOT_WORKSPACE" });
  await expect(withReplaySource({ ...input, workspace: db }, use)).rejects.toMatchObject({ code: "SOURCE_NOT_WORKSPACE" });
  await expect(withReplaySource({ ...input, replayWorkspace: join(input.replayWorkspace, "absent") }, use)).rejects.toMatchObject({ code: "REPLAY_PATH_MISSING" });
  await expect(withReplaySource({ ...input, replayWorkspace: root() }, use)).rejects.toMatchObject({ code: "REPLAY_NOT_WORKSPACE" });
  await expect(withReplaySource({ ...input, replayWorkspace: input.workspace }, use)).rejects.toMatchObject({ code: "WORKSPACES_OVERLAP" });
  const alias = join(root(), "source-alias");
  symlinkSync(input.workspace, alias);
  await expect(withReplaySource({ ...input, replayWorkspace: alias }, use)).rejects.toMatchObject({ code: "WORKSPACES_OVERLAP" });
  await expect(withReplaySource({ ...input, expectedMonitorFingerprint: "a".repeat(64) }, use)).rejects.toMatchObject({ code: "MONITOR_PIN_MISMATCH" });
  expect(use).not.toHaveBeenCalled();
});

it("preserves independent authority by default and labels an explicitly selected self-reported source", async () => {
  const { input: { expectedMonitorFingerprint, ...input } } = fixture();
  const use = vi.fn();
  await expect(withReplaySource(input, use)).rejects.toMatchObject({ code: "SOURCE_AUTHORITY_REQUIRED" });
  await withReplaySource({ ...input, allowSelfReported: true }, ({ authority, history }) => {
    expect(authority).toEqual({ fingerprint: expectedMonitorFingerprint, kind: "self-reported", trustListId: null });
    expect(history.verification.trustRoot.anchored).toBe(false);
  });
  expect(use).not.toHaveBeenCalled();
});

it("records the signed trust-list ID and preserves the operator's anti-rollback state", async () => {
  const { input: { expectedMonitorFingerprint, ...input }, amcHome, pem } = fixture();
  const signer = generateKeyPairSync("ed25519");
  const rootPem = signer.publicKey.export({ type: "spki", format: "pem" }).toString();
  const rootKey = signer.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const list = join(amcHome, "test-trust.json");
  const before = new Date(Date.now() - 60_000).toISOString();
  const after = new Date(Date.now() + 60_000).toISOString();
  const writeList = (sequence: number) => writeFileSync(list, JSON.stringify(signTrustList({
    type: "amc.trust-list", version: 1, listId: "replay-fixture", sequence, issuedAt: before, expiresAt: after, distrust: [],
    entries: [{ keyId: expectedMonitorFingerprint, algorithm: "ed25519", publicKeyPem: pem, purposes: ["ledger-row"],
      subject: "replay fixture", validFrom: before, validTo: null, source: "operator" }]
  }, rootKey)));
  const trust = { trustLists: [list], trustRoots: [sha256Hex(rootPem)] };
  writeList(1);
  const homeBefore = snapshot(amcHome);
  await withReplaySource({ ...input, ...trust }, ({ authority, history }) => {
    expect(authority).toEqual({ fingerprint: expectedMonitorFingerprint, kind: "trust-list", trustListId: "replay-fixture" });
    expect(history.verification.trustRoot.anchored).toBe(true);
  });
  expect(snapshot(amcHome)).toEqual(homeBefore);

  writeList(2);
  loadTrustContext(trust); // An independent operator accepted a newer list before the next replay.
  writeList(1);
  const rollbackBefore = snapshot(amcHome);
  const use = vi.fn();
  await expect(withReplaySource({ ...input, ...trust }, use)).rejects.toMatchObject({ code: "SOURCE_TRUST_LIST_INVALID" });
  expect(use).not.toHaveBeenCalled();
  expect(snapshot(amcHome)).toEqual(rollbackBefore);
});
