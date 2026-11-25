import { appendFileSync, copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { registerLateStageCliCommands } from "../src/cli-late-stage-commands.js";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { trustFromFlags, verifyAllExit } from "../src/cli-trust-flags.js";
import { verifyAll } from "../src/verify/verifyAll.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import { setMode } from "../src/mode/mode.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { buildSessionOpenMeta } from "../src/session/sessionOpenMeta.js";
import { SessionService } from "../src/session/sessionService.js";
import { SESSION_GENESIS } from "../src/session/sessionTypes.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const orphan = "fault-injected-session";
const stages = ["record-only", "rows-only", "missing-opening", "close-without-seal"] as const;
type Stage = typeof stages[number];
type Backend = "sqlite" | "jsonl";
const neverEligible = ["bad-signature", "global-chain-gap", "session-chain-gap", "bad-seal", "wrong-identity", "nonzero-opening"] as const;
type NeverEligible = typeof neverEligible[number] | "torn-log";
const injected = new Error("simulated interruption at the write boundary");
const cwd = process.cwd();
const originalTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
let workspace: string;
let alternateHome: string | undefined;

beforeEach(() => {
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-orphan-repair-fixture");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-orphan-repair-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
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

function openInput() {
  return { sessionId: orphan, agentId: "default", harnessVersion: "fault-injection",
    compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
}

function nativeEnvelope(seq: number, previous: string, turn: number | null) {
  return { v: 1, sessionId: orphan, seq, prevSessionEventHash: previous, turn, step: null, surface: { op: "none" }, synthetic: false };
}

/** Use real store writes and interrupt one lifecycle operation. No evidence files or database rows are edited. */
function inject(backend: Backend, stage: Stage): void {
  const store = openSessionEventStore(workspace, backend);
  const service = new SessionService(workspace, store);
  try {
    if (stage === "rows-only") {
      // The historical diagnostics path wrote an ordinary signed audit without starting its session.
      store.appendSessionEvent({ sessionId: orphan, runtime: "unknown", eventType: "audit", meta: {} });
      return;
    }
    if (stage === "missing-opening") {
      // Exercise the lower-level writer's unfenced path: a signed native row begins at sequence 0 without the opening.
      store.startSession({ sessionId: orphan, runtime: "amc", binaryPath: "default", binarySha256: openInput().compositionDigest });
      store.appendSessionEvent({ sessionId: orphan, runtime: "amc", eventType: "turn/start", meta: {
        turn: 1, trigger: "user", amcSession: nativeEnvelope(0, SESSION_GENESIS, 1)
      } });
      return;
    }
    if (stage === "record-only") {
      const start = store.startSession.bind(store);
      vi.spyOn(store, "startSession").mockImplementationOnce(params => {
        const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 61_000);
        try { start(params); }
        finally { clock.mockRestore(); }
      });
      vi.spyOn(store, "appendSessionEvent").mockImplementationOnce(() => { throw injected; });
      expect(() => service.open(openInput())).toThrow(injected);
      return;
    }
    service.open(openInput());
    vi.spyOn(store, "sealSession").mockImplementationOnce(() => { throw injected; });
    expect(() => service.close({ reason: "completed" })).toThrow(injected);
  } finally { service.disposeWithoutClosing(); }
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
      const real = store.startSession.bind(store);
      vi.spyOn(store, "startSession").mockImplementationOnce(params => real({ ...params, binaryPath: "wrong-agent" }));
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

async function cli(...args: string[]) {
  const out: string[] = [], err: string[] = [];
  const originalExit = process.exitCode;
  let status = 0;
  process.exitCode = 0;
  const log = (line: unknown) => { out.push(String(line)); };
  const error = (line: unknown) => { err.push(String(line)); };
  const logSpy = vi.spyOn(console, "log").mockImplementation(log);
  const errorSpy = vi.spyOn(console, "error").mockImplementation(error);
  const program = new Command().exitOverride().configureOutput({ writeOut: log, writeErr: error });
  const group = (name: string) => program.command(name);
  try {
    registerSessionCommands(program);
    registerAgentCommands(program, { log, error, fail: () => { status = 1; }, exit: code => { status = code; } });
    if (args[0] === "sessions") {
      registerLateStageCliCommands({ program, activeAgent: () => undefined, demo: group("demo"), dashboard: group("dashboard"),
        watch: group("watch"), monitor: group("monitor"), integrations: group("integrations"), openExternalUrl: () => false });
    }
    await program.parseAsync(args, { from: "user" });
    return { status: status || Number(process.exitCode), out: out.join("\n"), err: err.join("\n") };
  } catch (cause) {
    return { status: 1, out: out.join("\n"), err: [...err, String(cause)].join("\n") };
  } finally { logSpy.mockRestore(); errorSpy.mockRestore(); process.exitCode = originalExit; }
}

function run(prompt: string, ...flags: string[]) {
  return cli("agent-loop", "run", prompt, "--provider", "stub", "--tools", "none", "--credentials-home", join(workspace, "credentials"), "--json", ...flags);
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

function stored(backend: Backend, id: string) {
  const store = openSessionEventStore(workspace, backend, { readOnly: true });
  try { return { rows: store.readSessionEvents(id), lifecycle: store.readSessionRecord(id) }; }
  finally { store.close(); }
}

type CliResult = Awaited<ReturnType<typeof cli>>;
const output = (result: CliResult) => `${result.out}\n${result.err}`;
const orphanNotice = /1 session[^\n]*failed[^\n]*checks/i;
const orphanListCommand = /amc session verify --orphans/;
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

describe.each(["sqlite", "jsonl"] as const)("%s damaged target verification", backend => {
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
  it.each(stages)("isolates %s before and after owner acknowledgement", async stage => {
    const intact = await start(backend);
    inject(backend, stage);
    const originalOrphan = stored(backend, orphan);

    const listing = await cli("sessions", "list");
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
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  inject("jsonl", "record-only");
  const result = await cli("session", "verify", "--orphans", "--json");
  expect(result.status, output(result)).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ findings: [{ sessionId: orphan, reasonCode: "empty-start" }] });
});

it("keeps a damaged parent's signed control evidence during selection", async () => {
  const intact = await start("jsonl");
  const store = openSessionEventStore(workspace, "jsonl");
  try {
    store.appendSessionEvent({ sessionId: orphan, runtime: "unknown", eventType: "audit", meta: { childSessionId: intact } });
  } finally { store.close(); }
  const result = await run("Child cannot continue independently.", "--continue");
  expect(result.status, output(result)).toBe(1);
  expect(output(result)).toContain("DELEGATED_SESSION");
});

it("JSONL rejects missing lifecycle before running native writer preflight", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  const first = await run("Start the intact session.", "--keep-open");
  expect(first.status, `${first.out}\n${first.err}`).toBe(0);
  inject("jsonl", "rows-only");
  const beforeWriterOpen = vi.fn();
  expect(() => openSessionEventStore(workspace, "jsonl", { beforeWriterOpen })).toThrow("JSONL writer refused: existing history failed authentication");
  expect(beforeWriterOpen).not.toHaveBeenCalled();
});
