import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { agentRunExitCode, ledgerExitCode, trustFromFlags } from "../src/cli-trust-flags.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { readHighWater, workspaceScope } from "../src/keys/highWater.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { setMode } from "../src/mode/mode.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { jsonlEventsPath } from "../src/persistence/jsonl/jsonlEventLog.js";
import { acceptOlderLedgerHead } from "../src/session/ledgerHeadAcceptance.js";
import { acceptanceSessionId, transitionChain, transitionSessionId, moveHeadMark, readHeadMark, readPathIdentity, readStoreHead, recordLedgerHead, workspaceIdentity } from "../src/session/ledgerHeadAnchor.js";
import { openLedger } from "../src/ledger/ledger.js";
import { prepareFileSignatureWithAuditor } from "../src/org/orgSigner.js";
import { canonicalize } from "../src/utils/json.js";
import { verifyAgentRun, verifyAgentRuns } from "../src/agent/runReport.js";
import { generateAuditPacket } from "../src/evidence/auditPacket.js";
import { resolveHarnessRef } from "../src/harness/harnessCli.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { rotateWithoutCarry } from "./helpers/acceptHeadAsPerson.js";
import { cli } from "./helpers/sessionOrphanCliFixtures.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";
import { readTypedLine } from "../src/setup/codingAdoption.js";

vi.mock("../src/setup/codingAdoption.js", async importOriginal => ({ ...await importOriginal<object>(), readTypedLine: vi.fn() }));
// The hidden passphrase prompt accept-head asks at (HP-56 review F2), answered as the person would type it.
vi.mock("../src/vault/vaultCli.js", async importOriginal => ({ ...await importOriginal<object>(), promptPassphrase: vi.fn(async () => "head anchor fixture") }));

/**
 * HP-56: the machine-local ledger head anchor. On the machine that wrote the evidence, verification detects a removed
 * newest session, a cut tail with its seal stripped and an older copy put back; a store seen from another machine (here:
 * another AMC home) verifies with the anchor reported unavailable; a changed workspace identity at the path is exit 3
 * until a person runs `amc session accept-head --reason`.
 */
type Backend = "sqlite" | "jsonl";
let root: string;
let workspace: string;
const isTty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-head-anchor-"));
  workspace = join(root, "workspace");
  mkdirSync(workspace);
  vi.stubEnv("AMC_HOME", join(root, "owner"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "head anchor fixture");
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  if (isTty) Object.defineProperty(process.stdin, "isTTY", isTty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
  lockVault(workspace);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

/** At a terminal with no agent marker; the vault passphrase is typed at accept-head's prompt (TYPED), never taken from the environment. */
function asPerson(): void {
  clearAgentMarkersForTest();
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
}
const TYPED = { ask: async () => "head anchor fixture" };

function session(backend: Backend, sessionId: string, events = 2): void {
  const writer = openSessionEventStore(workspace, backend);
  try {
    writer.startSession({ sessionId, runtime: "unknown", binaryPath: "head-anchor-fixture", binarySha256: sha256Hex("fixture binary") });
    for (let index = 0; index < events; index++) {
      writer.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", meta: { fixture: index } });
    }
    writer.sealSession(sessionId);
  } finally { writer.close(); }
}

const sqlitePath = () => join(workspace, ".amc/evidence.sqlite");
const sessionsPath = () => join(workspace, ".amc/jsonl/sessions.jsonl");

/** Remove a session's rows (and, with `keep`, only its last `drop` rows plus its seal) the way an editor of the folder could. */
function cut(backend: Backend, sessionId: string, mode: { drop: "all" } | { drop: number }): void {
  if (backend === "sqlite") {
    const db = new Database(sqlitePath());
    try {
      for (const trigger of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").pluck().all() as string[]) db.exec(`DROP TRIGGER "${trigger}"`);
      if (mode.drop === "all") {
        db.prepare("DELETE FROM evidence_events WHERE session_id = ?").run(sessionId);
        db.prepare("DELETE FROM sessions WHERE session_id = ?").run(sessionId);
      } else {
        const ids = db.prepare("SELECT rowid FROM evidence_events WHERE session_id = ? ORDER BY rowid DESC LIMIT ?").pluck().all(sessionId, mode.drop);
        for (const id of ids) db.prepare("DELETE FROM evidence_events WHERE rowid = ?").run(id);
        db.prepare("UPDATE sessions SET ended_ts = NULL, session_final_event_hash = NULL, session_seal_sig = NULL WHERE session_id = ?").run(sessionId);
      }
    } finally { db.close(); }
    return;
  }
  const keep = (path: string, drop: (row: Record<string, unknown>, index: number, all: Record<string, unknown>[]) => boolean) => {
    const rows = readFileSync(path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
    writeFileSync(path, rows.filter((row, index) => !drop(row, index, rows)).map(row => JSON.stringify(row) + "\n").join(""));
  };
  if (mode.drop === "all") {
    keep(jsonlEventsPath(workspace), row => row.session_id === sessionId);
    keep(sessionsPath(), row => row.session_id === sessionId);
    return;
  }
  const count = mode.drop;
  keep(jsonlEventsPath(workspace), (row, index, all) => row.session_id === sessionId
    && all.slice(index + 1).filter(later => later.session_id === sessionId).length < count);
  keep(sessionsPath(), row => row.session_id === sessionId && row.op === "seal");
}

const monitor = () => sha256Hex(getPublicKeyPem(workspace, "monitor"));

function verify() {
  const expectMonitor = monitor();
  const trust = trustFromFlags({ expectMonitor }, ["ledger-row"]);
  const report = verifyLedgerIntegrity(workspace, { sessionQuarantine: true, headAnchor: true, trust, expectedMonitorFingerprint: expectMonitor, blobKeyOptional: true });
  return { report, trust };
}

async function sessionVerify(...args: string[]): Promise<{ code: number | undefined; report: Record<string, unknown> }> {
  const before = { cwd: process.cwd(), exit: process.exitCode };
  const output: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation(line => { output.push(String(line)); });
  const cli = new Command().exitOverride();
  registerSessionCommands(cli);
  try {
    const pin = args.includes("--no-pin") ? [] : ["--expect-monitor", monitor()];
    process.chdir(workspace);
    process.exitCode = 0;
    await cli.parseAsync(["session", "verify", ...pin, "--json", ...args.filter(arg => arg !== "--no-pin")], { from: "user" });
    return { code: process.exitCode, report: JSON.parse(output.join("\n")) as Record<string, unknown> };
  } finally {
    log.mockRestore();
    process.chdir(before.cwd);
    process.exitCode = before.exit;
  }
}

describe.each(["sqlite", "jsonl"] as const)("head anchor on the writing machine (%s)", backend => {
  beforeEach(() => { vi.stubEnv("AMC_SESSION_STORE", backend); });

  it("passes on an intact store and records the head at each seal", async () => {
    session(backend, "first");
    const afterFirst = readHeadMark(workspace, backend, workspaceIdentity(workspace)).mark!.sequence;
    session(backend, "second");
    const mark = readHeadMark(workspace, backend, workspaceIdentity(workspace));
    expect(mark.epoch).toBe(0);
    expect(mark.mark!.sequence).toBe(readStoreHead(workspace, backend).count);
    expect(afterFirst).toBe(mark.mark!.sequence - 2);
    const { report, trust } = verify();
    expect(report.errors).toEqual([]);
    expect(report.headAnchor).toEqual({ checked: true, position: mark.mark!.sequence, status: "matched" });
    expect(ledgerExitCode(report, trust, { requireHeadAnchor: true })).toBe(0);
    expect(await sessionVerify("--require-head-anchor")).toMatchObject({ code: 0, report: { ok: true, headAnchor: { checked: true, status: "matched" } } });
  });

  it("fails when the newest session is deleted entirely", async () => {
    session(backend, "kept");
    session(backend, "newest");
    cut(backend, "newest", { drop: "all" });
    const { report, trust } = verify();
    expect(report.ok).toBe(false);
    expect(report.headAnchor).toMatchObject({ checked: true, status: "store-shorter" });
    expect(report.errors.filter(error => error.includes("was removed or the store was replaced by an older copy"))).toHaveLength(1);
    expect(ledgerExitCode(report, trust)).toBe(1);
    expect(await sessionVerify()).toMatchObject({ code: 1, report: { ok: false } });
  });

  it("fails when a session's tail is cut and its seal stripped", async () => {
    session(backend, "kept");
    session(backend, "cut", 3);
    cut(backend, "cut", { drop: 1 });
    const { report, trust } = verify();
    expect(report.headAnchor).toMatchObject({ checked: true, status: "store-shorter" });
    expect(ledgerExitCode(report, trust, { acceptQuarantined: true, acceptUnanchoredQuarantine: true })).toBe(1);
  });

  it("does not lower the mark when the store is cut, so appending new evidence still reports the cut", () => {
    session(backend, "kept");
    session(backend, "newest");
    const before = readHeadMark(workspace, backend, workspaceIdentity(workspace)).mark!;
    cut(backend, "newest", { drop: "all" });
    recordLedgerHead(workspace, backend);
    expect(readHeadMark(workspace, backend, workspaceIdentity(workspace)).mark).toEqual(before);
    session(backend, "after-the-cut", 6);
    expect(readHeadMark(workspace, backend, workspaceIdentity(workspace)).mark).toEqual(before);
    expect(verify().report.headAnchor).toMatchObject({ checked: true, status: "store-different" });
  });
});

describe("head anchor across machines and copies (sqlite)", () => {
  beforeEach(() => { vi.stubEnv("AMC_SESSION_STORE", "sqlite"); });

  it("fails when the store is replaced with an older valid copy", () => {
    session("sqlite", "first");
    const older = join(root, "older.sqlite");
    const checkpoint = new Database(sqlitePath());
    try { checkpoint.pragma("wal_checkpoint(TRUNCATE)"); } finally { checkpoint.close(); }
    copyFileSync(sqlitePath(), older);
    session("sqlite", "second");
    const current = new Database(sqlitePath());
    try { current.pragma("wal_checkpoint(TRUNCATE)"); } finally { current.close(); }
    copyFileSync(older, sqlitePath());
    for (const suffix of ["-wal", "-shm"]) rmSync(sqlitePath() + suffix, { force: true });
    const { report, trust } = verify();
    expect(report.headAnchor).toMatchObject({ checked: true, status: "store-shorter" });
    expect(ledgerExitCode(report, trust)).toBe(1);
  });

  it("reports the anchor unavailable on another machine: exit 0 without the flag, 3 with it", async () => {
    session("sqlite", "first");
    vi.stubEnv("AMC_HOME", join(root, "other-machine"));
    const { report, trust } = verify();
    expect(report).toMatchObject({ ok: true, headAnchor: { checked: false, status: "no-mark" } });
    expect(ledgerExitCode(report, trust)).toBe(0);
    expect(await sessionVerify()).toMatchObject({ code: 0, report: { ok: true } });
    expect(await sessionVerify("--require-head-anchor")).toMatchObject({ code: 3, report: { ok: false, status: "head-anchor-unavailable" } });
  });

  it("interleaved writers on one store only raise the mark (in one process; not a multi-process race)", () => {
    const one = openSessionEventStore(workspace, "sqlite");
    const two = openSessionEventStore(workspace, "sqlite");
    const seen: number[] = [];
    try {
      const start = (writer: typeof one, id: string) => writer.startSession({ sessionId: id, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
      start(one, "a"); start(two, "b");
      for (let round = 0; round < 3; round++) {
        one.appendSessionEvent({ sessionId: "a", runtime: "unknown", eventType: "audit", meta: { round } });
        two.appendSessionEvent({ sessionId: "b", runtime: "unknown", eventType: "audit", meta: { round } });
      }
      two.sealSession("b");
      seen.push(readHeadMark(workspace, "sqlite", workspaceIdentity(workspace)).mark!.sequence);
      one.sealSession("a");
      seen.push(readHeadMark(workspace, "sqlite", workspaceIdentity(workspace)).mark!.sequence);
      recordLedgerHead(workspace, "sqlite");
      seen.push(readHeadMark(workspace, "sqlite", workspaceIdentity(workspace)).mark!.sequence);
    } finally { one.close(); two.close(); }
    const count = readStoreHead(workspace, "sqlite").count;
    expect(seen).toEqual([count, count, count]);
    expect(verify().report.headAnchor).toMatchObject({ checked: true, status: "matched", position: seen[2] });
  });
});

describe("workspace identity at an anchored path", () => {
  beforeEach(() => { vi.stubEnv("AMC_SESSION_STORE", "sqlite"); });

  /** Another workspace's `.amc` put in place of this one's: a replaced store under another identity. */
  function replaceWithForeignStore(): void {
    const other = join(root, "other");
    mkdirSync(other);
    const home = process.env.AMC_HOME!;
    vi.stubEnv("AMC_HOME", join(root, "other-home"));
    initWorkspace({ workspacePath: other, trustBoundaryMode: "isolated", witnessing: false });
    const writer = openSessionEventStore(other, "sqlite");
    try {
      writer.startSession({ sessionId: "foreign", runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
      writer.appendSessionEvent({ sessionId: "foreign", runtime: "unknown", eventType: "audit", meta: {} });
      writer.sealSession("foreign");
    } finally { writer.close(); }
    lockVault(other);
    vi.stubEnv("AMC_HOME", home);
    lockVault(workspace);
    rmSync(join(workspace, ".amc"), { recursive: true, force: true });
    cpSync(join(other, ".amc"), join(workspace, ".amc"), { recursive: true });
  }

  it("init records the path identity for a new workspace, and init again cannot reset it", () => {
    const first = readPathIdentity(workspace);
    expect(first?.sha256).toBe(workspaceIdentity(workspace));
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", witnessing: false });
    expect(readPathIdentity(workspace)).toEqual(first);
  });

  it("re-creating a workspace at an anchored path with amc init is refused on this machine", () => {
    session("sqlite", "old-evidence");
    lockVault(workspace);
    rmSync(join(workspace, ".amc"), { recursive: true, force: true });
    expect(() => initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", witnessing: false })).toThrow("ROLLBACK_DETECTED");
  });

  it("a store replaced by another workspace's does not verify on this machine", async () => {
    session("sqlite", "old-evidence");
    replaceWithForeignStore();
    const report = verifyLedgerIntegrity(workspace, { sessionQuarantine: true, headAnchor: true, blobKeyOptional: true });
    expect(report).toMatchObject({ ok: false, trustRoot: { monitorFingerprint: null }, headAnchor: { checked: true, status: "store-missing" } });
    expect(report.errors).toContain("Operational ledger delegation invalid: .amc/keys (FORK_DETECTED)");
    expect(await sessionVerify("--no-pin")).toMatchObject({ code: 1, report: { ok: false } });
    // The keys of the replaced folder are refused on this machine, so accept-head cannot run there either.
    asPerson();
    await expect(acceptOlderLedgerHead(workspace, "moved another workspace here", async () => true, TYPED)).rejects.toThrow("FORK_DETECTED");
  });

  it("a rotated monitor key is an identity change: exit 3 whatever the flags, until a person accepts it", async () => {
    session("sqlite", "old-evidence");
    const anchored = readPathIdentity(workspace)!;
    rotateWithoutCarry(workspace, "head anchor fixture");
    session("sqlite", "new-evidence");
    expect(readPathIdentity(workspace)?.sha256).toBe(anchored.sha256);
    const { report, trust } = verify();
    expect(report).toMatchObject({ ok: true, errors: [], headAnchor: { checked: true, status: "identity-changed" } });
    expect(ledgerExitCode({ ...report, status: "head-anchor-identity-changed" }, trust)).toBe(3);
    expect(await sessionVerify()).toMatchObject({ code: 3, report: { ok: false, status: "head-anchor-identity-changed" } });
    expect(await sessionVerify("--accept-quarantined", "--accept-unanchored-quarantine", "--allow-unanchored"))
      .toMatchObject({ code: 3, report: { status: "head-anchor-identity-changed" } });
    const run = await verifyAgentRun(workspace, "new-evidence", trust, { allowQuarantinedSessions: true });
    expect(run).toMatchObject({ ok: false, integrityOk: true, headAnchor: { status: "identity-changed" } });
    expect(agentRunExitCode(run, trust, { acceptErasure: true, acceptQuarantined: true, acceptUnanchoredQuarantine: true })).toBe(3);

    asPerson();
    const shown: string[] = [];
    const accepted = await acceptOlderLedgerHead(workspace, "rotated the monitor key on purpose", async lines => { shown.push(...lines); return true; }, TYPED);
    expect(shown[0]).toContain("Workspace identity: this machine anchored");
    expect(accepted?.accepted).toEqual([]);
    expect(readPathIdentity(workspace)?.sha256).toBe(workspaceIdentity(workspace));
    expect(await sessionVerify()).toMatchObject({ code: 0, report: { ok: true } });
  });
  it("a cut made together with a key rotation is still reported, shown to the person, and cleared by acceptance", async () => {
    session("sqlite", "kept");
    session("sqlite", "newest");
    rotateWithoutCarry(workspace, "head anchor fixture");
    // An older copy put back: the newest session and the rotation's own record after it are gone (a cut of the tail).
    cut("sqlite", transitionSessionId(transitionChain(workspace, workspaceIdentity(workspace))[0]!.transition), { drop: "all" });
    cut("sqlite", "newest", { drop: "all" });
    const { report, trust } = verify();
    expect(report.headAnchor).toMatchObject({ checked: true, status: "store-shorter" });
    expect(ledgerExitCode(report, trust)).toBe(1);
    asPerson();
    const shown: string[] = [];
    await acceptOlderLedgerHead(workspace, "rotated the key and restored a backup", async lines => { shown.push(...lines); return true; }, TYPED);
    expect(shown[1]).toMatch(/^Under the earlier identity [0-9a-f]{16}…: Evidence ledger: this machine recorded evidence up to position \d+; the store now ends at \d+, \d+ event\(s\) fewer\.$/);
    expect(await sessionVerify()).toMatchObject({ code: 0, report: { ok: true } });
  });
});

describe("verification paths beyond amc verify apply the anchor", () => {
  beforeEach(() => { vi.stubEnv("AMC_SESSION_STORE", "sqlite"); });

  it("verifyAgentRun without the quarantine scope (harness verify, A4 Review) fails a cut store", async () => {
    session("sqlite", "kept");
    session("sqlite", "newest");
    const trust = trustFromFlags({ expectMonitor: monitor() }, ["ledger-row"]);
    expect((await verifyAgentRun(workspace, "kept", trust, { reportSubjectErasures: true })).integrityOk).toBe(true);
    await expect(resolveHarnessRef(workspace, "kept")).rejects.toThrow("has no harness record");
    cut("sqlite", "newest", { drop: "all" });
    const run = await verifyAgentRun(workspace, "kept", trust, { reportSubjectErasures: true });
    expect(run.integrityOk).toBe(false);
    expect(run.headAnchor).toMatchObject({ status: "store-shorter" });
    await expect(resolveHarnessRef(workspace, "kept")).rejects.toThrow("does not verify");
  });

  it("harness verify refuses a session under a changed workspace identity", async () => {
    session("sqlite", "old-evidence");
    rotateWithoutCarry(workspace, "head anchor fixture");
    session("sqlite", "new-evidence");
    await expect(resolveHarnessRef(workspace, "new-evidence")).rejects.toThrow("This machine anchored a different workspace identity at this path");
  });

  it("the audit packet's integrity verdict reports a cut store", async () => {
    pinWorkspaceMonitor(workspace); // issuers verify under the operator's trust context
    session("sqlite", "kept");
    session("sqlite", "newest");
    expect((await generateAuditPacket({ workspace, outputFile: join(root, "intact.zip") })).integrityOk).toBe(true);
    cut("sqlite", "newest", { drop: "all" });
    expect((await generateAuditPacket({ workspace, outputFile: join(root, "cut.zip") })).integrityOk).toBe(false);
  });
});

describe("amc session accept-head", () => {
  beforeEach(() => { vi.stubEnv("AMC_SESSION_STORE", "sqlite"); });

  function truncatedWorkspace(): void {
    session("sqlite", "kept");
    session("sqlite", "newest");
    cut("sqlite", "newest", { drop: "all" });
  }

  it("records a signed row, moves the mark to exactly that row, and verification passes afterwards", async () => {
    truncatedWorkspace();
    expect(verify().report.headAnchor).toMatchObject({ status: "store-shorter" });
    asPerson();
    const shown: string[] = [];
    const result = await acceptOlderLedgerHead(workspace, "restored last week's backup", async lines => { shown.push(...lines); return true; }, TYPED);
    expect(shown[0]).toMatch(/^Evidence ledger: this machine recorded evidence up to position \d+; the store now ends at \d+, \d+ event\(s\) fewer\.$/);
    expect(result?.accepted).toHaveLength(1);
    const mark = readHeadMark(workspace, "sqlite", workspaceIdentity(workspace));
    expect(mark.epoch).toBe(1);
    const db = new Database(sqlitePath(), { readonly: true });
    try {
      const row = db.prepare("SELECT event_hash, meta_json FROM evidence_events ORDER BY rowid DESC LIMIT 1").get() as { event_hash: string; meta_json: string };
      const meta = JSON.parse(row.meta_json) as { auditType: string; acceptance: { reason: string }; ownerSignature: string };
      expect(meta.auditType).toBe("LEDGER_HEAD_ACCEPTED");
      expect(meta.acceptance.reason).toBe("restored last week's backup");
      expect(JSON.parse(meta.ownerSignature)).toMatchObject({ signer: "auditor" });
      expect(mark.mark?.sha256).toBe(row.event_hash);
    } finally { db.close(); }
    const { report, trust } = verify();
    expect(report.errors).toEqual([]);
    expect(report.headAnchor).toMatchObject({ checked: true, status: "matched" });
    expect(ledgerExitCode(report, trust, { requireHeadAnchor: true })).toBe(0);
  });

  it("fails verification when the acceptance row is removed afterwards", async () => {
    truncatedWorkspace();
    asPerson();
    await acceptOlderLedgerHead(workspace, "restored a backup", async () => true, TYPED);
    const db = new Database(sqlitePath());
    try {
      for (const trigger of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").pluck().all() as string[]) db.exec(`DROP TRIGGER "${trigger}"`);
      db.prepare("DELETE FROM evidence_events WHERE session_id LIKE 'ledger-head-acceptance-%'").run();
      db.prepare("DELETE FROM sessions WHERE session_id LIKE 'ledger-head-acceptance-%'").run();
    } finally { db.close(); }
    const { report } = verify();
    expect(report.ok).toBe(false);
    expect(report.headAnchor).toMatchObject({ checked: true, status: "unaccepted-move" });
  });

  it("ignores an acceptance row whose owner signature covers other bytes", async () => {
    truncatedWorkspace();
    const identity = workspaceIdentity(workspace);
    const { mark } = readHeadMark(workspace, "sqlite", identity);
    const position = readStoreHead(workspace, "sqlite").count + 1;
    const body = { schema: "amc.ledger-head-acceptance/v1", workspace: workspaceScope(workspace), identity,
      changes: [{ backend: "sqlite", epoch: 0, recorded: { position: mark!.sequence, eventHash: mark!.sha256 }, store: { position: position - 1, eventHash: null } }],
      acceptanceRowPosition: position, reason: "forged", at: Date.now(), actor: { user: "agent", host: "agent", how: "terminal-no-sign-in" } };
    const digest = sha256Hex(canonicalize(body));
    const other = await prepareFileSignatureWithAuditor(workspace, "ledger-head-acceptance", Buffer.from("other bytes"), "REPAIR_RECEIPT");
    const ledger = openLedger(workspace);
    let eventHash = "";
    try {
      ledger.startSession({ sessionId: acceptanceSessionId(digest), runtime: "unknown", binaryPath: "x", binarySha256: sha256Hex("x") });
      ({ eventHash } = ledger.appendEvidenceDetailed({ sessionId: acceptanceSessionId(digest), runtime: "unknown", eventType: "audit",
        meta: { auditType: "LEDGER_HEAD_ACCEPTED", agentId: "@workspace", acceptance: body, ownerSignature: other.signatureBytes, trustTier: "OBSERVED" } }));
    } finally { ledger.close(); }
    expect(moveHeadMark(workspace, "sqlite", identity, 1, digest, { position, eventHash }, false)).toBe(true);
    const { report, trust } = verify();
    expect(report.headAnchor).toMatchObject({ checked: true, status: "unaccepted-move" });
    expect(report.errors.filter(error => error.includes("failed the owner signature, workspace, identity or position check"))).toHaveLength(1);
    expect(ledgerExitCode(report, trust)).toBe(1);
  });

  it("refuses without a terminal, with an agent marker, in agent mode and with AMC_NO_SIGN, and writes nothing", async () => {
    truncatedWorkspace();
    const before = readFileSync(sqlitePath());
    const confirm = vi.fn(async () => true);
    clearAgentMarkersForTest();
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    await expect(acceptOlderLedgerHead(workspace, "why", confirm, TYPED)).rejects.toThrow("Refused because stdin is not a terminal");
    asPerson();
    vi.stubEnv("CLAUDECODE", "1");
    await expect(acceptOlderLedgerHead(workspace, "why", confirm, TYPED)).rejects.toThrow("Refused because this shell carries the agent marker CLAUDECODE");
    asPerson();
    setMode(workspace, "agent");
    await expect(acceptOlderLedgerHead(workspace, "why", confirm, TYPED)).rejects.toThrow("Refused because this workspace is in agent mode");
    setMode(workspace, "owner");
    expect(confirm).not.toHaveBeenCalled();
    vi.stubEnv("AMC_NO_SIGN", "1");
    await expect(acceptOlderLedgerHead(workspace, "why", confirm, TYPED)).rejects.toThrow("no-sign mode");
    expect(readFileSync(sqlitePath()).equals(before)).toBe(true);
    expect(readHeadMark(workspace, "sqlite", workspaceIdentity(workspace)).epoch).toBe(0);
  });

  it("needs a reason, stops when the person does not confirm, and has nothing to accept on an intact store", async () => {
    session("sqlite", "kept");
    asPerson();
    await expect(acceptOlderLedgerHead(workspace, "why", async () => true, TYPED)).rejects.toThrow("Nothing to accept");
    cut("sqlite", "kept", { drop: 1 });
    await expect(acceptOlderLedgerHead(workspace, "   ", async () => true, TYPED)).rejects.toThrow("--reason must say why");
    await expect(acceptOlderLedgerHead(workspace, "x".repeat(513), async () => true, TYPED)).rejects.toThrow("--reason must say why");
    expect(await acceptOlderLedgerHead(workspace, "changed my mind", async () => false, TYPED)).toBeNull();
    expect(readHeadMark(workspace, "sqlite", workspaceIdentity(workspace)).epoch).toBe(0);
  });

  async function acceptHeadCli(answer: string): Promise<{ code: number | undefined; out: string }> {
    vi.mocked(readTypedLine).mockResolvedValue(answer);
    const out: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation(line => { out.push(String(line)); });
    const cli = new Command().exitOverride();
    registerSessionCommands(cli);
    const before = { cwd: process.cwd(), exit: process.exitCode };
    try {
      process.chdir(workspace);
      process.exitCode = 0;
      await cli.parseAsync(["session", "accept-head", "--reason", "restored a backup"], { from: "user" });
      return { code: process.exitCode, out: out.join("\n") };
    } finally { log.mockRestore(); process.chdir(before.cwd); process.exitCode = before.exit; }
  }

  it("the CLI asks for the typed word: anything else writes nothing, accept records the row", async () => {
    truncatedWorkspace();
    asPerson();
    expect(await acceptHeadCli("yes")).toMatchObject({ code: 0, out: expect.stringContaining("Nothing was written.") });
    expect(readHeadMark(workspace, "sqlite", workspaceIdentity(workspace)).epoch).toBe(0);
    const accepted = await acceptHeadCli("accept");
    expect(accepted.code).toBe(0);
    expect(accepted.out).toContain("A signed record of who accepted it, how the vault was unlocked, and why, is added to the evidence ledger.");
    expect(accepted.out).toContain("Recorded the acceptance as event");
    expect(readHeadMark(workspace, "sqlite", workspaceIdentity(workspace)).epoch).toBe(1);
  });

  it("the CLI refuses an agent run with exit 1 and prints why", async () => {
    truncatedWorkspace();
    clearAgentMarkersForTest();
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation(line => { errors.push(String(line)); });
    const cli = new Command().exitOverride();
    registerSessionCommands(cli);
    const before = { cwd: process.cwd(), exit: process.exitCode };
    try {
      process.chdir(workspace);
      process.exitCode = 0;
      await cli.parseAsync(["session", "accept-head", "--reason", "agent says so"], { from: "user" });
      expect(process.exitCode).toBe(1);
    } finally { process.chdir(before.cwd); process.exitCode = before.exit; }
    expect(errors.join("\n")).toContain("amc session accept-head must be run at an interactive terminal");
  });
});

it("an empty AMC home state never names a path record (high-water untouched by verification)", () => {
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  vi.stubEnv("AMC_HOME", join(root, "fresh"));
  verify();
  expect(readHighWater(`ledger-head-path:${workspaceScope(workspace)}`)).toBeNull();
});

it("accept-head on a JSONL store moves its mark to exactly the store's end, and verification passes", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  session("jsonl", "kept");
  session("jsonl", "newest");
  cut("jsonl", "newest", { drop: "all" });
  expect(verify().report.headAnchor).toMatchObject({ checked: true, status: "store-shorter" });
  asPerson();
  const result = await acceptOlderLedgerHead(workspace, "restored the session log", async () => true, TYPED);
  expect(result?.accepted.map(change => change.backend)).toEqual(["jsonl"]);
  const head = readStoreHead(workspace, "jsonl");
  expect(readHeadMark(workspace, "jsonl", workspaceIdentity(workspace))).toMatchObject({ epoch: 1, mark: { sequence: head.count, sha256: head.last } });
  const { report, trust } = verify();
  expect(report.errors).toEqual([]);
  expect(report.headAnchor).toMatchObject({ checked: true, status: "matched", position: head.count });
  expect(ledgerExitCode(report, trust, { requireHeadAnchor: true })).toBe(0);
});

it("the batch run verifier (validation, monitoring) fails a cut store", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  session("sqlite", "kept");
  session("sqlite", "newest");
  const trust = trustFromFlags({ expectMonitor: monitor() }, ["ledger-row"]);
  expect((await verifyAgentRuns(workspace, ["kept"], trust)).map(run => run.integrityOk)).toEqual([true]);
  cut("sqlite", "newest", { drop: "all" });
  expect((await verifyAgentRuns(workspace, ["kept"], trust)).map(run => run.integrityOk)).toEqual([false]);
});

describe("amc agent-loop verify and the head anchor", () => {
  beforeEach(() => { vi.stubEnv("AMC_SESSION_STORE", "sqlite"); });
  async function agentLoopVerify(...flags: string[]) {
    const before = process.cwd();
    process.chdir(workspace);
    try {
      const result = await cli("agent-loop", "verify", "kept", "--expect-monitor", monitor(), "--json", ...flags);
      return { status: result.status, report: JSON.parse(result.out) as Record<string, unknown> };
    } finally { process.chdir(before); }
  }

  it("exits 0 without the flag and 3 with --require-head-anchor on another machine, and 1 for a cut store here", async () => {
    session("sqlite", "kept");
    session("sqlite", "newest");
    expect(await agentLoopVerify("--require-head-anchor")).toMatchObject({ status: 0, report: { headAnchor: { checked: true, status: "matched" } } });
    const home = process.env.AMC_HOME!;
    vi.stubEnv("AMC_HOME", join(root, "other-machine"));
    expect(await agentLoopVerify()).toMatchObject({ status: 0, report: { headAnchor: { checked: false, status: "no-mark" } } });
    expect(await agentLoopVerify("--require-head-anchor")).toMatchObject({ status: 3, report: { status: "head-anchor-unavailable" } });
    vi.stubEnv("AMC_HOME", home);
    cut("sqlite", "newest", { drop: "all" });
    expect(await agentLoopVerify("--accept-quarantined", "--accept-unanchored-quarantine")).toMatchObject({ status: 1, report: { ok: false, headAnchor: { status: "store-shorter" } } });
  });
});

it("the live verifier Studio uses (allowLiveLegacySessions) fails a cut store and reports a changed identity", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  session("sqlite", "kept");
  session("sqlite", "newest");
  const trust = trustFromFlags({ expectMonitor: monitor() }, ["ledger-row"]);
  // A generic (non-native) session never verifies in the native continuation scope; only the anchor is read here.
  expect((await verifyAgentRun(workspace, "kept", trust, { allowLiveLegacySessions: true })).headAnchor).toMatchObject({ checked: true, status: "matched" });
  rotateWithoutCarry(workspace, "head anchor fixture");
  const rotated = await verifyAgentRun(workspace, "kept", trustFromFlags({ expectMonitor: monitor() }, ["ledger-row"]), { allowLiveLegacySessions: true });
  expect(rotated).toMatchObject({ ok: false, prefixVerified: false, headAnchor: { status: "identity-changed" } });
  cut("sqlite", "newest", { drop: "all" });
  const cutRun = await verifyAgentRun(workspace, "kept", trust, { allowLiveLegacySessions: true });
  expect(cutRun).toMatchObject({ integrityOk: false, headAnchor: { status: "store-shorter" } });
  // Both the record under the new key (the rotation's own row) and the one under the identity it left are past the cut.
  expect(cutRun.ledgerErrors.filter(error => error.includes("was removed or the store was replaced by an older copy"))).toHaveLength(2);
});
