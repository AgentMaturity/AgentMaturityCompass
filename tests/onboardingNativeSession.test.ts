/**
 * First steps after a console task: a verified native session of this agent with a sealed turn completes the connection
 * and the first observed action, and nothing else. A session of another agent, a turn without a seal, an unreadable
 * session or a history that fails its checks advances nothing.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openAgentSession } from "../src/agent/agentSession.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { hashBinaryOrPath, openLedger } from "../src/ledger/ledger.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { SessionService } from "../src/session/sessionService.js";
import { projectOnboardingActivation } from "../src/setup/onboardingActivation.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { initAdaptersConfig, setAgentAdapterProfile } from "../src/adapters/adapterConfigStore.js";
import { signHexDigest } from "../src/crypto/keys.js";
import { recomputeEventHash } from "../src/ledger/encryption/ledgerCipher.js";
import { verifyEvidenceEventIntegrity } from "../src/ledger/ledgerVerification.js";
import { getSigningKey } from "../src/keys/signingKeys.js";
import { loadListableSessionHistory } from "../src/session/sessionEventHistory.js";
import type { EvidenceEvent } from "../src/types.js";
import { inspectUnifiedConfiguredSurfaces } from "../src/unified/unifiedSurfaceInspection.js";
import { FixedCredentials, LOOP_MODEL, scriptedAdapter, silentTransport, textStep } from "./helpers/agentLoopHarness.js";

// The real reader, counted, so a test can see when the projection reads the session history again.
vi.mock("../src/session/sessionEventHistory.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/session/sessionEventHistory.js")>();
  return { ...actual, loadListableSessionHistory: vi.fn(actual.loadListableSessionHistory) };
});

const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function newWorkspace(): string {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-onboarding-native-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-onboarding-native-home-")));
  dirs.push(workspace, home);
  for (const name of ["AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "onboarding-native-fixture");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  return workspace;
}

/** One prompt through the native agent session, answered by a scripted model registered under `providerId`. */
async function promptedSession(workspace: string, providerId: string, rowStamp?: Record<string, unknown>): Promise<string> {
  const registry = new AdapterRegistry();
  registry.register({ providerId, adapter: scriptedAdapter([textStep("hello")]), baseUrl: "https://api.anthropic.invalid",
    credentialRef: credentialRef("AMC_LOOP_TEST_KEY"), models: [LOOP_MODEL] });
  const session = openAgentSession({ workspace, agentId: "default", tools: "none", systemPrompt: "s", harnessVersion: "3.2.0",
    ...(rowStamp ? { rowStamp } : {}), compositionDigest: "onboarding", policyDigest: "onboarding", route: { providerId, model: LOOP_MODEL, params: { max_tokens: 64 } },
    makeLlm: own => new LlmRuntime({ session: own, registry, credentials: new FixedCredentials(), transport: silentTransport }) });
  await session.prompt("hello");
  const id = session.sessionId;
  await session.close();
  return id;
}

/** A native session written directly, with its turn sealed or left open, for any agent. */
function writtenSession(workspace: string, sessionId: string, agentId: string, seal: boolean): void {
  const s = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
  s.open({ sessionId, agentId, harnessVersion: "onboarding-test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
  s.startTurn({ trigger: "user" }); s.startStep();
  if (seal) { s.endStep({ stopReason: "end_turn", usage: null }); s.endTurn({ reason: "complete" }); s.sealTurn(); }
  s.disposeWithoutClosing();
}

/** A sealed turn that did not do a task: it ended in an error or was cancelled, or it completed without a model step. */
function sealedUnfinishedTurn(workspace: string, sessionId: string, ending: "error" | "cancelled" | "complete", step: boolean): void {
  const s = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
  s.open({ sessionId, agentId: "default", harnessVersion: "onboarding-test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
  s.startTurn({ trigger: "user" });
  if (step) { s.startStep(); s.endStep({ stopReason: "end_turn", usage: null }); }
  s.endTurn(ending === "cancelled" ? { reason: "cancelled", cause: { kind: "user" } } : { reason: ending });
  s.sealTurn();
  s.disposeWithoutClosing();
}

function pinSessionStore(workspace: string, marker: string): void {
  writeFileSync(join(workspace, ".amc", "session-store.json"), marker);
}

/** Writes past the store's own append-only guards, as someone editing the file would. */
function editStore(workspace: string, edit: (db: Database.Database) => void): void {
  const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
  try {
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]) db.exec(`DROP TRIGGER "${name}"`);
    edit(db);
  } finally { db.close(); }
}

function appendToolAction(workspace: string, agentId: string): string {
  const ledger = openLedger(workspace);
  const sessionId = "onboarding-toolhub-session";
  ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "onboarding-test", binarySha256: hashBinaryOrPath("onboarding-test", "1") });
  const body = JSON.stringify({ secret: "must-never-leave-evidence" });
  const bodySha256 = sha256Hex(body);
  const appended = ledger.appendEvidenceWithReceipt({ sessionId, runtime: "unknown", eventType: "tool_action", payload: body, payloadExt: "json",
    meta: { trustTier: "OBSERVED", agentId, bodySha256, requestedMode: "EXECUTE", effectiveMode: "SIMULATE", actionClass: "WRITE_HIGH", approvalId: null },
    receipt: { kind: "tool_action", agentId, providerId: "toolhub", model: null, bodySha256 } });
  ledger.sealSession(sessionId);
  ledger.close();
  return appended.id;
}

/**
 * Changes the first turn seal's metadata and writes the ledger hash chain and row signatures again from there with the
 * workspace's own ledger key, so the ledger chain still verifies. The session's own signed chain no longer does.
 */
function forgeTurnSeal(workspace: string): void {
  const key = getSigningKey(workspace, "ledger-row");
  editStore(workspace, (db) => {
    const rows = db.prepare("SELECT rowid AS r, * FROM evidence_events ORDER BY rowid").all() as Array<EvidenceEvent & { r: number }>;
    const seal = rows.find((row) => row.event_type === "turn/seal")!;
    let prev = seal.prev_event_hash;
    for (const row of rows.filter((candidate) => candidate.r >= seal.r)) {
      const metaJson = row.r === seal.r ? row.meta_json.replace('"turn":1', '"turn":2') : row.meta_json;
      const eventHash = recomputeEventHash(workspace, { ...row, meta_json: metaJson, prev_event_hash: prev, event_hash: "" }, []);
      db.prepare("UPDATE evidence_events SET meta_json = ?, prev_event_hash = ?, event_hash = ?, writer_sig = ? WHERE rowid = ?")
        .run(metaJson, prev, eventHash, signHexDigest(eventHash, key), row.r);
      prev = eventHash;
    }
  });
}

function ledgerChainErrors(workspace: string): readonly string[] {
  const ledger = openLedger(workspace);
  try { return verifyEvidenceEventIntegrity({ ledger, eventId: ledger.getAllEvents().at(-1)!.id }).errors; } finally { ledger.close(); }
}

const statuses = (workspace: string, agentId = "default") => projectOnboardingActivation({ workspace, agentId }).milestones.map((m) => m.status);

describe("First steps from a verified native session", () => {
  test("a complete evaluation session cannot stand in for a production task", async () => {
    const workspace = newWorkspace();
    const before = statuses(workspace);
    await promptedSession(workspace, "anthropic", { caseExecution: { v: 1, casebookId: "eval-suite:checking",
      caseId: "sample", caseSha256: sha256Hex("case"), trialId: "report:sample:1", configDigest: sha256Hex("prompt") } });
    expect(statuses(workspace)).toEqual(before);
    await promptedSession(workspace, "anthropic");
    expect(statuses(workspace).slice(0, 2)).toEqual(["COMPLETE", "COMPLETE"]);
  });

  test("one sealed turn of this agent's console task completes connection and first action, never the decision or the proof", async () => {
    const workspace = newWorkspace();
    const sessionId = await promptedSession(workspace, "stub");
    const before = openLedger(workspace).getAllEvents().length;
    const activation = projectOnboardingActivation({ workspace, agentId: "default" });
    expect(activation.milestones.map((m) => m.status)).toEqual(["COMPLETE", "COMPLETE", "WAITING", "WAITING"]);
    expect(activation).toMatchObject({ status: "IN_PROGRESS", progress: { completed: 2, total: 4, percent: 50 }, integrity: { valid: true, reasonCodes: [] } });
    const evidence = activation.milestones[1].evidence!;
    expect(evidence).toMatchObject({ source: "native_session", eventType: "turn/seal", receiptId: null, receiptSha256: null, sessionId });
    expect(evidence.sealEventId).toBe(evidence.eventId);
    expect(evidence.sealEventHash).toMatch(/^[a-f0-9]{64}$/);
    expect(evidence.studioPath).toMatch(/^\/console\/evidence\?agent=default&session=/);
    expect(activation.milestones[0].evidence).toEqual(evidence);
    expect(activation.milestones[2].evidence).toBeNull();
    expect(activation.milestones[1].evidence?.standIn).toBe(true);
    expect(activation.milestones[1].summary).toContain("sealed turn of a native session");
    expect(activation.milestones[1].summary).toContain("with the stand-in model, not a real model answer");
    expect(activation.milestones[1].summary).not.toContain("receipt");
    expect(openLedger(workspace).getAllEvents().length, "the projection writes nothing").toBe(before);
  });

  test("a session on another provider says only what is verified, nothing about which model answered", async () => {
    const workspace = newWorkspace();
    await promptedSession(workspace, "anthropic");
    const observed = projectOnboardingActivation({ workspace, agentId: "default" }).milestones[1];
    expect(observed.status).toBe("COMPLETE");
    expect(observed.summary).toBe("A sealed turn of a native session recorded by this workspace was verified.");
  });

  test("another agent's session, a turn with no seal and an unreadable session each leave first action waiting", () => {
    const workspace = newWorkspace();
    writtenSession(workspace, "other-agent-session-1", "agent-b", true);
    expect(statuses(workspace)).toEqual(["WAITING", "WAITING", "WAITING", "WAITING"]);
    writtenSession(workspace, "unsealed-turn-session-1", "default", false);
    const unsealed = projectOnboardingActivation({ workspace, agentId: "default" });
    expect(unsealed.integrity.valid).toBe(true);
    expect(unsealed.milestones.map((m) => m.status)).toEqual(["WAITING", "WAITING", "WAITING", "WAITING"]);

    const broken = newWorkspace();
    writtenSession(broken, "broken-sealed-session-1", "default", true);
    editStore(broken, (db) => db.prepare("DELETE FROM sessions WHERE session_id = ?").run("broken-sealed-session-1"));
    const unreadable = projectOnboardingActivation({ workspace: broken, agentId: "default" });
    expect(unreadable.integrity.valid).toBe(true);
    expect(unreadable.milestones.map((m) => m.status)).toEqual(["WAITING", "WAITING", "WAITING", "WAITING"]);
  });

  test("a sealed turn that ended in an error or was cancelled, or completed with no model step, leaves first action waiting", () => {
    const workspace = newWorkspace();
    sealedUnfinishedTurn(workspace, "error-turn-session-1", "error", false);
    sealedUnfinishedTurn(workspace, "error-after-step-session-1", "error", true);
    sealedUnfinishedTurn(workspace, "cancelled-turn-session-1", "cancelled", false);
    sealedUnfinishedTurn(workspace, "complete-no-step-session-1", "complete", false);
    const activation = projectOnboardingActivation({ workspace, agentId: "default" });
    expect(activation.integrity.valid).toBe(true);
    expect(activation.milestones.map((m) => m.status)).toEqual(["WAITING", "WAITING", "WAITING", "WAITING"]);
  });

  test("a session history that refuses to load blocks the projection even when the ledger chain verifies", async () => {
    const workspace = newWorkspace();
    await promptedSession(workspace, "stub");
    pinSessionStore(workspace, "{not json");
    const activation = projectOnboardingActivation({ workspace, agentId: "default" });
    expect(activation.status).toBe("BLOCKED");
    expect(activation.integrity.reasonCodes).toContain("EVIDENCE_CHAIN_INVALID");
  });

  test("a receipt-backed first action does not depend on the session store, and a Postgres store is not read as a refusal", async () => {
    const workspace = newWorkspace();
    await promptedSession(workspace, "stub");
    appendToolAction(workspace, "default");
    pinSessionStore(workspace, "{not json");
    expect(projectOnboardingActivation({ workspace, agentId: "default" }).status).toBe("COMPLETE");

    pinSessionStore(workspace, `${JSON.stringify({ v: 1, backend: "postgres", pinnedTs: 1 })}\n`);
    expect(projectOnboardingActivation({ workspace, agentId: "default" }).status).toBe("COMPLETE");

    const sessionOnly = newWorkspace();
    await promptedSession(sessionOnly, "stub");
    vi.stubEnv("AMC_SESSION_STORE", "postgres");
    const pg = projectOnboardingActivation({ workspace: sessionOnly, agentId: "default" });
    expect(pg.integrity).toEqual({ valid: true, reasonCodes: [] });
    expect(pg.milestones.map((m) => m.status)).toEqual(["WAITING", "WAITING", "WAITING", "WAITING"]);
  });

  test("a tampered session history blocks the projection instead of completing it", async () => {
    const workspace = newWorkspace();
    await promptedSession(workspace, "stub");
    editStore(workspace, (db) => db.prepare("UPDATE evidence_events SET meta_json = replace(meta_json, '\"turn\":1', '\"turn\":2') WHERE event_type = 'turn/seal'").run());
    const activation = projectOnboardingActivation({ workspace, agentId: "default" });
    expect(activation.status).toBe("BLOCKED");
    expect(activation.integrity.reasonCodes).toContain("EVIDENCE_CHAIN_INVALID");
    expect(activation.milestones.every((m) => m.status === "BLOCKED")).toBe(true);
  });

  test("with a ToolHub action and a session the result is the same every time and the decision comes from the ToolHub row", async () => {
    const workspace = newWorkspace();
    await promptedSession(workspace, "stub");
    const toolEventId = appendToolAction(workspace, "default");
    const first = projectOnboardingActivation({ workspace, agentId: "default" });
    expect(projectOnboardingActivation({ workspace, agentId: "default" })).toEqual(first);
    expect(first.status).toBe("COMPLETE");
    expect(first.milestones[1].evidence).toMatchObject({ eventId: toolEventId, source: "toolhub" });
    expect(first.milestones[2].evidence).toMatchObject({ eventId: toolEventId, source: "toolhub" });
    expect(first.milestones[3].evidence).toMatchObject({ eventId: toolEventId, source: "toolhub" });
  });
});

describe("the session read behind First steps", () => {
  test("a history only the session reader refuses blocks the projection, after a proof was already read from it", async () => {
    const workspace = newWorkspace();
    await promptedSession(workspace, "stub");
    expect(statuses(workspace)).toEqual(["COMPLETE", "COMPLETE", "WAITING", "WAITING"]);
    forgeTurnSeal(workspace);
    expect(ledgerChainErrors(workspace), "the ledger chain alone does not catch this edit").toEqual([]);
    const activation = projectOnboardingActivation({ workspace, agentId: "default" });
    expect(activation.status).toBe("BLOCKED");
    expect(activation.integrity.reasonCodes).toContain("EVIDENCE_CHAIN_INVALID");
  });

  test("an unchanged store is read once, and a session added after an empty read is seen", async () => {
    const workspace = newWorkspace();
    const reads = vi.mocked(loadListableSessionHistory);
    reads.mockClear();
    expect(statuses(workspace)).toEqual(["WAITING", "WAITING", "WAITING", "WAITING"]);
    expect(statuses(workspace)).toEqual(["WAITING", "WAITING", "WAITING", "WAITING"]);
    expect(reads).toHaveBeenCalledTimes(1);
    await promptedSession(workspace, "stub");
    reads.mockClear();
    expect(statuses(workspace)).toEqual(["COMPLETE", "COMPLETE", "WAITING", "WAITING"]);
    expect(statuses(workspace)).toEqual(["COMPLETE", "COMPLETE", "WAITING", "WAITING"]);
    expect(reads).toHaveBeenCalledTimes(1);
  });
});

describe("unified module scores after a console task", () => {
  const scores = async (workspace: string) => Object.fromEntries((await inspectUnifiedConfiguredSurfaces({ workspace, agentId: "default" }))
    .filter((module) => module.name === "Enforce" || module.name === "Watch").map((module) => [module.name, module.score]));

  test("a native session raises neither Enforce nor Watch, with or without a configured connection", async () => {
    const bare = newWorkspace();
    const bareBefore = await scores(bare);
    await promptedSession(bare, "stub");
    expect(await scores(bare)).toEqual(bareBefore);

    const configured = newWorkspace();
    initAdaptersConfig(configured);
    setAgentAdapterProfile(configured, "default", { preferredAdapter: "generic-cli", preferredProviderRoute: "/openai", preferredModel: "gpt-test",
      runMode: "SUPERVISE", leaseScopes: ["gateway:llm"], routeAllowlist: ["/openai"], modelAllowlist: ["*"] });
    const configuredBefore = await scores(configured);
    await promptedSession(configured, "stub");
    expect(await scores(configured)).toEqual(configuredBefore);
  });

  test("a ToolHub receipt still earns the observed points", async () => {
    const workspace = newWorkspace();
    const before = await scores(workspace);
    appendToolAction(workspace, "default");
    const after = await scores(workspace);
    expect(after.Enforce).toBeGreaterThan(before.Enforce!);
    expect(after.Watch).toBe(before.Watch! + 25);
  });
});
