import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { budgetsPath, budgetUsageSnapshot, loadBudgetsConfig, signBudgetsConfig } from "../../src/budgets/budgets.js";
import { reserveNativeModelBudget } from "../../src/budgets/nativeBudgetAdmission.js";
import { projectBudgetUsage, readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { getSigningKey, signHexDigest } from "../../src/crypto/keys.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { SessionService } from "../../src/session/sessionService.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { cleanupMemoryFixtures, memoryWorkspace } from "../helpers/reasoningMemoryFixture.js";
import { nativeMeta } from "../helpers/nativeEnvelope.js";

const LOADED_MS = 120_000;
const agentId = "default";
let workspace: string;
beforeEach(() => {
  workspace = memoryWorkspace();
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(workspace, "credentials.yaml"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
}, LOADED_MS);
afterEach(() => { lockVault(workspace); cleanupMemoryFixtures(); });

test("web dispatch holds the full search allowance until the matching response and report settle", () => {
  const config = loadBudgetsConfig(workspace);
  config.budgets.perAgent.default!.daily.maxToolExecutes.NETWORK_EXTERNAL = 4;
  writeFileSync(budgetsPath(workspace), YAML.stringify(config));
  signBudgetsConfig(workspace);
  const session = new SessionService(workspace);
  session.open({ agentId, harnessVersion: "search", compositionDigest: "fixture", policyDigest: "fixture" });
  const systemPromptEventId = session.recordSystemPrompt("Find a reference").eventId;
  const usage = () => budgetUsageSnapshot(workspace, agentId).daily;
  const header = () => session.recordRequestHeader({ providerId: "openai-responses", model: "fixture",
    encoderId: "openai-responses", encoderVersion: 7, params: {}, systemPromptEventId, toolSchema: null,
    projectionCutoffEventId: systemPromptEventId, projectionDigest: "projection", sourceEventIds: [systemPromptEventId],
    requestBytes: JSON.stringify({ input: "Find a reference", max_tool_calls: 3 }) });
  try {
    const { headerEventId, requestDigest } = header();
    reserveNativeModelBudget(session, headerEventId);
    expect(usage()).toMatchObject({ llmCostUsd: 0.03, toolPending: { NETWORK_EXTERNAL: 3 }, toolExecutes: { NETWORK_EXTERNAL: 0 } });
    const report = { auditType: "NATIVE_WEB_SEARCH", counted: 1, headerEventId };
    session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(report), meta: report });
    expect(usage().toolPending.NETWORK_EXTERNAL).toBe(3);
    session.recordRequestOutcome({ headerEventId, requestDigest, providerId: "openai-responses", adapterId: "openai-responses",
      adapterVersion: 7, outcome: "completed", dispatchAttempted: true, httpStatus: 200, durationMs: 1, blocks: [], finishReason: "stop",
      usage: { reported: true, complete: true, inputTokens: 2, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: null } });
    expect(usage()).toMatchObject({ llmCostUsd: 0.01, toolPending: { NETWORK_EXTERNAL: 0 }, toolExecutes: { NETWORK_EXTERNAL: 1 } });
    reserveNativeModelBudget(session, header().headerEventId);
    const third = header();
    expect(() => reserveNativeModelBudget(session, third.headerEventId)).toThrow("daily web search budget exhausted");
    expect(usage()).toMatchObject({ llmCostUsd: 0.04, toolPending: { NETWORK_EXTERNAL: 3 }, llmRequests: 2 });

    const rows = readBudgetEvents(workspace);
    const reportRow = rows.find(row => JSON.parse(row.meta_json).auditType === "NATIVE_WEB_SEARCH")!;
    const now = Date.now();
    expect(() => projectBudgetUsage([...rows, reportRow], agentId, now)).toThrow("Duplicate search record");
    const without = rows.filter(row => row !== reportRow);
    expect(projectBudgetUsage(without, agentId, now).daily.toolExecutes.NETWORK_EXTERNAL).toBe(3);
    const replace = (fields: object) => rows.map(row => {
      const meta = JSON.parse(row.meta_json);
      return meta.maxSearches ? { ...row, meta_json: JSON.stringify({ ...meta, ...fields }) } : row;
    });
    expect(() => projectBudgetUsage(replace({ maxSearches: 11 }), agentId, now)).toThrow("Invalid search reservation");
    expect(() => projectBudgetUsage(replace({ kind: "unknown" }), agentId, now)).toThrow("Unknown native budget reservation kind");
  } finally { session.close({ reason: "completed" }); }
}, LOADED_MS);

test("budget reads distinguish a valid legacy empty session from a damaged JSONL seal or incomplete append", () => {
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  const store = openSessionEventStore(workspace, "jsonl"), sessionId = randomUUID();
  try { store.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") }); }
  finally { store.close(); }
  const file = join(workspace, ".amc/jsonl/sessions.jsonl");
  const digest = sha256Hex("EMPTY_SESSION"), key = getSigningKey(workspace, "ledger-row");
  const seal = { op: "seal", session_id: sessionId, ended_ts: Date.now(), session_final_event_hash: digest, session_seal_sig: signHexDigest(digest, key) };
  appendFileSync(file, JSON.stringify(seal) + "\n");
  const session = new SessionService(workspace, openSessionEventStore(workspace, "jsonl"));
  session.open({ agentId, harnessVersion: "fixture", compositionDigest: "fixture", policyDigest: "fixture" });
  session.close({ reason: "finished" });
  expect(budgetUsageSnapshot(workspace, agentId).daily.llmRequests).toBe(0);
  const records = readFileSync(file, "utf8").trimEnd().split("\n");
  const final = JSON.parse(records.pop()!);
  writeFileSync(file, [...records, JSON.stringify({ ...final, session_seal_sig: seal.session_seal_sig })].join("\n") + "\n");
  expect(() => readBudgetEvents(workspace)).toThrow("session seal");
  appendFileSync(file, "{");
  expect(() => readBudgetEvents(workspace)).toThrow("JSONL history or lifecycle could not be read");
}, LOADED_MS);

test("a signed row cannot skip a step of the session chain, nor can an edited row count as spend", () => {
  const ledger = openLedger(workspace), sessionId = randomUUID();
  try {
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
    const meta = nativeMeta([], sessionId, { agentId });
    const append = () => ledger.appendEvidenceDetailed({ sessionId, runtime: "amc", eventType: "audit", meta, payload: "fixture", inline: true });
    const first = append();
    append();
    ledger.sealSession(sessionId);
    expect(() => readBudgetEvents(workspace, ledger)).toThrow("session chain is incomplete");
    ledger.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence;");
    ledger.db.prepare("UPDATE evidence_events SET writer_sig = ? WHERE id = ?").run("unsigned", first.id);
    expect(() => readBudgetEvents(workspace, ledger)).toThrow("signature or hash is invalid");
  } finally { ledger.close(); }
}, LOADED_MS);

test("Gemini thinking with no stated size reserves an estimated answer above the output cap", () => {
  const session = new SessionService(workspace);
  session.open({ agentId, harnessVersion: "thinking", compositionDigest: "fixture", policyDigest: "fixture" });
  const systemPromptEventId = session.recordSystemPrompt("Read notes").eventId;
  const requestBytes = JSON.stringify({ contents: [], generationConfig: { maxOutputTokens: 256, thinkingConfig: { thinkingLevel: "HIGH" } } });
  try {
    const { headerEventId } = session.recordRequestHeader({ providerId: "gemini", model: "fixture", encoderId: "gemini", encoderVersion: 1,
      params: {}, systemPromptEventId, toolSchema: null, projectionCutoffEventId: systemPromptEventId, projectionDigest: "projection", sourceEventIds: [systemPromptEventId], requestBytes });
    reserveNativeModelBudget(session, headerEventId, { body: Buffer.from(requestBytes), url: "https://example.org/model" });
    const reservation = readBudgetEvents(workspace).map(row => JSON.parse(row.meta_json)).find(meta => meta.headerEventId === headerEventId && meta.reservationKey);
    expect(reservation.tokenCeilingAssumed).toBe(true);
    expect(reservation.tokenCeiling).toBeGreaterThan(50_256);
  } finally { session.close({ reason: "finished" }); }
});
