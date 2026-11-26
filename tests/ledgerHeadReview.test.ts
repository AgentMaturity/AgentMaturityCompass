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
import { readPathIdentity, workspaceIdentity } from "../src/session/ledgerHeadAnchor.js";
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
  it("a different-case spelling of the path reads the same record", () => {
    session("kept");
    const upper = join(root, "WORKSPACE");
    if (!existsSync(upper)) return; // a case-sensitive volume has no second spelling to test
    const expectMonitor = sha256Hex(getPublicKeyPem(workspace, "monitor"));
    const report = verifyLedgerIntegrity(upper, { headAnchor: true, expectedMonitorFingerprint: expectMonitor, blobKeyOptional: true });
    expect(report.headAnchor).toMatchObject({ checked: true, status: "matched" });
    expect(report.headAnchor).not.toHaveProperty("anchoredAt");
  });

  it("a moved folder reads reanchor-needed until a person anchors it; then its own record rises and a cut of new rows is caught", async () => {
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

  it("copies written to without a person anchoring them are never indexed, so the original stays checked", () => {
    session("kept");
    session("newest");
    lockVault(workspace);
    const original = workspace;
    for (let index = 0; index < MAX_ANCHORED_PATHS + 2; index++) {
      const copy = join(root, `copy-${index}`);
      cpSync(original, copy, { recursive: true });
      workspace = copy;
      session(`in-copy-${index}`);
      expect(verify().code).toBe(3);
      lockVault(copy);
    }
    workspace = original;
    expect(verify().report.headAnchor).not.toHaveProperty("otherPaths");
    deleteSession("newest");
    expect(verify()).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter" } } });
  });

  it("at the limit of anchored paths a new one is refused, never an old one dropped, and the original stays checked", async () => {
    session("kept");
    session("newest");
    lockVault(workspace);
    const original = workspace, copy = join(root, "copy");
    cpSync(original, copy, { recursive: true });
    // Fill this store's paths to the limit (as a person re-anchoring that many copies would), the original first.
    const indexFile = join(root, "owner", "state", "ledger-head-index.json");
    const index = JSON.parse(readFileSync(indexFile, "utf8")) as Record<string, string[]>;
    const [key] = Object.keys(index);
    index[key!] = [...index[key!]!, ...Array.from({ length: MAX_ANCHORED_PATHS - 1 }, (_, i) => join(root, `gone-${i}`))];
    writeFileSync(indexFile, canonicalize(index));
    workspace = copy;
    // The index itself refuses too (defence in depth): nothing is pushed out to make room.
    expect(indexAnchoredPath(copy)).toBe(false);
    expect((JSON.parse(readFileSync(indexFile, "utf8")) as Record<string, string[]>)[key!]![0]).toBe(realpathSync.native(original));
    const refused = await accept("keep the copy");
    expect(refused.error).toBe(`Too many copies of this evidence are recorded on this machine (${MAX_ANCHORED_PATHS} paths). Nothing was written. `
      + "Accept or remove the copies you no longer use with amc session accept-head at the copy that stays, then run this again.");
    expect(verify().code).toBe(3);
    workspace = original;
    deleteSession("newest");
    expect(verify()).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter" } } });
  });

  it("two anchored copies of one store that both get written to read as a fork at each path", async () => {
    session("kept");
    lockVault(workspace);
    const original = workspace, copy = join(root, "copy");
    cpSync(original, copy, { recursive: true });
    workspace = copy;
    expect((await accept("keep this copy too")).error).toBeUndefined();
    session("in-the-copy");
    workspace = original;
    session("in-the-original");
    const atOriginal = verify();
    expect(atOriginal.code).toBe(1);
    expect(atOriginal.report.errors.filter(error => error.startsWith(`Recorded at another path on this machine (${realpathSync.native(copy)})`)
      && error.endsWith("If the copies were both written to, they have forked."))).toHaveLength(1);
    workspace = copy;
    expect(verify().code).toBe(1);
  });

  it("accept-head shows a forked copy's record, signs it, and stops checking that path", async () => {
    session("kept");
    lockVault(workspace);
    const original = workspace, copy = join(root, "copy");
    cpSync(original, copy, { recursive: true });
    workspace = copy;
    expect((await accept("keep this copy too")).error).toBeUndefined();
    session("in-the-copy");
    workspace = original;
    session("in-the-original");
    expect(verify().code).toBe(1);
    const accepted = await accept("the copy at ./copy is a scratch experiment");
    expect(accepted.error).toBeUndefined();
    expect(accepted.shown.filter(line => line.startsWith(`Recorded at another path, ${realpathSync.native(copy)}: Evidence ledger:`))).toHaveLength(1);
    expect(acceptanceRows().at(-1)).toMatchObject({ otherPaths: [{ path: realpathSync.native(copy) }] });
    expect(verify({ requireHeadAnchor: true })).toMatchObject({ code: 0, report: { headAnchor: { status: "matched" } } });
    expect(verify().report.headAnchor).not.toHaveProperty("otherPaths");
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

  it("a cut copy reached through a symlink placed at the anchored path is checked against the original's record", () => {
    session("kept");
    session("newest");
    lockVault(workspace);
    const original = join(root, "workspace-original"), forged = join(root, "elsewhere");
    cpSync(workspace, forged, { recursive: true });
    renameSync(workspace, original);
    symlinkSync(forged, workspace);
    const linked = workspace;
    workspace = forged;
    deleteSession("newest");
    workspace = linked;
    expect(verify()).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter", otherPaths: [join(realpathSync.native(root), "workspace")] } } });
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
