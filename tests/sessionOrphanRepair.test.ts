import { appendFileSync, copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trustFromFlags, verifyAllExit } from "../src/cli-trust-flags.js";
import { verifyAll } from "../src/verify/verifyAll.js";
import { getPublicKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { getSigningKey } from "../src/keys/signingKeys.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import { setMode } from "../src/mode/mode.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { buildSessionOpenMeta } from "../src/session/sessionOpenMeta.js";
import { startNativeSessionService } from "../src/session/nativeSessionService.js";
import { SessionService } from "../src/session/sessionService.js";
import { SESSION_GENESIS } from "../src/session/sessionTypes.js";
import { decodeSessionSeal } from "../src/trust/sessionSealFormat.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { prepareFileSignatureWithAuditor } from "../src/org/orgSigner.js";
import { loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { quarantineJournalIdentity, quarantineJournalSessionId, readSessionQuarantineJournal, SESSION_QUARANTINE_AUDIT } from "../src/session/sessionQuarantineJournal.js";
import { publishSessionQuarantine } from "../src/session/sessionOrphanRepair.js";
import { readBoundedSubjectEvidence, SubjectHistoryRefused } from "../src/session/subjectSearchHistory.js";
import { cli, inject, inTwoCommits, nativeEnvelope, openInput, orphan, orphanListCommand, orphanNotice, output, run, stages, stored, type Backend, type Stage } from "./helpers/sessionOrphanCliFixtures.js";

const TYPED = { ask: async () => "synthetic-orphan-repair-fixture" };
// HP-56 review F2: the hidden passphrase prompt of quarantine/unquarantine, answered as typed (see typedPassphrase).
vi.mock("../src/vault/vaultCli.js", async importOriginal => ({ ...await importOriginal<object>(),
  promptPassphrase: vi.fn(async () => (await import("./helpers/sessionOrphanCliFixtures.js")).typedPassphrase.value) }));

const neverEligible = ["bad-signature", "global-chain-gap", "session-chain-gap", "bad-seal", "wrong-identity", "nonzero-opening"] as const;
type NeverEligible = typeof neverEligible[number] | "torn-log";
const cwd = process.cwd();
const originalTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
let workspace: string;
let alternateHome: string | undefined;

beforeEach(() => {
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-orphan-repair-fixture");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-orphan-repair-")));
  process.chdir(workspace);
});
afterEach(() => {
  process.chdir(cwd);
  lockVault(workspace);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (originalTTY === undefined) Reflect.deleteProperty(process.stdin, "isTTY");
  else Object.defineProperty(process.stdin, "isTTY", originalTTY);
  rmSync(workspace, { force: true, recursive: true });
  if (alternateHome) rmSync(alternateHome, { force: true, recursive: true });
  alternateHome = undefined;
});

function initializeWorkspace(witnessing?: false): void {
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing });
}

/** Mutations below emulate offline storage damage to this test's throwaway workspace only. */
function sqliteStatement(database: string, trigger: string, query: string, ...parameters: (string | number)[]) {
  const db = new Database(join(workspace, ".amc", database));
  try {
    db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
    expect(db.prepare(query).run(...parameters).changes).toBe(1);
  } finally { db.close(); }
}

function editJsonl(file: "events.jsonl" | "sessions.jsonl", edit: (row: Record<string, unknown>) => Record<string, unknown> | null) {
  const path = join(workspace, ".amc", "jsonl", file);
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  writeFileSync(path, `${lines.flatMap(line => {
    const row = JSON.parse(line) as Record<string, unknown>;
    const updated = edit(row);
    return updated === null ? [] : [updated === row ? line : JSON.stringify(updated)];
  }).join("\n")}\n`);
}

function damageSignedRow(backend: Backend, row: EvidenceEvent, operation: "delete" | "signature") {
  if (backend === "sqlite") {
    if (operation === "delete") sqliteStatement("evidence.sqlite", "no_delete_evidence", "DELETE FROM evidence_events WHERE id = ?", row.id);
    else sqliteStatement("evidence.sqlite", "protect_evidence_immutable", "UPDATE evidence_events SET writer_sig = ? WHERE id = ?", "damaged-signature", row.id);
  } else {
    editJsonl("events.jsonl", value => value.id !== row.id ? value : operation === "delete" ? null : { ...value, writer_sig: "damaged-signature" });
  }
}

function injectIneligible(backend: Backend, kind: NeverEligible): void {
  if (kind === "torn-log") {
    appendFileSync(join(workspace, ".amc/jsonl/events.jsonl"), '{"torn":');
    return;
  }
  const store = openSessionEventStore(workspace, backend);
  const service = new SessionService(workspace, store);
  try {
    if (kind === "wrong-identity") {
      // Past the seal cutover mark a SQLite generic start goes through a fresh fenced starter store, so the wrong
      // identity is injected on the adapter's prototype, where that starter's call also lands.
      const proto = Object.getPrototypeOf(store) as typeof store;
      const real = proto.startSession;
      vi.spyOn(proto, "startSession").mockImplementationOnce(function (this: typeof store, params) {
        return real.call(this, { ...params, binaryPath: "wrong-agent" });
      });
      service.open(openInput());
      return;
    }
    if (kind === "session-chain-gap" || kind === "nonzero-opening") {
      store.startSession({ sessionId: orphan, runtime: "amc", binaryPath: "default", binarySha256: openInput().compositionDigest });
      const opening = store.appendSessionEvent({ sessionId: orphan, runtime: "amc", eventType: "session/open", meta: {
        ...buildSessionOpenMeta(openInput()), amcSession: nativeEnvelope(kind === "nonzero-opening" ? 1 : 0, SESSION_GENESIS, null),
      } });
      if (kind === "session-chain-gap") store.appendSessionEvent({ sessionId: orphan, runtime: "amc", eventType: "turn/start", meta: {
        turn: 1, trigger: "user", amcSession: nativeEnvelope(2, opening.eventHash, 1),
      } });
      return;
    }
    store.startSession({ sessionId: orphan, runtime: "unknown", binaryPath: "fixture", binarySha256: openInput().compositionDigest });
    for (const seq of [0, 1]) store.appendSessionEvent({ sessionId: orphan, runtime: "unknown", eventType: "audit", meta: { seq } });
    store.sealSession(orphan);
  } finally { service.disposeWithoutClosing(); }
  if (kind === "bad-seal") {
    if (backend === "sqlite") sqliteStatement("evidence.sqlite", "protect_sessions_sealed_immutable",
      "UPDATE sessions SET session_seal_sig = ? WHERE session_id = ?", "damaged-seal", orphan);
    else editJsonl("sessions.jsonl", value => value.session_id === orphan && value.op === "seal" ? { ...value, session_seal_sig: "damaged-seal" } : value);
    return;
  }
  damageSignedRow(backend, stored(backend, orphan).rows[0]!, kind === "global-chain-gap" ? "delete" : "signature");
}

function verify(id: string, ...flags: string[]) {
  return cli("agent-loop", "verify", id, "--expect-monitor", sha256Hex(getPublicKeyPem(workspace, "monitor")), ...flags);
}

function verifyWorkspace(...flags: string[]) {
  return cli("session", "verify", "--expect-monitor", sha256Hex(getPublicKeyPem(workspace, "monitor")), ...flags);
}

function operator(tty = true) {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: tty });
}

const directions = {
  "record-only": /start record.*no signed (?:rows|events)|start record.*without.*signed/i,
  "rows-only": /(?:start|lifecycle) record.*missing|missing.*(?:start|lifecycle) record/i,
  "missing-opening": /signed session\/open|signed opening/i,
  "close-without-seal": /clos(?:ed|ing|e).*seal|seal.*missing/i,
} satisfies Record<Stage, RegExp>;

async function start(backend: Backend): Promise<string> {
  vi.stubEnv("AMC_SESSION_STORE", backend);
  const result = await run("Start the intact session.", "--keep-open");
  expect(result.status, output(result)).toBe(0);
  return (JSON.parse(result.out) as { sessionId: string }).sessionId;
}

async function inspectIntact(backend: Backend, id: string, suffix: string) {
  const file = join(workspace, `intact-${suffix}.html`);
  const exported = await cli("session", "export", id, "--out", file);
  expect(exported.status, output(exported)).toBe(0);
  expect(existsSync(file)).toBe(true);
  expect(output(exported)).toMatch(orphanNotice);
  expect(output(exported)).toMatch(orphanListCommand);
  const continued = await run("Continue the intact session.", "--continue", "--keep-open");
  expect(continued.status, output(continued)).toBe(0);
  expect(continued.err).toMatch(orphanNotice);
  expect(continued.err).toMatch(orphanListCommand);
  expect(JSON.parse(continued.out)).toMatchObject({ sessionId: id });
  expect(stored(backend, id).rows.some(row => row.event_type === "session/resume")).toBe(true);
}

async function expectFreshStartNotice(backend: Backend, existing: string) {
  const fresh = await run("Start a separate native session.", "--keep-open");
  expect(fresh.status, output(fresh)).toBe(0);
  expect(fresh.err).toMatch(orphanNotice);
  expect(fresh.err).toMatch(orphanListCommand);
  const report = JSON.parse(fresh.out) as { sessionId: string; orphanSessions: unknown };
  expect(report).toMatchObject({ orphanSessions: { count: 1, sessionIds: [orphan] } });
  expect(report.sessionId).not.toBe(existing);
  expect(stored(backend, report.sessionId).rows[0]?.event_type).toBe("session/open");
}

describe.each(["sqlite", "jsonl"] as const)("%s new native session admission", backend => {
  beforeEach(() => initializeWorkspace());

  it.each(stages)("starts a new native session alongside an eligible %s", async stage => {
    const intact = await start(backend);
    inject(backend, stage);
    const before = stored(backend, orphan);
    await expectFreshStartNotice(backend, intact);
    expect(stored(backend, orphan)).toEqual(before);
    expect((await verifyWorkspace()).status).toBe(1);
  });

  it("refuses a new native session when a signature is invalid", async () => {
    const intact = await start(backend);
    const before = stored(backend, intact);
    injectIneligible(backend, "bad-signature");
    const sessionId = "refused-native-start";
    expect(() => startNativeSessionService(workspace, { ...openInput(), sessionId })).toThrow(/failed (?:native signature or chain verification|authentication)/);
    expect(stored(backend, sessionId)).toEqual({ rows: [], lifecycle: null });
    const refused = await run("Do not run on unverified history.", "--keep-open");
    expect(refused.status, output(refused)).toBe(1);
    expect(stored(backend, intact)).toEqual(before);
  });
});

describe.each(["sqlite", "jsonl"] as const)("%s damaged target verification", backend => {
  beforeEach(() => initializeWorkspace());

  it.each(stages)("agent-loop verify fails for a damaged target (%s)", async stage => {
    vi.stubEnv("AMC_SESSION_STORE", backend);
    inject(backend, stage);
    const result = await verify(orphan);
    expect(result.status, result.out).toBe(1);
    expect(result.out).toContain("NOT VERIFIED");
    expect(result.out).toContain(orphan);
  });
});

describe.each(["sqlite", "jsonl"] as const)("%s orphan isolation", backend => {
  beforeEach(() => initializeWorkspace());

  it.each(stages)("isolates %s before and after owner acknowledgement", async stage => {
    const intact = await start(backend);
    inject(backend, stage);
    const originalOrphan = stored(backend, orphan);

    const listing = await cli("sessions", "list", "--full");
    expect(listing.status, output(listing)).toBe(0);
    expect(listing.out).toContain(intact);
    expect(listing.out.split("\n").find(line => line.includes(orphan))).toMatch(directions[stage]);
    const detail = await cli("session", "show", intact, "--json");
    expect(detail.status, output(detail)).toBe(0);
    expect(JSON.parse(detail.out)).toMatchObject({ sessionId: intact });
    const listed = await cli("session", "verify", "--orphans", "--json");
    expect(listed.status, output(listed)).toBe(0);
    expect(JSON.parse(listed.out)).toMatchObject({ findings: [{ sessionId: orphan, reason: expect.stringMatching(directions[stage]),
      snapshotDigest: expect.stringMatching(/^[0-9a-f]{64}$/) }] });
    expect((await verifyWorkspace()).status).toBe(1);
    expect((await verify(intact)).status).toBe(1);
    expect((await verify(orphan)).status).toBe(1);
    await inspectIntact(backend, intact, "before");

    operator();
    const quarantine = await cli("session", "verify", "--quarantine", orphan, "--json");
    expect(quarantine.status, output(quarantine)).toBe(0);
    expect(JSON.parse(quarantine.out)).toMatchObject({ ok: true, sessionId: orphan, action: "quarantine" });
    expect(stored(backend, orphan)).toEqual(originalOrphan);
    const after = await verifyWorkspace();
    expect(after.status, output(after)).toBe(3);
    expect(after.out).toMatch(/quarantined/i);
    expect(after.out).toContain(orphan);
    expect((await verify(intact)).status).toBe(3);
    const selected = await verify(orphan, "--accept-quarantined", "--accept-unanchored-quarantine");
    expect(selected.status, output(selected)).toBe(1);
    expect(output(selected)).toMatch(/quarantined/i);
    const listedAfter = await cli("sessions", "list");
    expect(listedAfter.out.split("\n").find(line => line.includes(orphan))).toMatch(/quarantined/i);
    await inspectIntact(backend, intact, "after");
    expect(stored(backend, orphan)).toEqual(originalOrphan);

    const undone = await cli("session", "verify", "--unquarantine", orphan);
    expect(undone.status, output(undone)).toBe(0);
    const restored = await verifyWorkspace();
    expect(restored.status, output(restored)).toBe(1);
    const pending = await cli("session", "verify", "--orphans", "--json");
    expect(JSON.parse(pending.out)).toMatchObject({ findings: [{ sessionId: orphan, disposition: "unresolved" }] });
    expect(stored(backend, orphan)).toEqual(originalOrphan);
  });

  it.each(backend === "jsonl" ? [...neverEligible, "torn-log"] as const : neverEligible)("refuses isolation and quarantine for %s", async kind => {
    const intact = await start(backend);
    const intactBefore = stored(backend, intact);
    injectIneligible(backend, kind);
    operator();
    const file = join(workspace, "must-not-export.html");
    const exported = await cli("session", "export", intact, "--out", file);
    expect(exported.status, output(exported)).toBe(1);
    expect(existsSync(file)).toBe(false);
    const continued = await run("This must not run.", "--continue", "--keep-open");
    expect(continued.status, output(continued)).toBe(1);
    const quarantine = await cli("session", "verify", "--quarantine", orphan);
    expect(quarantine.status, output(quarantine)).toBe(1);
    expect((await verifyWorkspace()).status).toBe(1);
    if (kind !== "torn-log") expect(stored(backend, intact)).toEqual(intactBefore);
  });

  it("only allows a person at a terminal to quarantine an eligible orphan", async () => {
    const intact = await start(backend);
    inject(backend, "record-only");
    operator();
    const healthy = await cli("session", "verify", "--quarantine", intact);
    expect(healthy.status, output(healthy)).toBe(1);
    expect(output(healthy)).toMatch(/structural orphan|is not an orphan|eligible/i);
    vi.stubEnv("AMC_EVALUATED_AGENT", "fixture-agent");
    const marked = await cli("session", "verify", "--quarantine", orphan);
    expect(marked.status, output(marked)).toBe(1);
    expect(output(marked)).toContain("AMC_EVALUATED_AGENT");
    vi.stubEnv("AMC_EVALUATED_AGENT", undefined);
    setMode(workspace, "agent");
    const agentMode = await cli("session", "verify", "--quarantine", orphan);
    expect(agentMode.status, output(agentMode)).toBe(1);
    expect(output(agentMode)).toMatch(/agent mode/i);
    setMode(workspace, "owner");
    operator(false);
    const headless = await cli("session", "verify", "--quarantine", orphan);
    expect(headless.status, output(headless)).toBe(1);
    expect(output(headless)).toMatch(/terminal/i);
    expect((await verifyWorkspace()).status).toBe(1);
  });

  it("restores refusal when the quarantined orphan changes without changing its reason", async () => {
    const intact = await start(backend);
    inject(backend, "record-only");
    operator();
    const quarantine = await cli("session", "verify", "--quarantine", orphan);
    expect(quarantine.status, output(quarantine)).toBe(0);
    const lifecycle = stored(backend, orphan).lifecycle!;
    const earlier = lifecycle.started_ts - 1;
    if (backend === "sqlite") sqliteStatement("evidence.sqlite", "protect_sessions_core_immutable", "UPDATE sessions SET started_ts = ? WHERE session_id = ?", earlier, orphan);
    else editJsonl("sessions.jsonl", value => value.session_id === orphan && value.op === "start" ? { ...value, started_ts: earlier } : value);
    const listed = await cli("session", "verify", "--orphans", "--json");
    expect(listed.status, output(listed)).toBe(0);
    expect(JSON.parse(listed.out)).toMatchObject({ findings: [{ sessionId: orphan, disposition: "changed" }] });
    const verification = await verifyWorkspace();
    expect(verification.status, output(verification)).toBe(1);
    expect(output(verification)).toMatch(/changed|no longer match/i);
    await inspectIntact(backend, intact, "after-damage-changed");
  });
});

async function acknowledge(id = orphan) {
  operator();
  const result = await cli("session", "verify", "--quarantine", id);
  expect(result.status, output(result)).toBe(0);
}

function opsFile(root = workspace) {
  return join(root, ".amc", "evidence.sqlite");
}

function closeOpsPool(root = workspace) {
  closeSqlitePool(`ledger:${root}:${opsFile(root)}`);
}

describe.each(["sqlite", "jsonl"] as const)("%s signed lifecycle dispositions", backend => {
  beforeEach(() => initializeWorkspace());

  it("requires an explicit exit override and reports quarantine even when accepted", async () => {
    const intact = await start(backend);
    inject(backend, "record-only");
    await acknowledge();
    const expected = { ok: false, status: "verified-with-quarantine", quarantinedSessions: [orphan], rollbackChecked: true };
    for (const command of [verifyWorkspace, (...flags: string[]) => verify(intact, ...flags)]) {
      const defaultRun = await command("--json");
      expect(defaultRun.status, output(defaultRun)).toBe(3);
      expect(JSON.parse(defaultRun.out)).toMatchObject(expected);
      const acknowledged = await command("--json", "--accept-quarantined");
      expect(acknowledged.status, output(acknowledged)).toBe(0);
      expect(JSON.parse(acknowledged.out)).toMatchObject(expected);
    }
  });

  it("of two quarantines signed at once, the second sees the journal changed and writes nothing", async () => {
    await start(backend);
    inject(backend, "rows-only");
    const writer = openSessionEventStore(workspace, backend);
    try { writer.appendSessionEvent({ sessionId: "second-orphan", runtime: "unknown", eventType: "audit", meta: {} }); } finally { writer.close(); }
    operator();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined); // typed at the prompt instead (HP-56 review F2)
    const results = await Promise.allSettled([publishSessionQuarantine(workspace, orphan, "quarantine", {}, TYPED), publishSessionQuarantine(workspace, "second-orphan", "quarantine", {}, TYPED)]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect((results[1] as PromiseRejectedResult).reason).toEqual(new Error("The session evidence or the quarantine journal changed. Review the current findings and try again."));
    expect(readSessionQuarantineJournal(workspace, backend).sequence).toBe(1);
    await expect(publishSessionQuarantine(workspace, orphan, "quarantine", {}, TYPED)).rejects.toThrow("This session is already quarantined.");
    await expect(publishSessionQuarantine(workspace, "second-orphan", "unquarantine", {}, TYPED)).rejects.toThrow("This session has no active quarantine to undo.");
    await expect(publishSessionQuarantine(workspace, "not-an-orphan", "quarantine", {}, TYPED)).rejects.toThrow("This session is not an eligible orphan.");
  });

  it("a quarantined orphan never blocks an exact read of an intact session; a damaged journal makes every read refuse again", async () => {
    const intact = await start(backend);
    inject(backend, "rows-only");
    await acknowledge();
    expect(loadSessionEventHistory({ workspace }).verification.quarantinedSessions).toEqual([orphan]);
    expect(loadSessionEventHistory({ workspace, sessionId: intact }).sessionId).toBe(intact);
    expect(new Set(readBoundedSubjectEvidence(workspace).rows.map(row => row.session_id)).has(intact)).toBe(true);
    // A second journal entry whose owner signature covers other bytes: the row itself is validly signed by the ledger writer.
    const { workspaceDigest } = quarantineJournalIdentity(workspace, backend);
    const body = { schema: "amc.session-orphan-disposition/v1", workspace: workspaceDigest, backend, sequence: 2, sessionId: orphan,
      action: "unquarantine", reasonCode: "rows-without-start", reason: "forged", snapshotDigest: sha256Hex("x"), at: Date.now(),
      actor: { user: "agent", host: "agent", how: "terminal-no-sign-in" } };
    const other = await prepareFileSignatureWithAuditor(workspace, "session-orphan-disposition", Buffer.from("other bytes"), "REPAIR_RECEIPT");
    const ledger = openLedger(workspace);
    try {
      ledger.startSession({ sessionId: quarantineJournalSessionId(2), runtime: "unknown", binaryPath: "x", binarySha256: sha256Hex("x") });
      ledger.appendEvidenceDetailed({ sessionId: quarantineJournalSessionId(2), runtime: "unknown", eventType: "audit", meta: {
        auditType: SESSION_QUARANTINE_AUDIT, agentId: "@workspace", sequence: 2, disposition: body, ownerSignature: other.signatureBytes } });
      ledger.sealSession(quarantineJournalSessionId(2));
    } finally { ledger.close(); }
    // Every quarantine record is then ignored, so the orphan is unresolved again and the workspace read refuses on it.
    expect(() => loadSessionEventHistory({ workspace })).toThrow(expect.objectContaining({ code: "MISSING",
      reason: "its lifecycle start record is missing although signed events remain" }));
    expect(() => readBoundedSubjectEvidence(workspace)).toThrow(SubjectHistoryRefused);
    // With the acknowledgement ignored, the orphan is unacknowledged again, and an exact read refuses as it did before it.
    expect(() => loadSessionEventHistory({ workspace, sessionId: intact })).toThrow(expect.objectContaining({ code: "MISSING" }));
  });

  it.each(stages)("refuses a quarantined %s in the shared subject verdict", async stage => {
    await start(backend);
    inject(backend, stage);
    await acknowledge();
    const shared = verifyLedgerIntegrity(workspace, { sessionQuarantine: true, targetSessionId: orphan });
    expect(shared.chain.ok).toBe(false);
    expect(shared.chain.errors).toContainEqual(expect.stringContaining(`Session ${orphan} is quarantined`));
  });

  it("includes acknowledged damage in the full workspace report", async () => {
    await start(backend);
    inject(backend, "record-only");
    await acknowledge();
    const trust = trustFromFlags({ expectMonitor: sha256Hex(getPublicKeyPem(workspace, "monitor")) }, ["ledger-row"]);
    const report = await verifyAll({ workspace, trust, sessionQuarantine: true });
    const check = report.checks.find(row => row.id === "ledger-hash-chain");
    expect(check).toMatchObject({ status: "WARN", details: expect.arrayContaining([expect.stringContaining("1 session remains quarantined")]) });
    expect(report, report.skippedCritical.join(", ")).toMatchObject({ ok: false, status: "verified-with-quarantine", quarantinedSessions: [orphan], rollbackChecked: true });
    const exit = vi.spyOn(process, "exit").mockImplementation((code => { throw new Error(`exit ${code}`); }) as typeof process.exit);
    try {
      expect(() => verifyAllExit(report, trust)).toThrow("exit 3");
      expect(() => verifyAllExit(report, trust, { acceptQuarantined: true })).not.toThrow();
    } finally { exit.mockRestore(); }
  });

  it("detects rollback past the owner's signed reversal", async () => {
    await start(backend);
    inject(backend, "record-only");
    await acknowledge();
    const snapshot = join(workspace, "before-reversal.sqlite");
    const db = new Database(opsFile(), { readonly: true });
    try { await db.backup(snapshot); } finally { db.close(); }
    const reverse = await cli("session", "verify", "--unquarantine", orphan);
    expect(reverse.status, output(reverse)).toBe(0);
    closeOpsPool();
    copyFileSync(snapshot, opsFile());
    const checked = await verifyWorkspace();
    expect(checked.status, output(checked)).toBe(1);
    expect(output(checked)).toContain("older than or differs from the head this machine recorded");

    alternateHome = mkdtempSync(join(tmpdir(), "amc-orphan-fresh-home-"));
    vi.stubEnv("AMC_HOME", alternateHome);
    const unanchored = { ok: false, status: "verified-with-quarantine", quarantinedSessions: [orphan], rollbackChecked: false };
    const refused = await verifyWorkspace("--json", "--accept-quarantined");
    expect(refused.status, output(refused)).toBe(3);
    expect(JSON.parse(refused.out)).toMatchObject(unanchored);
    const secondFlagAlone = await verifyWorkspace("--accept-unanchored-quarantine");
    expect(secondFlagAlone.status, output(secondFlagAlone)).toBe(3);
    expect(output(secondFlagAlone)).toContain("Rollback of a later reversal cannot be checked on this machine");
    const accepted = await verifyWorkspace("--json", "--accept-quarantined", "--accept-unanchored-quarantine");
    expect(accepted.status, output(accepted)).toBe(0);
    expect(JSON.parse(accepted.out)).toMatchObject(unanchored);
    const strict = await verifyWorkspace("--json", "--accept-quarantined", "--accept-unanchored-quarantine", "--require-seal-check");
    expect(strict.status, output(strict)).toBe(3);
    expect(JSON.parse(strict.out)).toMatchObject({ ...unanchored, status: "seal-check-unavailable", sealDowngradeChecked: false });
  });

  it("refuses a disposition copied from a different workspace", async () => {
    await start(backend);
    inject(backend, "record-only");
    await acknowledge();
    closeOpsPool();
    const original = workspace;
    const copy = realpathSync(mkdtempSync(join(tmpdir(), "amc-orphan-copy-")));
    try {
      cpSync(original, copy, { recursive: true });
      process.chdir(copy);
      workspace = copy;
      const checked = await verifyWorkspace();
      expect(checked.status, output(checked)).toBe(1);
      expect(output(checked)).toContain("Quarantine records were ignored");
    } finally {
      process.chdir(original);
      workspace = original;
      rmSync(copy, { force: true, recursive: true });
    }
  });

  it("ignores an owner receipt edited to name a different session", async () => {
    const intact = await start(backend);
    inject(backend, "record-only");
    await acknowledge();
    const ledger = openLedger(workspace);
    const auditSessionId = "session-orphan-disposition-0000000000000002";
    try {
      const previous = ledger.getAllEvents().find(row => row.session_id === "session-orphan-disposition-0000000000000001")!;
      const original = JSON.parse(previous.meta_json) as { disposition: Record<string, unknown>; sequence: number };
      ledger.startSession({ sessionId: auditSessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
      ledger.appendEvidenceDetailed({ sessionId: auditSessionId, runtime: "unknown", eventType: "audit", meta: {
        ...original, sequence: 2, disposition: { ...original.disposition, sequence: 2, sessionId: intact }
      } });
      ledger.sealSession(auditSessionId);
    } finally { ledger.close(); }
    const checked = await verifyWorkspace();
    expect(checked.status, output(checked)).toBe(1);
    expect(output(checked)).toContain("Quarantine records were ignored");
  });
});

it("lists a start-only JSONL orphan before any native event exists", async () => {
  initializeWorkspace();
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  inject("jsonl", "record-only");
  const result = await cli("session", "verify", "--orphans", "--json");
  expect(result.status, output(result)).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ findings: [{ sessionId: orphan, reasonCode: "empty-start" }] });
});

const legacyEmpty = "legacy-empty-session";
const newEmpty = "new-empty-session";
const legacyEmptyAcknowledgment = "AMC cannot tell an always-empty session from one whose rows were deleted before this version.";
const legacyParams = { runtime: "unknown" as const, binaryPath: "legacy-fixture", binarySha256: sha256Hex("legacy-fixture") };

/** A synthetic old writer in this test's throwaway workspace. Each signature is generated in place. */
function writeLegacySealFixture(backend: Backend, sessionId: string, digest: string, validSignature = true): void {
  const key = getSigningKey(workspace, "ledger-row");
  const signature = signHexDigest(validSignature ? digest : sha256Hex("unrelated fixture digest"), key);
  const endedTs = Date.now();
  if (backend === "sqlite") {
    const db = new Database(opsFile());
    try {
      expect(db.prepare("UPDATE sessions SET ended_ts = ?, session_final_event_hash = ?, session_seal_sig = ? WHERE session_id = ?")
        .run(endedTs, digest, signature, sessionId).changes).toBe(1);
    } finally { db.close(); }
  } else {
    const seal = { op: "seal", session_id: sessionId, ended_ts: endedTs, session_final_event_hash: digest, session_seal_sig: signature };
    appendFileSync(join(workspace, ".amc", "jsonl", "sessions.jsonl"), `${JSON.stringify(seal)}\n`);
  }
}

function writeLegacyEmptyFixture(backend: Backend, sessionId: string, validSignature = true): void {
  vi.stubEnv("AMC_SESSION_STORE", backend);
  const store = openSessionEventStore(workspace, backend);
  try { store.startSession({ ...legacyParams, sessionId }); } finally { store.close(); }
  writeLegacySealFixture(backend, sessionId, sha256Hex("EMPTY_SESSION"), validSignature);
}

function writeNewEmptyFixture(backend: Backend): void {
  vi.stubEnv("AMC_SESSION_STORE", backend);
  const store = openSessionEventStore(workspace, backend);
  try {
    store.startSession({ ...legacyParams, sessionId: newEmpty });
    const seal = store.sealSession(newEmpty);
    expect.soft(decodeSessionSeal(seal.sealSig)?.version).toBe(2);
  } finally { store.close(); }
}

describe("seal-format upgrade", () => {
  // Model pre-upgrade stores without current writers sealing configuration witnesses at creation.
  beforeEach(() => initializeWorkspace(false));

  it.each([false, true])("starts a new native session next to legacy-empty JSONL with quarantine %s", async quarantined => {
    const intact = await start("jsonl");
    writeLegacyEmptyFixture("jsonl", orphan);
    if (quarantined) await acknowledge();
    const before = stored("jsonl", orphan);
    await expectFreshStartNotice("jsonl", intact);
    expect(stored("jsonl", orphan)).toEqual(before);
  });

  it.each(["sqlite", "jsonl"] as const)("reads and continues unchecked mixed history in %s", async backend => {
    const intact = await start(backend);
    const old = "older-fixture";
    const store = openSessionEventStore(workspace, backend);
    let tail: string;
    try {
      store.startSession({ ...legacyParams, sessionId: old });
      tail = store.appendSessionEvent({ sessionId: old, runtime: "unknown", eventType: "audit", meta: {} }).eventHash;
    } finally { store.close(); }
    writeLegacySealFixture(backend, old, tail);
    writeNewEmptyFixture(backend);
    alternateHome = mkdtempSync(join(tmpdir(), "amc-unchecked-history-"));
    vi.stubEnv("AMC_HOME", alternateHome);
    const verification = await verifyWorkspace("--json");
    expect(verification.status, output(verification)).toBe(0);
    expect(JSON.parse(verification.out)).toMatchObject({ ok: true, legacySeals: 1, sealDowngradeChecked: false });

    const show = await cli("session", "show", intact, "--json");
    expect.soft(show.status, output(show)).toBe(0);
    const file = join(workspace, "unchecked-intact.html");
    const exported = await cli("session", "export", intact, "--out", file);
    expect.soft(exported.status, output(exported)).toBe(0);
    expect.soft(existsSync(file)).toBe(true);
    const continued = await run("Continue intact unchecked history.", "--continue", "--keep-open", "--trust-workspace");
    expect(continued.status, output(continued)).toBe(0);
    expect(JSON.parse(continued.out)).toMatchObject({ sessionId: intact });
  });

  it("reports unavailable update evidence for a verified session", async () => {
    writeNewEmptyFixture("sqlite");
    const evidence = await import("../src/lifecycle/updatePolicyEvidence.js");
    vi.spyOn(evidence, "verifiedUpdatePolicyRows").mockRejectedValueOnce(new Error("fixture unavailable"));
    const result = await verify(newEmpty, "--json");
    expect(result.status, output(result)).toBe(0);
    expect(result.err).toContain("Update decisions could not be independently verified.");
    expect(JSON.parse(result.out)).toMatchObject({ ok: true, sealDowngradeChecked: true });
  });

  it.each(["sqlite", "jsonl"] as const)("opens, verifies, exports, and continues legacy history in %s", async backend => {
    vi.stubEnv("AMC_SESSION_STORE", backend);
    const sealed = "legacy-sealed-native-session";
    const store = openSessionEventStore(workspace, backend);
    const service = new SessionService(workspace, store);
    try {
      inTwoCommits(store);
      vi.spyOn(store, "sealSession").mockImplementationOnce(sessionId => {
        const tail = store.readSessionEvents(sessionId).at(-1)!.event_hash;
        writeLegacySealFixture(backend, sessionId, tail);
        const record = store.readSessionRecord(sessionId)!;
        return { sessionId, finalEventHash: tail, sealSig: record.session_seal_sig!, endedTs: record.ended_ts! };
      });
      service.open({ ...openInput(), sessionId: sealed });
      service.close({ reason: "completed" });
    } finally { service.disposeWithoutClosing(); }

    expect(decodeSessionSeal(stored(backend, sealed).lifecycle?.session_seal_sig ?? "")?.version).toBe(1);
    const checked = await verify(sealed, "--json");
    expect(checked.status, output(checked)).toBe(0);
    expect(JSON.parse(checked.out)).toMatchObject({ ok: true, legacySeals: 1, sealDowngradeChecked: false });
    const strict = await verify(sealed, "--json", "--require-seal-check");
    expect(strict.status, output(strict)).toBe(3);
    expect(JSON.parse(strict.out)).toMatchObject({ ok: false, status: "seal-check-unavailable", legacySeals: 1, sealDowngradeChecked: false });
    const intact = await start(backend);
    const file = join(workspace, "legacy-sealed.json");
    const exported = await cli("session", "export", sealed, "--out", file);
    expect(exported.status, output(exported)).toBe(0);
    expect(existsSync(file)).toBe(true);

    const continued = await run("Continue the pre-upgrade ledger.", "--continue", "--keep-open");
    expect(continued.status, output(continued)).toBe(0);
    expect(JSON.parse(continued.out)).toMatchObject({ sessionId: intact });
    expect(stored(backend, intact).rows.some(row => row.event_type === "session/resume")).toBe(true);
  });

  it.each(["sqlite", "jsonl"] as const)("verifies a new rowless seal in %s", async backend => {
    writeNewEmptyFixture(backend);
    expect(stored(backend, newEmpty).rows).toEqual([]);
    const result = await verifyWorkspace("--json");
    expect(result.status, output(result)).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ ok: true, chain: { ok: true }, sealDowngradeChecked: true });
    const selected = await verify(newEmpty);
    expect(selected.status, output(selected)).toBe(0);
    expect(selected.out).toMatch(/^session new-empty-session: VERIFIED$/m);
  });

  it.each(["sqlite", "jsonl"] as const)("refuses mismatched v2 signing inputs in %s", async backend => {
    vi.stubEnv("AMC_SESSION_STORE", backend);
    const writer = backend === "sqlite" ? openLedger(workspace) : openSessionEventStore(workspace, backend);
    const key = getSigningKey(workspace, "ledger-row");
    try {
      for (const sessionId of ["wrong-seal-identity", "empty-seal-with-events", "nonempty-seal-without-events"]) {
        writer.startSession({ ...legacyParams, sessionId });
        if (sessionId === "empty-seal-with-events") {
          const row = { sessionId, runtime: "unknown" as const, eventType: "audit" as const, meta: {} };
          if ("appendSessionEvent" in writer) writer.appendSessionEvent(row);
          else writer.appendEvidenceDetailed(row);
        }
        const signedId = sessionId === "wrong-seal-identity" ? "different-synthetic-identity" : sessionId;
        const signedTail = sessionId === "nonempty-seal-without-events" ? sha256Hex("independent fixture digest") : null;
        const fixtureSignature = signHexDigest(sha256Hex(JSON.stringify(["amc.session-seal", 2, signedId, signedTail])), key);
        // Simulate a signing input error at the ordinary writer boundary. All verifier code is real.
        const signer = vi.spyOn(writer as unknown as { signMonitorDigest(digest: string): string }, "signMonitorDigest");
        try {
          signer.mockReturnValueOnce(fixtureSignature);
          writer.sealSession(sessionId);
          expect(signer).toHaveBeenCalledOnce();
        } finally { signer.mockRestore(); }
      }
    } finally { writer.close(); }
    const result = await verifyWorkspace("--json");
    expect(result.status, output(result)).toBe(1);
    expect(JSON.parse(result.out)).toMatchObject({ ok: false, errors: [
      "Session wrong-seal-identity seal signature invalid",
      "Session empty-seal-with-events seal signature invalid",
      "Session nonempty-seal-without-events seal signature invalid"
    ] });
  });

  it("verifies a genuine legacy empty SQLite session with an intact global chain", async () => {
    writeLegacyEmptyFixture("sqlite", legacyEmpty);
    writeNewEmptyFixture("sqlite");
    expect(stored("sqlite", legacyEmpty).rows).toEqual([]);
    const result = await verifyWorkspace("--json");
    expect(result.status, output(result)).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ ok: true, chain: { ok: true } });
    const selected = await verify(legacyEmpty);
    expect(selected.status, output(selected)).toBe(0);
    expect(selected.out).toMatch(/^session legacy-empty-session: VERIFIED$/m);
  });

  it("refuses a legacy empty SQLite verdict when the global chain is incomplete", async () => {
    writeLegacyEmptyFixture("sqlite", legacyEmpty);
    const store = openSessionEventStore(workspace, "sqlite");
    const auditId = "chain-fixture";
    try {
      store.startSession({ ...legacyParams, sessionId: auditId });
      for (const seq of [0, 1]) store.appendSessionEvent({ sessionId: auditId, runtime: "unknown", eventType: "audit", meta: { seq } });
    } finally { store.close(); }
    const rows = stored("sqlite", auditId).rows;
    writeLegacySealFixture("sqlite", auditId, rows[1]!.event_hash);
    const before = await verify(legacyEmpty);
    expect(before.status, output(before)).toBe(0);
    damageSignedRow("sqlite", rows[0]!, "delete");
    const selected = await verify(legacyEmpty);
    expect(selected.status, output(selected)).toBe(1);
    expect(selected.out).toMatch(/^session legacy-empty-session: NOT VERIFIED$/m);
    expect(selected.out).toContain(`Event ${rows[1]!.id} previous hash mismatch`);
  });

  it.each(["sqlite", "jsonl"] as const)("reports a missing checkpoint and enforces it on request in %s", async backend => {
    vi.stubEnv("AMC_SESSION_STORE", backend);
    const oldId = "legacy-nonempty-session";
    const store = openSessionEventStore(workspace, backend);
    let tail: string;
    try {
      store.startSession({ ...legacyParams, sessionId: oldId });
      tail = store.appendSessionEvent({ sessionId: oldId, runtime: "unknown", eventType: "audit", meta: { syntheticFixture: true } }).eventHash;
    } finally { store.close(); }
    writeLegacySealFixture(backend, oldId, tail);
    const oldOnly = await verifyWorkspace("--json");
    expect(oldOnly.status, output(oldOnly)).toBe(0);
    expect.soft(JSON.parse(oldOnly.out)).toMatchObject({ ok: true, legacySeals: 1, sealDowngradeChecked: false });
    writeNewEmptyFixture(backend);
    const marked = await verifyWorkspace("--json");
    expect(marked.status, output(marked)).toBe(0);
    expect.soft(JSON.parse(marked.out)).toMatchObject({ ok: true, sealDowngradeChecked: true });

    const originalHome = process.env.AMC_HOME;
    alternateHome = mkdtempSync(join(tmpdir(), "amc-missing-seal-checkpoint-"));
    vi.stubEnv("AMC_HOME", alternateHome);
    const unchecked = await verifyWorkspace("--json");
    expect(unchecked.status, output(unchecked)).toBe(0);
    expect(JSON.parse(unchecked.out)).toMatchObject({ ok: true, legacySeals: 1, sealDowngradeChecked: false });
    const selected = await verify(oldId, "--json", "--require-seal-check");
    expect(selected.status, output(selected)).toBe(3);
    expect(JSON.parse(selected.out)).toMatchObject({ ok: false, status: "seal-check-unavailable", legacySeals: 1, sealDowngradeChecked: false });
    const human = await verifyWorkspace();
    expect(human.status, output(human)).toBe(0);
    expect(output(human)).toMatch(/old-format|legacy seal/i);

    vi.stubEnv("AMC_HOME", originalHome);
    const lateId = "legacy-format-after-cutover";
    const upgraded = openSessionEventStore(workspace, backend);
    let lateTail: string;
    try {
      upgraded.startSession({ ...legacyParams, sessionId: lateId });
      lateTail = upgraded.appendSessionEvent({ sessionId: lateId, runtime: "unknown", eventType: "audit",
        meta: { syntheticFixture: true } }).eventHash;
    } finally { upgraded.close(); }
    writeLegacySealFixture(backend, lateId, lateTail);
    const refused = await verifyWorkspace("--json");
    expect(refused.status, output(refused)).toBe(1);
    expect(JSON.parse(refused.out)).toMatchObject({ ok: false, sealDowngradeChecked: true,
      errors: [`Session ${lateId} has a legacy seal after the session seal format cutover.`] });
  });

  it("isolates and quarantines a genuine legacy empty JSONL session without verifying it", async () => {
    const intact = await start("jsonl");
    writeLegacyEmptyFixture("jsonl", orphan);
    const original = stored("jsonl", orphan);
    const listed = await cli("session", "verify", "--orphans", "--json");
    expect(listed.status, output(listed)).toBe(0);
    expect(JSON.parse(listed.out)).toMatchObject({ acknowledgment: legacyEmptyAcknowledgment,
      findings: [{ sessionId: orphan, reasonCode: "legacy-empty-seal",
      reason: "legacy empty seal: emptiness is not bound to this session", disposition: "unresolved" }] });
    const subject = await verify(orphan);
    expect(subject.status, output(subject)).toBe(1);
    expect(subject.out).toContain("NOT VERIFIED");
    const workspaceBefore = await verifyWorkspace();
    expect(workspaceBefore.status, output(workspaceBefore)).toBe(1);
    expect(output(workspaceBefore)).toMatch(orphanListCommand);
    await inspectIntact("jsonl", intact, "legacy-empty");

    operator();
    const quarantine = await cli("session", "verify", "--quarantine", orphan);
    expect(quarantine.status, output(quarantine)).toBe(0);
    expect(output(quarantine)).toContain(legacyEmptyAcknowledgment);
    const retained = await verifyWorkspace("--json");
    expect(retained.status, output(retained)).toBe(3);
    const accepted = await verifyWorkspace("--json", "--accept-quarantined");
    expect(accepted.status, output(accepted)).toBe(0);
    for (const result of [retained, accepted]) expect(JSON.parse(result.out)).toMatchObject({
      ok: false, status: "verified-with-quarantine", quarantinedSessions: [orphan], rollbackChecked: true
    });
    expect((await verify(orphan, "--accept-quarantined")).status).toBe(1);
    expect(stored("jsonl", orphan)).toEqual(original);
  });

  it("refuses to quarantine a rowless JSONL record with an invalid legacy seal", async () => {
    await start("jsonl");
    writeLegacyEmptyFixture("jsonl", orphan, false);
    const listed = await cli("session", "verify", "--orphans", "--json");
    expect(listed.status, output(listed)).toBe(0);
    expect(JSON.parse(listed.out)).toMatchObject({ findings: [] });
    operator();
    const quarantine = await cli("session", "verify", "--quarantine", orphan);
    expect(quarantine.status, output(quarantine)).toBe(1);
    expect(output(quarantine)).toContain("not an eligible orphan");
    expect((await verifyWorkspace()).status).toBe(1);
  });
});

it("keeps a damaged parent's signed control evidence during selection", async () => {
  initializeWorkspace();
  const intact = await start("jsonl");
  const store = openSessionEventStore(workspace, "jsonl");
  try {
    store.appendSessionEvent({ sessionId: orphan, runtime: "unknown", eventType: "audit", meta: { childSessionId: intact } });
  } finally { store.close(); }
  const result = await run("Child cannot continue independently.", "--continue");
  expect(result.status, output(result)).toBe(1);
  expect(output(result)).toContain("DELEGATED_SESSION");
});

it("JSONL refuses a bad signature before running a custom writer preflight", async () => {
  initializeWorkspace();
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  const first = await run("Start the intact session.", "--keep-open");
  expect(first.status, `${first.out}\n${first.err}`).toBe(0);
  injectIneligible("jsonl", "bad-signature");
  const beforeWriterOpen = vi.fn();
  expect(() => openSessionEventStore(workspace, "jsonl", { beforeWriterOpen })).toThrow("JSONL writer refused: existing history failed authentication");
  expect(beforeWriterOpen).not.toHaveBeenCalled();
});
