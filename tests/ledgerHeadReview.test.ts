import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ledgerExitCode, sealCheckVerdict, trustFromFlags } from "../src/cli-trust-flags.js";
import { getPublicKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { highWaterPath, readHighWater, workspaceScope } from "../src/keys/highWater.js";
import { rotateMonitorKeyInVault } from "../src/keys/purposeKeys.js";
import { getSigningKey } from "../src/keys/signingKeys.js";
import { verifyLedgerIntegrity, verifyNativeSessionStart } from "../src/ledger/ledgerVerification.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { acceptOlderLedgerHead } from "../src/session/ledgerHeadAcceptance.js";
import { acceptanceSessionId, readPathIdentity, workspaceIdentity } from "../src/session/ledgerHeadAnchor.js";
import { SessionService } from "../src/session/sessionService.js";
import { sealVerificationNotes } from "../src/cli-trust-flags.js";
import { indexAnchoredPath, MAX_ANCHORED_PATHS } from "../src/session/ledgerHeadPaths.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { lockVault } from "../src/vault/vault.js";
import { confirmOperatorFactor } from "../src/vault/operatorContext.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

/**
 * Regressions from the independent review of the head anchor (lanes-1118/review-ledger, R1 to R4): a cut made before a
 * carried rotation stays visible after a later uncarried change and is shown and signed by accept-head; a cut followed
 * by a carried rotation can be accepted; a rotation refuses over a failing record; accept-head takes the vault
 * passphrase typed at its own prompt and records how; accepting restarts the seal cutover at the accepted end only.
 */
const PASS = "review ledger fixture";
let root: string;
let workspace: string;
const isTty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-head-review-"));
  workspace = join(root, "workspace");
  mkdirSync(workspace);
  vi.stubEnv("AMC_HOME", join(root, "owner"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS);
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", witnessing: false });
}, 60_000);

afterEach(() => {
  if (isTty) Object.defineProperty(process.stdin, "isTTY", isTty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
  try { lockVault(workspace); } catch { /* removed */ }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

function session(sessionId: string): void {
  const writer = openSessionEventStore(workspace, "sqlite");
  try {
    writer.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
    writer.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", meta: { sessionId } });
    writer.sealSession(sessionId);
  } finally { writer.close(); }
}

function deleteSession(sessionId: string): void {
  const db = new Database(join(workspace, ".amc/evidence.sqlite"));
  try {
    for (const trigger of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").pluck().all() as string[]) db.exec(`DROP TRIGGER "${trigger}"`);
    db.prepare("DELETE FROM evidence_events WHERE session_id = ?").run(sessionId);
    db.prepare("DELETE FROM sessions WHERE session_id = ?").run(sessionId);
  } finally { db.close(); }
}

function verify(flags: { requireHeadAnchor?: boolean } = {}) {
  const expectMonitor = sha256Hex(getPublicKeyPem(workspace, "monitor"));
  const trust = trustFromFlags({ expectMonitor }, ["ledger-row"]);
  const report = verifyLedgerIntegrity(workspace, { sessionQuarantine: true, headAnchor: true, trust, expectedMonitorFingerprint: expectMonitor, blobKeyOptional: true });
  return { report, code: ledgerExitCode({ ...report, ...sealCheckVerdict(report, flags) }, trust, flags) };
}

/** The machine state an uncarried ledger-row change leaves after the rotation committed (review R1, "State simulated"). */
function simulateUncarriedRotation(): void {
  const pathBefore = readPathIdentity(workspace)!;
  rotateMonitorKeyInVault(workspace, PASS);
  const to = workspaceIdentity(workspace);
  const state = JSON.parse(readFileSync(highWaterPath(), "utf8")) as { entries: Record<string, unknown> };
  const scope = workspaceScope(workspace);
  for (const key of Object.keys(state.entries)) {
    if (key === `ledger-head-from:${scope}:${to.slice(0, 32)}` || key === `ledger-head-transition:${scope}:${to.slice(0, 32)}`
      || key.startsWith(`ledger-head:sqlite:${scope}:${to.slice(0, 32)}`) || key.startsWith(`ledger-head-epoch:sqlite:${scope}:${to.slice(0, 32)}`)) delete state.entries[key];
  }
  state.entries[`ledger-head-path:${scope}`] = pathBefore;
  writeFileSync(highWaterPath(), canonicalize(state));
}

/** accept-head at a terminal with no agent marker and the passphrase typed at its prompt (never from the environment). */
async function accept(reason: string) {
  clearAgentMarkersForTest();
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  const shown: string[] = [];
  try {
    const result = await acceptOlderLedgerHead(workspace, reason, async lines => { shown.push(...lines); return true; }, { ask: async () => PASS });
    return { shown, result, error: undefined as string | undefined };
  } catch (error) { return { shown, result: null, error: (error as Error).message }; }
  finally { vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS); }
}

/** The audit session of the n-th acceptance row (its digest names the session). */
const acceptanceSessionIdOf = (n: number) => acceptanceSessionId(sha256Hex(canonicalize(acceptanceRows()[n]!)));
const acceptanceRows = () => {
  const db = new Database(join(workspace, ".amc/evidence.sqlite"), { readonly: true });
  try {
    return (db.prepare("SELECT meta_json FROM evidence_events WHERE session_id LIKE 'ledger-head-acceptance-%' ORDER BY rowid").pluck().all() as string[])
      .map(raw => (JSON.parse(raw) as { acceptance: Record<string, unknown> }).acceptance);
  } finally { db.close(); }
};

/** The state a cut made before a carried rotation leaves (reachable before rotations refused over a failing record):
 * the earlier identity's mark says the store once ran further than it does; the new identity's mark holds. */
function earlierMarkPastTheEnd(identity: string): void {
  const state = JSON.parse(readFileSync(highWaterPath(), "utf8")) as { entries: Record<string, { sequence: number; sha256: string; seenAt: string }> };
  const key = `ledger-head:sqlite:${workspaceScope(workspace)}:${identity.slice(0, 32)}#0`;
  state.entries[key] = { ...state.entries[key]!, sequence: state.entries[key]!.sequence + 1_000, sha256: sha256Hex("cut") };
  writeFileSync(highWaterPath(), canonicalize(state));
}

describe("F1: a cut made before a carried rotation survives a later uncarried change", () => {
  it("a rotation refuses over a failing record and never says carried", () => {
    session("kept");
    session("newest");
    deleteSession("newest");
    expect(verify()).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter" } } });
    const before = readPathIdentity(workspace);
    expect(() => rotateMonitorKeyInVault(workspace, PASS)).toThrow(
      /^The evidence no longer holds what this machine recorded \(evidence ledger recorded up to \d+, now \d+ \(identity [0-9a-f]{16}…\)\)\. The key was not rotated\./);
    expect(readPathIdentity(workspace)).toEqual(before);
  });

  it("R1: after a carried rotation and a later uncarried change, the first identity's cut is reported, shown and signed", async () => {
    session("kept");
    const first = workspaceIdentity(workspace);
    rotateMonitorKeyInVault(workspace, PASS);           // carried: first -> second
    simulateUncarriedRotation();                         // second -> third, path record left at second
    earlierMarkPastTheEnd(first);                        // the first identity's record no longer holds (a cut)
    const changed = verify();
    expect(changed.code).toBe(1);
    expect(changed.report.headAnchor).toMatchObject({ checked: true, status: "store-shorter" });
    const accepted = await accept("rotated after the old key was lost; the older copy was restored on purpose");
    expect(accepted.error).toBeUndefined();
    expect(accepted.shown[0]).toContain("Workspace identity: this machine anchored");
    expect(accepted.shown.filter(line => line.startsWith(`Under the earlier identity ${first.slice(0, 16)}…: Evidence ledger: this machine recorded evidence up to position`)))
      .toHaveLength(1);
    expect(acceptanceRows()[0]).toMatchObject({ identityChange: {}, earlier: [{ identity: first }], actor: { how: "typed-passphrase" } });
    expect(verify({ requireHeadAnchor: true }).code).toBe(0);
  });
});

describe("F4: a cut followed by a carried rotation can be accepted", () => {
  it("accept-head shows the cut under the earlier identity, signs it, and verification is clean afterwards", async () => {
    session("kept");
    const first = workspaceIdentity(workspace);
    rotateMonitorKeyInVault(workspace, PASS);
    earlierMarkPastTheEnd(first);
    expect(verify()).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter" } } });
    const accepted = await accept("restored an older copy on purpose, then rotated");
    expect(accepted.error).toBeUndefined();
    expect(accepted.shown.filter(line => line.startsWith(`Under the earlier identity ${first.slice(0, 16)}…: Evidence ledger: this machine recorded evidence up to position`)
      && line.includes("event(s) fewer"))).toHaveLength(1);
    expect(acceptanceRows()[0]).toMatchObject({ earlier: [{ identity: first }] });
    expect(acceptanceRows()[0]).not.toHaveProperty("identityChange");
    expect(verify({ requireHeadAnchor: true }).code).toBe(0);
  });
});

/** A previous-format seal on an open session: byte-identical to the writer's signature over its tail, so the ledger key makes it. */
function legacySealedSession(sessionId: string): void {
  const writer = openSessionEventStore(workspace, "sqlite");
  let tail: string;
  try {
    writer.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
    tail = writer.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", meta: { sessionId } }).eventHash;
  } finally { writer.close(); }
  const db = new Database(join(workspace, ".amc/evidence.sqlite"));
  try {
    expect(db.prepare("UPDATE sessions SET ended_ts = ?, session_final_event_hash = ?, session_seal_sig = ? WHERE session_id = ?")
      .run(Date.now(), tail, signHexDigest(tail, getSigningKey(workspace, "ledger-row")), sessionId).changes).toBe(1);
  } finally { db.close(); }
}

const cutoverEntries = () => Object.keys((JSON.parse(readFileSync(highWaterPath(), "utf8")) as { entries: Record<string, unknown> }).entries)
  .filter(key => key.startsWith("session-seal-boundary"));

describe("the seal cutover restart that accept-head makes", () => {
  it("is shown and signed, restarts at the accepted end, and refuses a legacy seal minted afterwards", async () => {
    legacySealedSession("old-1");                        // history from before the upgrade
    legacySealedSession("old-2");
    session("first");                                    // the first session-bound seal records the cutover after old-2
    expect(cutoverEntries()).toHaveLength(1);
    deleteSession("first");                              // a copy from before the cutover put back: it ends at old-1
    deleteSession("old-2");
    const accepted = await accept("restored the pre-upgrade copy on purpose");
    expect(accepted.error).toBeUndefined();
    expect(accepted.shown.filter(line => line.startsWith("Accepting lowers seal protection for the evidence you accept"))).toHaveLength(1);
    const [row] = acceptanceRows();
    expect(row).toMatchObject({ sealCutoverRestart: [{ backend: "sqlite", at: row!.acceptanceRowPosition }] });
    // The new cutover is recorded at the accepted end now, not at the next session-bound seal.
    expect(readHighWater(cutoverEntries().find(key => key.endsWith("#1"))!)?.sequence).toBe(row!.acceptanceRowPosition);
    legacySealedSession("minted");                       // a holder of the ledger key mints a legacy seal afterwards
    session("later");
    const { report, code } = verify();
    expect(report.errors).toContain("Session minted has a legacy seal after the session seal format cutover.");
    expect(code).toBe(1);
  });

  it("never applies when the accepted store still holds the cutover", async () => {
    session("first");
    session("second");
    session("newest");
    deleteSession("newest");
    const accepted = await accept("removed the newest session on purpose");
    expect(accepted.error).toBeUndefined();
    expect(accepted.shown.filter(line => line.startsWith("Accepting lowers seal protection"))).toEqual([]);
    expect(acceptanceRows()[0]).not.toHaveProperty("sealCutoverRestart");
    expect(cutoverEntries()).toHaveLength(1);
  });
});

describe("F2: accept-head takes its factor at its own prompt and records what it checked", () => {
  async function attempt(io: { ask?: () => Promise<string> }, env: Record<string, string | undefined> = {}) {
    clearAgentMarkersForTest();
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    try { await acceptOlderLedgerHead(workspace, "restored on purpose", async () => true, io); return null; }
    catch (error) { return (error as Error).message; }
    finally { vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS); vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined); }
  }

  it("refuses a passphrase from the environment or a file, and a wrong typed one, writing nothing", async () => {
    session("kept");
    session("newest");
    deleteSession("newest");
    expect(await attempt({ ask: async () => PASS }, { AMC_VAULT_PASSPHRASE: PASS })).toBe("amc session accept-head takes the vault passphrase typed at its own "
      + "prompt, never from AMC_VAULT_PASSPHRASE or AMC_VAULT_PASSPHRASE_FILE. Unset them and run the command again, or pass an owner sign-in with --session-token-file.");
    expect(await attempt({ ask: async () => PASS }, { AMC_VAULT_PASSPHRASE_FILE: join(root, "passphrase") })).toMatch(/^amc session accept-head takes the vault passphrase typed/);
    expect(await attempt({ ask: async () => "wrong" })).toBe("The passphrase does not open this workspace's vault. amc session accept-head changed nothing.");
    expect(acceptanceRows()).toEqual([]);
  });

  it("records how the vault was unlocked and what was checked, never that a person did it", async () => {
    session("kept");
    session("newest");
    deleteSession("newest");
    expect(await attempt({ ask: async () => PASS })).toBeNull();
    expect(acceptanceRows()[0]).toMatchObject({ actor: { how: "typed-passphrase",
      checked: "interactive terminal, no agent marker, workspace not in agent mode, vault passphrase typed at this command's prompt" } });
    expect(JSON.stringify(acceptanceRows()[0])).not.toContain("terminal-no-sign-in");
  });
});

describe("F3: the anchor follows the store, not the path spelling", () => {
  /** A copy of the workspace folder at another path, the vault locked first so the copy carries no open state. */
  function copyTo(name: string): string {
    lockVault(workspace);
    const copy = join(root, name);
    cpSync(workspace, copy, { recursive: true });
    return copy;
  }
  /** A session written through the low-level store (not SessionService), as a backup restore or an editor might. */
  function writeAt(at: string, sessionId: string): void {
    const previous = workspace;
    workspace = at;
    try { session(sessionId); } finally { workspace = previous; }
  }
  const verifyAt = (at: string, flags: { requireHeadAnchor?: boolean } = {}) => { const previous = workspace; workspace = at; try { return verify(flags); } finally { workspace = previous; } };

  it("a different-case spelling of the path reads the same record", () => {
    session("kept");
    const upper = join(root, "WORKSPACE");
    if (!existsSync(upper)) return; // a case-sensitive volume has no second spelling to test
    const expectMonitor = sha256Hex(getPublicKeyPem(workspace, "monitor"));
    const report = verifyLedgerIntegrity(upper, { headAnchor: true, expectedMonitorFingerprint: expectMonitor, blobKeyOptional: true });
    expect(report.headAnchor).toMatchObject({ checked: true, status: "matched" });
    expect(report.headAnchor).not.toHaveProperty("otherPaths");
  });

  it("a snapshot copy older than the live original is informational: not a cut, exit 0 (3 only when an anchor is required)", () => {
    session("kept");
    const snapshot = copyTo("snapshot");
    session("after-the-snapshot");                       // the original goes on
    const read = verifyAt(snapshot);
    expect(read).toMatchObject({ code: 0, report: { ok: true, headAnchor: { checked: false, status: "copy", copyOf: realpathSync.native(workspace) } } });
    expect(read.report.headAnchor!.copyEndsAt! - read.report.headAnchor!.recordedAt!).toBe(-1);
    expect(sealVerificationNotes(read.report)).toContain(`This evidence is a copy of the store anchored at ${realpathSync.native(workspace)} on this machine; `
      + "this copy ends 1 event(s) before that store's record (an older snapshot, not a cut). Removal of its newest evidence is not checked here.");
    expect(verifyAt(snapshot, { requireHeadAnchor: true }).code).toBe(3);
  });

  it("a copy equal to the original reads as a copy that ends at its record", () => {
    session("kept");
    const copy = copyTo("copy");
    expect(verifyAt(copy).report.headAnchor).toMatchObject({ status: "copy", copyEndsAt: verify().report.headAnchor!.position, recordedAt: verify().report.headAnchor!.position });
    expect(verifyAt(copy).code).toBe(0);
  });

  it("a copy whose evidence differs from the original at or before its record is a fork: a finding at the copy", () => {
    session("kept");
    const copy = copyTo("copy");
    writeAt(copy, "only-in-the-copy-1");
    writeAt(copy, "only-in-the-copy-2");
    session("only-in-the-original");                     // the original's record moves to a position the copy filled differently
    const read = verifyAt(copy);
    expect(read.code).toBe(1);
    expect(read.report.errors.filter(error => error.startsWith(`This copy holds different evidence than the store anchored at ${realpathSync.native(workspace)}`)
      && error.endsWith("it has forked from it."))).toHaveLength(1);
  });

  it("a copy with more evidence after the original's record is informational on read, and a session start there asks for the person step", async () => {
    session("kept");
    const copy = copyTo("copy");
    writeAt(copy, "after-the-record");
    expect(verifyAt(copy)).toMatchObject({ code: 0, report: { headAnchor: { status: "copy" } } });
    expect(verifyAt(copy).report.headAnchor!.copyEndsAt! - verifyAt(copy).report.headAnchor!.recordedAt!).toBe(1);
    const service = new SessionService(copy);
    expect(() => service.open({ agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") }))
      .toThrow(`This workspace is a copy of the evidence anchored at ${realpathSync.native(workspace)} on this machine. To start sessions here, make it its own store first: `
        + "run amc session accept-head --reason \"<why>\" yourself in a terminal in this folder.");
    // The person step splits the copy off: from then on the two are separate stores, and divergence is no finding at either.
    const original = workspace;
    workspace = copy;
    const accepted = await accept("this copy becomes the staging workspace");
    expect(accepted.error).toBeUndefined();
    expect(accepted.shown[0]).toBe(`This evidence is a copy of the store anchored on this machine at ${realpathSync.native(original)}. `
      + "Accepting makes this path its own store: from here the two are separate, and neither checks the other's record.");
    expect(acceptanceRows().at(-1)).toMatchObject({ split: { path: realpathSync.native(copy), copyOf: [realpathSync.native(original)] } });
    session("in-the-split-copy");
    workspace = original;
    session("in-the-original");
    expect(verifyAt(copy, { requireHeadAnchor: true })).toMatchObject({ code: 0, report: { headAnchor: { status: "matched" } } });
    expect(verify({ requireHeadAnchor: true })).toMatchObject({ code: 0, report: { headAnchor: { status: "matched" } } });
    expect(verify().report.headAnchor).not.toHaveProperty("otherPaths");
  });

  it("a moved folder (the original path gone): a cut is caught, and clean it reads reanchor-needed until a person anchors it", async () => {
    session("kept");
    session("newest");
    lockVault(workspace);
    const old = join(realpathSync.native(root), "workspace"), moved = join(root, "moved");
    renameSync(workspace, moved);
    workspace = moved;
    expect(verify()).toMatchObject({ code: 3, report: { headAnchor: { checked: false, status: "reanchor-needed", otherPaths: [old] } } });
    session("written-before-anchoring");                 // raises nothing and indexes nothing
    expect(verify()).toMatchObject({ code: 3, report: { headAnchor: { status: "reanchor-needed" } } });
    const accepted = await accept("moved the workspace folder");
    expect(accepted.error).toBeUndefined();
    expect(accepted.shown[0]).toBe(`This evidence is anchored on this machine at ${old}; this path, ${realpathSync.native(moved)}, is not. `
      + "Accepting anchors this path at the current end of the evidence; those paths stay checked.");
    expect(acceptanceRows()[0]).toMatchObject({ reanchor: { path: realpathSync.native(moved), anchoredAt: [old] } });
    session("after-anchoring-1");
    session("after-anchoring-2");
    expect(verify({ requireHeadAnchor: true })).toMatchObject({ code: 0, report: { headAnchor: { checked: true, status: "matched", otherPaths: [old] } } });
    deleteSession("after-anchoring-2");                  // the newest rows, written at the new path, cut
    expect(verify()).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter" } } });
  });

  it("a moved folder with evidence cut before the move is caught against the old path's record", () => {
    session("kept");
    session("newest");
    lockVault(workspace);
    const moved = join(root, "moved");
    renameSync(workspace, moved);
    workspace = moved;
    deleteSession("newest");
    const read = verify();
    expect(read).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter" } } });
    expect(read.report.errors.filter(error => error.startsWith(`Recorded at another path on this machine (${join(realpathSync.native(root), "workspace")})`))).toHaveLength(1);
  });

  it("accept-head at a re-anchored folder shows the old path's failing record, signs it, and stops checking that path", async () => {
    session("kept");
    session("newest");
    lockVault(workspace);
    const old = join(realpathSync.native(root), "workspace"), moved = join(root, "moved");
    renameSync(workspace, moved);
    workspace = moved;
    expect((await accept("moved the workspace folder")).error).toBeUndefined();
    deleteSession(acceptanceSessionIdOf(0));             // remove the tail: the acceptance and the newest session (an older copy put back)
    deleteSession("newest");
    expect(verify().code).toBe(1);
    const accepted = await accept("restored the copy from before the move on purpose");
    expect(accepted.error).toBeUndefined();
    expect(accepted.shown.filter(line => line.startsWith(`Recorded at another path, ${old}: Evidence ledger:`))).toHaveLength(1);
    expect(acceptanceRows().at(-1)).toMatchObject({ otherPaths: [{ path: old }] });
    expect(verify({ requireHeadAnchor: true })).toMatchObject({ code: 0, report: { headAnchor: { status: "matched" } } });
    expect(verify().report.headAnchor).not.toHaveProperty("otherPaths");
  });

  it("copies written to without a person anchoring them are never indexed, so the original stays checked", () => {
    session("kept");
    session("newest");
    const original = workspace;
    for (let index = 0; index < MAX_ANCHORED_PATHS + 2; index++) {
      const copy = copyTo(`copy-${index}`);
      writeAt(copy, `in-copy-${index}`);
      expect(verifyAt(copy).report.headAnchor).toMatchObject({ status: "copy" });
      lockVault(copy);
      workspace = original;
    }
    expect(verify().report.headAnchor).not.toHaveProperty("otherPaths");
    deleteSession("newest");
    expect(verify()).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter" } } });
  });

  it("at the limit of anchored paths a new one is refused, never an old one dropped, and the old record stays checked", async () => {
    session("kept");
    session("newest");
    lockVault(workspace);
    const old = realpathSync.native(workspace), moved = join(root, "moved");
    // Fill this store's paths to the limit (as a person re-anchoring that many moves would), the original first.
    const indexFile = join(root, "owner", "state", "ledger-head-index.json");
    const index = JSON.parse(readFileSync(indexFile, "utf8")) as Record<string, string[]>;
    const [key] = Object.keys(index);
    index[key!] = [...index[key!]!, ...Array.from({ length: MAX_ANCHORED_PATHS - 1 }, (_, i) => join(root, `gone-${i}`))];
    writeFileSync(indexFile, canonicalize(index));
    renameSync(workspace, moved);
    workspace = moved;
    // The index itself refuses too (defence in depth): nothing is pushed out to make room.
    expect(indexAnchoredPath(moved)).toBe(false);
    expect((JSON.parse(readFileSync(indexFile, "utf8")) as Record<string, string[]>)[key!]![0]).toBe(old);
    const refused = await accept("moved the folder");
    expect(refused.error).toBe(`Too many copies of this evidence are recorded on this machine (${MAX_ANCHORED_PATHS} paths). Nothing was written. `
      + "Accept or remove the copies you no longer use with amc session accept-head at the copy that stays, then run this again.");
    expect(verify().code).toBe(3);
    deleteSession("newest");
    expect(verify()).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter" } } });
  });

  it("a workspace used through a symlinked path behaves as the folder itself: its marks advance", () => {
    lockVault(workspace);
    const linked = join(root, "linked");
    symlinkSync(workspace, linked);
    workspace = linked;
    session("one");
    const first = verify({ requireHeadAnchor: true });
    session("two");
    const second = verify({ requireHeadAnchor: true });
    expect(first).toMatchObject({ code: 0, report: { headAnchor: { checked: true, status: "matched" } } });
    expect(second).toMatchObject({ code: 0, report: { headAnchor: { checked: true, status: "matched" } } });
    expect(second.report.headAnchor!.position).toBe(first.report.headAnchor!.position! + 1);
    expect(second.report.headAnchor).not.toHaveProperty("otherPaths");
  });

  it("a cut store moved into the anchored path's place behind a symlink is checked against the old record", () => {
    session("kept");
    session("newest");
    lockVault(workspace);
    const forged = join(root, "elsewhere");
    cpSync(workspace, forged, { recursive: true });
    rmSync(workspace, { recursive: true, force: true });   // the original is gone; a cut copy takes its place behind a link
    symlinkSync(forged, workspace);
    const linked = workspace;
    workspace = forged;
    deleteSession("newest");
    workspace = linked;
    expect(verify()).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter", otherPaths: [join(realpathSync.native(root), "workspace")] } } });
  });
});

describe("F3 follow-up: an original counts as live only when it verifies and holds its record", () => {
  function copyTo(name: string): string {
    lockVault(workspace);
    const copy = join(root, name);
    cpSync(workspace, copy, { recursive: true });
    return copy;
  }
  function at<T>(path: string, run: () => T): T {
    const previous = workspace;
    workspace = path;
    try { return run(); } finally { workspace = previous; }
  }
  /** Edits the store at `path` with its append-only triggers dropped, as anyone with the file can. */
  function editStore(path: string, sql: string): void {
    const db = new Database(join(path, ".amc/evidence.sqlite"));
    try {
      for (const trigger of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").pluck().all() as string[]) db.exec(`DROP TRIGGER "${trigger}"`);
      db.exec(sql);
    } finally { db.close(); }
  }
  const lostNote = (path: string) => `The store at ${path} no longer holds the evidence this machine recorded there (it does not verify, or is shorter `
    + "than its record), so this store is not read as a copy of it.";
  const indexFile = () => JSON.parse(readFileSync(join(root, "owner", "state", "ledger-head-index.json"), "utf8")) as Record<string, string[]>;

  it("a stub with the same first row at the anchored path does not make a cut copy benign", () => {
    session("kept");
    session("newest");
    const cut = copyTo("cut-copy");
    at(cut, () => deleteSession("newest"));
    editStore(workspace, "DELETE FROM evidence_events WHERE rowid > (SELECT MIN(rowid) FROM evidence_events)");
    const read = at(cut, () => verify());
    expect(read).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter", anchorLost: [realpathSync.native(workspace)] } } });
    expect(sealVerificationNotes(read.report)).toContain(lostNote(realpathSync.native(workspace)));
  });

  it("an original cut below its mark, or one whose rows no longer verify, does not make a full copy read as a copy", () => {
    session("kept");
    session("newest");
    const copy = copyTo("copy");
    editStore(workspace, "UPDATE evidence_events SET writer_sig = 'forged' WHERE rowid = (SELECT MIN(rowid) + 1 FROM evidence_events)");
    expect(at(copy, () => verify())).toMatchObject({ code: 3, report: { headAnchor: { status: "reanchor-needed", anchorLost: [realpathSync.native(workspace)] } } });
    deleteSession("newest");
    const read = at(copy, () => verify());
    expect(read).toMatchObject({ code: 3, report: { ok: true, headAnchor: { status: "reanchor-needed", anchorLost: [realpathSync.native(workspace)] } } });
    expect(read.report.headAnchor).not.toHaveProperty("copyOf");
  });

  it("a split copy whose own record later fails is compared with the original again", async () => {
    session("kept");
    const original = workspace;
    const copy = copyTo("copy");
    expect((await at(copy, () => accept("this copy becomes the staging workspace"))).error).toBeUndefined();
    at(copy, () => session("in-the-split-copy"));
    session("in-the-original");
    expect(at(copy, () => verify())).toMatchObject({ code: 0, report: { headAnchor: { status: "matched" } } });
    at(copy, () => deleteSession("in-the-split-copy"));   // the split copy's own newest evidence, cut
    const read = at(copy, () => verify());
    expect(read.code).toBe(1);
    expect(read.report.errors.filter(error => error.startsWith(`Recorded at another path on this machine (${realpathSync.native(original)})`))).toHaveLength(1);
  });

  it("re-anchoring a split copy under a new identity clears its split, so the original's record is checked there again", async () => {
    session("kept");
    const original = workspace;
    const copy = copyTo("copy");
    expect((await at(copy, () => accept("this copy becomes the staging workspace"))).error).toBeUndefined();
    const splitName = (index: Record<string, string[]>) => Object.keys(index).find(name => name.startsWith("split:") && name.endsWith(`:${realpathSync.native(copy)}`));
    expect(indexFile()[splitName(indexFile())!]).toEqual([realpathSync.native(original)]);
    expect(at(copy, () => verify()).report.headAnchor).not.toHaveProperty("otherPaths");
    await at(copy, async () => {
      simulateUncarriedRotation();
      expect((await accept("rotated the staging key")).error).toBeUndefined();
    });
    expect(splitName(indexFile())).toBeUndefined();
    expect(at(copy, () => verify()).report.headAnchor).toMatchObject({ otherPaths: [realpathSync.native(original)] });
  });
});

describe("F6 (verify side) and F7", () => {
  function editSession(sql: string, ...args: unknown[]): void {
    const db = new Database(join(workspace, ".amc/evidence.sqlite"));
    try {
      for (const trigger of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").pluck().all() as string[]) db.exec(`DROP TRIGGER "${trigger}"`);
      db.prepare(sql).run(...args);
    } finally { db.close(); }
  }

  it("amc verify refuses a stripped seal and a deleted session record whose rows remain", () => {
    session("stripped");
    session("unrecorded");
    session("last");
    editSession("UPDATE sessions SET ended_ts = NULL, session_final_event_hash = NULL, session_seal_sig = NULL WHERE session_id = 'stripped'");
    editSession("DELETE FROM sessions WHERE session_id = 'unrecorded'");
    const { report } = verify();
    expect(report.ok).toBe(false);
    expect(report.errors.filter(error => error.includes("unrecorded") && error.includes("references missing session"))).toHaveLength(1);
    expect(report.errors).toContain("Session stripped missing seal");
    // The session start isolates both instead (verifyNativeSessionStart: isolateSessionOrphans, scope "continuation").
    expect(verifyNativeSessionStart(workspace).chain).toMatchObject({ ok: true });
  });

  it("a sealed session's end time cannot be removed, moved before its last event or into the future", () => {
    session("timed");
    session("other");
    editSession("UPDATE sessions SET ended_ts = NULL WHERE session_id = 'timed'");
    expect(verify().report.errors).toContain("Session timed is sealed but has no end time");
    editSession("UPDATE sessions SET ended_ts = 1 WHERE session_id = 'timed'");
    expect(verify().report.errors).toContain("Session timed end time is earlier than its last event");
    editSession("UPDATE sessions SET ended_ts = ? WHERE session_id = 'timed'", Date.now() + 86_400_000);
    expect(verify().report.errors).toContain("Session timed end time is in the future");
  });
});

describe("F2: the shared gate for trust-state-changing commands", () => {
  const gate = async (io: { ask?: () => Promise<string>; sessionTokenFile?: string }, env: Record<string, string | undefined> = {}, at = workspace) => {
    clearAgentMarkersForTest();
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    try { return await confirmOperatorFactor(at, "amc memory show --accept|--reject", io); }
    catch (error) { return (error as Error).message; }
    finally { vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS); vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined); }
  };

  it("refuses the environment and a bad sign-in, takes a typed passphrase, and says what it checked", async () => {
    expect(await gate({ ask: async () => PASS }, { AMC_VAULT_PASSPHRASE: PASS })).toMatch(/^amc memory show --accept\|--reject takes the vault passphrase typed at its own prompt/);
    expect(await gate({ sessionTokenFile: join(root, "no-such-token") })).toMatch(/token/i);
    expect(await gate({ ask: async () => PASS })).toMatchObject({ how: "typed-passphrase", checked: expect.stringContaining("vault passphrase typed at this command's prompt") });
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    await expect(confirmOperatorFactor(workspace, "amc skills accept")).rejects.toThrow("amc skills accept must be run at an interactive terminal. Refused because stdin is not a terminal.");
  });

  it("a workspace without a vault records that no vault was opened", async () => {
    const bare = join(root, "bare");
    mkdirSync(bare);
    expect(await gate({}, {}, bare)).toMatchObject({ how: "no-vault", checked: "interactive terminal, no agent marker, workspace not in agent mode" });
  });
});
