import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { ledgerExitCode, sealCheckVerdict, trustFromFlags } from "../src/cli-trust-flags.js";
import { getPublicKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { getSigningKey } from "../src/keys/signingKeys.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity, verifyNativeSessionStart } from "../src/ledger/ledgerVerification.js";
import { prepareFileSignatureWithAuditor } from "../src/org/orgSigner.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { liveSessionSealCutover, verifyLiveSessionSeal } from "../src/session/liveSessionSealVerification.js";
import { quarantineJournalIdentity, quarantineJournalSessionId, readSessionQuarantineJournal, SESSION_QUARANTINE_AUDIT } from "../src/session/sessionQuarantineJournal.js";
import { SessionService } from "../src/session/sessionService.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

type Backend = "sqlite" | "jsonl";
let root: string;
let workspace: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-seal-verdict-"));
  workspace = join(root, "workspace");
  mkdirSync(workspace);
  vi.stubEnv("AMC_HOME", join(root, "owner"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "session seal verdict fixture");
  vi.stubEnv("AMC_NO_SIGN", undefined);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function startFixture(sessionId: string) {
  return { sessionId, runtime: "unknown" as const, binaryPath: "signed-fixture", binarySha256: sha256Hex("fixture binary") };
}

function appendFixture(backend: Backend, sessionId: string, start = true, seal = false): string {
  const writer = openSessionEventStore(workspace, backend);
  try {
    if (start) writer.startSession(startFixture(sessionId));
    const tail = writer.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", meta: { fixture: true } });
    if (seal) writer.sealSession(sessionId);
    return tail.eventHash;
  } finally { writer.close(); }
}

/** Emit a legitimate previous-version seal on a benign fixture history. */
function finishWithLegacyFormat(backend: Backend, sessionId: string, digest: string): void {
  const seal = signHexDigest(digest, getSigningKey(workspace, "ledger-row"));
  const ended = Date.now();
  if (backend === "jsonl") {
    appendFileSync(join(workspace, ".amc/jsonl/sessions.jsonl"), JSON.stringify({
      op: "seal", session_id: sessionId, ended_ts: ended, session_final_event_hash: digest, session_seal_sig: seal
    }) + "\n");
    return;
  }
  const db = new Database(join(workspace, ".amc/evidence.sqlite"));
  try {
    expect(db.prepare("UPDATE sessions SET ended_ts = ?, session_final_event_hash = ?, session_seal_sig = ? WHERE session_id = ?")
      .run(ended, digest, seal, sessionId).changes).toBe(1);
  } finally { db.close(); }
}

function verifyWorkspace() {
  const expectMonitor = sha256Hex(getPublicKeyPem(workspace, "monitor"));
  const trust = trustFromFlags({ expectMonitor }, ["ledger-row"]);
  return { trust, report: verifyLedgerIntegrity(workspace, { sessionQuarantine: true, trust, expectedMonitorFingerprint: expectMonitor }) };
}

async function sessionVerify(...args: string[]) {
  const before = { cwd: process.cwd(), exit: process.exitCode };
  const output: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation(line => { output.push(String(line)); });
  const cli = new Command().exitOverride();
  registerSessionCommands(cli);
  try {
    const expectMonitor = sha256Hex(getPublicKeyPem(workspace, "monitor"));
    process.chdir(workspace);
    process.exitCode = 0;
    await cli.parseAsync(["session", "verify", "--expect-monitor", expectMonitor, "--json", ...args], { from: "user" });
    return { code: process.exitCode, report: JSON.parse(output.join("\n")) };
  } finally {
    log.mockRestore();
    process.chdir(before.cwd);
    process.exitCode = before.exit;
  }
}

it.each(["sqlite", "jsonl"] as const)("accepts a legacy-only %s history by default and applies --require-seal-check", async backend => {
  vi.stubEnv("AMC_SESSION_STORE", backend);
  const tail = appendFixture(backend, "old-session");
  finishWithLegacyFormat(backend, "old-session", tail);
  const { report, trust } = verifyWorkspace();
  expect(report).toMatchObject({ ok: true, sealDowngradeChecked: false, legacySeals: 1, errors: [] });
  expect(ledgerExitCode(report, trust)).toBe(0);
  expect(await sessionVerify("--require-seal-check")).toMatchObject({ code: 3,
    report: { ok: false, status: "seal-check-unavailable", legacySeals: 1, sealDowngradeChecked: false } });
  appendFixture(backend, "new-bound-session", true, true);
  expect(await sessionVerify("--require-seal-check")).toMatchObject({ code: 0,
    report: { ok: true, legacySeals: 1, sealDowngradeChecked: true } });
});

it.each(["sqlite", "jsonl"] as const)("uses the last authenticated event for a session spanning the %s cutover", async backend => {
  vi.stubEnv("AMC_SESSION_STORE", backend);
  appendFixture(backend, "spanning-session");
  appendFixture(backend, "first-bound-session", true, true);
  const last = appendFixture(backend, "spanning-session", false);
  finishWithLegacyFormat(backend, "spanning-session", last);
  const { report, trust } = verifyWorkspace();
  expect(report).toMatchObject({ ok: false, sealDowngradeChecked: true, legacySeals: 1 });
  expect(report.errors).toEqual(["Session spanning-session has a legacy seal after the session seal format cutover."]);
  expect(ledgerExitCode(report, trust, { acceptUnanchoredQuarantine: true })).toBe(1);
  expect(await sessionVerify("--require-seal-check", "--accept-unanchored-quarantine")).toMatchObject({ code: 1,
    report: { ok: false, sealDowngradeChecked: true, errors: report.errors } });
  if (backend === "sqlite") expect(verifyNativeSessionStart(workspace).chain).toMatchObject({ ok: false, errors: report.errors });
});

it.each(["sqlite", "jsonl"] as const)("accepts scoped %s legacy seals without a mark and before the mark", backend => {
  vi.stubEnv("AMC_SESSION_STORE", backend);
  const sessionId = "scoped-legacy-fixture";
  const tail = appendFixture(backend, sessionId);
  finishWithLegacyFormat(backend, sessionId, tail);
  const reader = openSessionEventStore(workspace, backend, { readOnly: true });
  let snapshot;
  try {
    snapshot = { events: reader.readAllEvents(), records: [reader.readSessionRecord(sessionId)!] };
  } finally { reader.close(); }
  const [record] = snapshot.records;
  const keys = [getPublicKeyPem(workspace, "monitor")];
  const scope = { workspace, backend };
  expect(verifyLiveSessionSeal(record!, tail, keys, scope)).toBe(true);
  expect(verifyLiveSessionSeal(record!, tail, keys, { ...scope, snapshot })).toBe(true);
  const operational = liveSessionSealCutover(workspace, backend, snapshot.events, snapshot.records);
  expect(verifyLiveSessionSeal(record!, tail, keys, { ...scope, cutover: operational })).toBe(true);

  appendFixture(backend, "scoped-bound-fixture", true, true);
  expect(verifyLiveSessionSeal(record!, tail, keys, scope)).toBe(true);
  expect(verifyLiveSessionSeal(record!, sha256Hex("another benign fixture digest"), keys, scope)).toBe(false);
});

it("refuses a stale SQLite backup with its checkpoint and reports unchecked on a fresh machine", () => {
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  const writer = openSessionEventStore(workspace, "sqlite");
  try { writer.startSession(startFixture("old-empty-session")); }
  finally { writer.close(); }
  finishWithLegacyFormat("sqlite", "old-empty-session", sha256Hex("EMPTY_SESSION"));
  const evidence = join(workspace, ".amc/evidence.sqlite");
  const backup = join(root, "signed-prefix.sqlite");
  const db = new Database(evidence);
  try { db.prepare("VACUUM INTO ?").run(backup); }
  finally { db.close(); }

  const earlierTail = appendFixture("sqlite", "old-signed-prefix");
  finishWithLegacyFormat("sqlite", "old-signed-prefix", earlierTail);
  appendFixture("sqlite", "new-bound-session", true, true);
  expect(verifyWorkspace().report).toMatchObject({ ok: true, sealDowngradeChecked: true });
  closeAllSqlitePools();
  copyFileSync(backup, evidence);

  const anchored = verifyWorkspace();
  expect(ledgerExitCode(anchored.report, anchored.trust)).toBe(1);
  expect(anchored.report.errors).toContain("Session seal format cutover could not be authenticated against this store's recorded history.");

  vi.stubEnv("AMC_HOME", join(root, "fresh-observer"));
  const observer = verifyWorkspace();
  expect(observer.report).toMatchObject({ ok: true, sealDowngradeChecked: false, legacySeals: 1, errors: [] });
  expect(ledgerExitCode(observer.report, observer.trust)).toBe(0);
});

it("requires a mark even when no legacy seals are present", async () => {
  appendFixture("sqlite", "bound-only", true, true);
  vi.stubEnv("AMC_HOME", join(root, "fresh-observer"));
  const unpinned = verifyLedgerIntegrity(workspace, { trust: trustFromFlags({}, ["ledger-row"]) });
  expect(sealCheckVerdict(unpinned, { requireSealCheck: true })).toEqual({});
  expect(await sessionVerify()).toMatchObject({ code: 0, report: { ok: true, legacySeals: 0, sealDowngradeChecked: false } });
  expect(await sessionVerify("--require-seal-check")).toMatchObject({ code: 3,
    report: { ok: false, status: "seal-check-unavailable", legacySeals: 0, sealDowngradeChecked: false } });
});

it("requires a legacy seal's authenticated position for strict SQLite verification", async () => {
  const writer = openSessionEventStore(workspace, "sqlite");
  try { writer.startSession(startFixture("historical-empty")); }
  finally { writer.close(); }
  finishWithLegacyFormat("sqlite", "historical-empty", sha256Hex("EMPTY_SESSION"));
  appendFixture("sqlite", "new-bound", true, true);
  const reader = openSessionEventStore(workspace, "sqlite", { readOnly: true });
  try {
    expect(verifyLiveSessionSeal(reader.readSessionRecord("historical-empty")!, undefined,
      [getPublicKeyPem(workspace, "monitor")], { workspace, backend: "sqlite" })).toBe(true);
  } finally { reader.close(); }
  expect(await sessionVerify()).toMatchObject({ code: 0, report: { ok: true, legacySeals: 1, sealDowngradeChecked: true } });
  expect(await sessionVerify("--require-seal-check")).toMatchObject({ code: 3, report: { ok: false, status: "seal-check-unavailable" } });
});

it("authenticates a signed quarantine record with a future reason and ignores only its disposition", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  const { workspaceDigest } = quarantineJournalIdentity(workspace, "sqlite");
  const body = { schema: "amc.session-orphan-disposition/v1", workspace: workspaceDigest, backend: "sqlite", sequence: 1,
    sessionId: "future-subject", action: "quarantine", reasonCode: "future-fixture-reason", reason: "fixture preview",
    snapshotDigest: sha256Hex("fixture snapshot"), at: Date.now(), actor: { user: "fixture", host: "fixture", how: "terminal-no-sign-in" } };
  const signed = await prepareFileSignatureWithAuditor(workspace, "session-orphan-disposition", Buffer.from(canonicalize(body)), "REPAIR_RECEIPT");
  const sessionId = quarantineJournalSessionId(1);
  const ledger = openLedger(workspace);
  try {
    ledger.startSession(startFixture(sessionId));
    ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit", meta: {
      auditType: SESSION_QUARANTINE_AUDIT, agentId: "@workspace", sequence: 1, disposition: body, ownerSignature: signed.signatureBytes
    } });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
  const journal = readSessionQuarantineJournal(workspace, "sqlite");
  expect(journal.head).toBe(sha256Hex(canonicalize(body)));
  expect(journal.latest.size).toBe(0);
  const warning = "A signed quarantine record uses a reason this release does not recognize. Its disposition was ignored.";
  expect(journal.warnings).toEqual([warning]);
  expect(verifyWorkspace().report).toMatchObject({ ok: true, errors: [], sessions: { orphanWarnings: [warning] } });
});

it("refuses a new SQLite session when an interrupted lifecycle has a partial seal", () => {
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  const sessionId = "incomplete-seal-fixture";
  const service = new SessionService(workspace);
  try { service.open({ sessionId, agentId: "default", harnessVersion: "fixture",
    compositionDigest: sha256Hex("fixture composition"), policyDigest: sha256Hex("fixture policy") }); }
  finally { service.disposeWithoutClosing(); }
  expect(verifyNativeSessionStart(workspace).chain.ok).toBe(true);
  const db = new Database(join(workspace, ".amc/evidence.sqlite"));
  try {
    expect(db.prepare("UPDATE sessions SET ended_ts = ? WHERE session_id = ?").run(Date.now(), sessionId).changes).toBe(1);
  } finally { db.close(); }
  expect(verifyNativeSessionStart(workspace).chain).toEqual({ ok: false, errors: [`Session ${sessionId} missing seal`] });
});

it("does not issue portable evidence on the strength of an unconfirmed legacy seal", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  const { exportPortableSession } = await import("../src/attest/portableSession.js");
  finishWithLegacyFormat("sqlite", "old-closure", appendFixture("sqlite", "old-closure"));
  const { report, trust } = verifyWorkspace();
  const pin = sha256Hex(getPublicKeyPem(workspace, "monitor"));
  expect(report).toMatchObject({ ok: true, legacySeals: 1, sealDowngradeChecked: false });
  expect(() => exportPortableSession(workspace, "old-closure", pin, trust)).toThrow(/seal/i);
  appendFixture("sqlite", "bound-closure", true, true);
  expect(exportPortableSession(workspace, "bound-closure", pin, trust)).toMatchObject({ eventCount: 1 });
});
