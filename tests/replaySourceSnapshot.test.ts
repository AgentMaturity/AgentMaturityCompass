import { generateKeyPairSync } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { withReplaySource } from "../src/agent/replaySourceSnapshot.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { openLedger } from "../src/ledger/ledger.js";
import { SessionService } from "../src/session/sessionService.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import { loadTrustContext } from "../src/trust/trustContext.js";
import { signTrustList } from "../src/trust/trustList.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";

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
  vi.unstubAllEnvs();
  for (const path of workspaces.splice(0)) closePool(path);
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

function record(path: string): string {
  const service = new SessionService(path);
  const identity = sha256Hex("snapshot-fixture");
  service.open({ agentId: "default", harnessVersion: "test", compositionDigest: identity, policyDigest: identity });
  service.recordSystemPrompt("recorded");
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
  return { input: { workspace: workspacePath, replayWorkspace, sessionId, expectedMonitorFingerprint }, amcHome, db, pem };
}

function snapshot(path: string): string[] {
  return readdirSync(path, { withFileTypes: true, recursive: true }).map(item => {
    const file = join(item.parentPath, item.name);
    const state = item.isFile() ? sha256Hex(readFileSync(file)) : "directory";
    const stat = statSync(file);
    return `${relative(path, file)}:${stat.mode}:${stat.mtimeMs}:${stat.ctimeMs}:${state}`;
  }).sort();
}

it("keeps a cold source tree and AMC home byte-identical while reading and signing a child", async () => {
  const { input, amcHome } = fixture();
  const amc = join(input.workspace, ".amc");
  const mode = statSync(amc).mode & 0o777;
  chmodSync(amc, 0o555);
  try {
    const sourceBefore = snapshot(input.workspace);
    expect(sourceBefore.some(entry => entry.includes("evidence.sqlite-wal") || entry.includes("evidence.sqlite-shm"))).toBe(false);
    const homeBefore = snapshot(amcHome);
    await withReplaySource(input, async ({ history, replayWorkspace, authority }) => {
      expect(history.workspace).toBe(input.workspace);
      expect(history.sessionId).toBe(input.sessionId);
      expect(authority).toEqual({ fingerprint: input.expectedMonitorFingerprint, kind: "explicit-pin", trustListId: null });
      await Promise.resolve();
      expect(record(replayWorkspace)).toMatch(/^[0-9a-f-]+$/);
    });
    expect(snapshot(input.workspace)).toEqual(sourceBefore);
    expect(snapshot(amcHome)).toEqual(homeBefore);
  } finally { chmodSync(amc, mode); }
});

it("includes a sealed session still in committed WAL frames without touching either SQLite sidecar", async () => {
  const { input, db } = fixture(true);
  // Force the live connection to retain committed frames instead of a final close checkpoint.
  const ledger = openLedger(input.workspace);
  try {
    ledger.db.pragma("wal_checkpoint(TRUNCATE)");
    ledger.db.pragma("wal_autocheckpoint = 0");
    const checkpoint = sha256Hex(readFileSync(db));
    const sessionId = record(input.workspace);
    expect(sha256Hex(readFileSync(db))).toBe(checkpoint);
    expect(readFileSync(`${db}-wal`).byteLength > 32).toBe(true);
    const before = snapshot(input.workspace);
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
