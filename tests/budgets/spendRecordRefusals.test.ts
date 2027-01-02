/** Spend is counted from signed records only. A record that contradicts another one stops the count; it is never read as "nothing spent". */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { nativeUnknownUsageNotice, reserveNativeToolBudget } from "../../src/budgets/nativeBudgetAdmission.js";
import { AGENT_ACTION_COUNTED, BudgetEvidenceIntegrityError, budgetSessionAgent, NATIVE_BUDGET_RESERVATION, projectBudgetUsage,
  readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { budgetsPath } from "../../src/budgets/budgets.js";
import { countHookCall } from "../../src/governor/agentDailyLimit.js";
import { saveAgentRules } from "../../src/governor/agentRulesSave.js";
import { openLedger } from "../../src/ledger/ledger.js";
import type { ToolExecution } from "../../src/tools/toolTypes.js";
import type { EvidenceEvent } from "../../src/types.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { cleanupMemoryFixtures, memoryWorkspace } from "../helpers/reasoningMemoryFixture.js";

const LOADED_MS = 120_000;
const agentId = "default", NOW = new Date(2026, 5, 10, 12).getTime(), YESTERDAY = NOW - 24 * 3_600_000;
const row = (id: string, event_type: string, meta: unknown, over: Partial<EvidenceEvent> = {}): EvidenceEvent =>
  ({ id, session_id: "s1", runtime: "amc", event_type, ts: NOW - 1000, payload_path: null, payload_inline: null, meta_json: JSON.stringify(meta), ...over }) as EvidenceEvent;
const count = (rows: EvidenceEvent[], options = {}) => projectBudgetUsage(rows, agentId, NOW, options);

const open = row("open", "session/open", { agentId });
const header = row("header", "request/header", { requestDigest: "d", providerId: "openai" });
const answer = (meta: object = {}, type = "request/response") => row("answer", type, { headerEventId: "header", requestDigest: "d", providerId: "openai", outcome: "completed",
  dispatchAttempted: true, httpStatus: 200, usage: { reported: true, complete: true, inputTokens: 10, outputTokens: 5, costUsd: 0.5 }, ...meta });
const reservation = (meta: object = {}, id = "reserved") => row(id, "audit", { auditType: NATIVE_BUDGET_RESERVATION, agentId, reservationKey: "llm:s1:header", kind: "llm",
  nativeSessionId: "s1", headerEventId: "header", ...meta }, { session_id: "native-budget-1" });
const toolReservation = (meta: object = {}) => reservation({ kind: "tool", reservationKey: "tool:s1:t1", toolToken: "t1", callId: "c1", actionClass: "WRITE_LOW", ...meta });
const outcome = (meta: object = {}, over: Partial<EvidenceEvent> = {}) => row("outcome", "audit", { auditType: "TOOL_CALL_ALLOWED", agentId, toolToken: "t1", callId: "c1",
  actionClass: "WRITE_LOW", effectiveMode: "EXECUTE", ...meta }, over);

describe("records that contradict each other", () => {
  const refused: readonly (readonly [string, EvidenceEvent[], string])[] = [
    ["metadata that is a list", [row("x", "audit", [])], "metadata is malformed"],
    ["a session that was opened twice", [open, { ...open, id: "again" }], "one signed session/open"],
    ["a session without an agent", [row("open", "session/open", { agentId: "" })], "identity is missing"],
    ["an answer to no request", [open, answer({ headerEventId: undefined })], "no request header"],
    ["an answer to a request that is not there", [open, answer()], "no matching header"],
    ["two answers to one request", [open, header, answer(), { ...answer(), id: "again" }], "Duplicate native budget settlement"],
    ["an answer from another provider", [open, header, answer({ providerId: "anthropic" })], "differs from its header"],
    ["a reservation without a key", [open, reservation({ reservationKey: undefined })], "Invalid or duplicate"],
    ["one reservation written twice", [open, header, reservation(), reservation({}, "again")], "Invalid or duplicate"],
    ["a reservation for a request that is not there", [open, reservation()], "no matching header"],
    ["a reservation for the request of another session", [open, header, reservation({ nativeSessionId: "s2" })], "no matching header"],
    ["a reservation of no money", [open, header, reservation({ reservedCostUsd: 0 })], "amount is invalid"],
    ["a paid request that claims to be the practice model", [open, header, reservation({ usdExposure: "none-local-stub" })], "does not match a stub request"],
    ["an action of an unknown kind", [open, toolReservation({ actionClass: "ANYTHING" })], "unknown action class"],
    ["two outcomes of one action", [open, outcome(), { ...outcome(), id: "again" }], "Duplicate native tool budget outcome"],
    ["an outcome of another kind than reserved", [open, toolReservation(), outcome({ actionClass: "DEPLOY" })], "differs from its signed reservation"]
  ];
  test.each(refused)("%s stops the count", (_name, rows, words) => { expect(() => count(rows)).toThrow(words); });

  test("one session has one agent", () => {
    expect(budgetSessionAgent([open], "s1")).toBe(agentId);
    expect(() => budgetSessionAgent([open], "s2")).toThrow("one signed session/open");
  });
});

describe("what a record counts as", () => {
  test("money that was held yesterday and never settled still counts; actions of yesterday do not", () => {
    const old = { ts: YESTERDAY };
    const { daily } = count([{ ...open, ...old }, { ...header, ...old }, { ...reservation({ reservedCostUsd: 2 }), ...old },
      outcome({ toolToken: "t2", callId: "c2" }, old), outcome({ toolToken: "t3", callId: "c3" }), { ...outcome({ toolToken: "t4", callId: "c4", auditType: "TOOL_CALL_DENIED" }), id: "denied" },
      { ...outcome({ toolToken: "t5", callId: "c5", effectiveMode: "SIMULATE" }), id: "simulated" }, { ...outcome({ toolToken: "t6", callId: "c6" }), id: "later", ts: NOW + 1 }]);
    expect(daily).toMatchObject({ llmRequests: 0, llmReservedCostUsd: 2, llmBudgetCostUsd: 2, llmPendingRequests: 1 });
    expect([daily.toolExecutes.WRITE_LOW, daily.toolDenied.WRITE_LOW]).toEqual([1, 1]);
  });

  test("an old request without a reservation counts, and one that failed before it was sent does not", () => {
    const failure = (meta: object) => count([open, header, answer({ dispatchAttempted: undefined, outcome: undefined, usage: undefined, ...meta }, "request/failure")]).daily;
    expect(failure({ httpStatus: null, failure: { code: "TRANSPORT" } })).toMatchObject({ llmRequests: 1, blockingUnknownLlmTokenRequests: 1, llmUnreservedCostRequests: 1 });
    expect(failure({ httpStatus: 429 })).toMatchObject({ llmRequests: 1, unknownLlmTokenRequests: 1, blockingUnknownLlmTokenRequests: 0 });
    expect(failure({ httpStatus: null, failure: { code: "NO_CREDENTIAL" } })).toMatchObject({ llmRequests: 0, unknownLlmTokenRequests: 0 });
    expect(count([open, header, answer()]).daily).toMatchObject({ llmRequests: 1, llmTokens: 15, unknownLlmTokenRequests: 0 });
  });

  test("a gateway request without an answer blocks until the owner accepts it; a refused one does not", () => {
    const asked = row("ask", "llm_request", { agentId, request_id: "r1" });
    const answered = (meta: object) => row("reply", "llm_response", { agentId, request_id: "r1", ...meta });
    expect(count([asked]).daily).toMatchObject({ llmRequests: 1, blockingUnknownLlmTokenRequests: 1, llmUnreservedCostRequests: 1 });
    expect(count([asked], { acceptUnknownBefore: NOW }).daily).toMatchObject({ unknownLlmTokenRequests: 1, blockingUnknownLlmTokenRequests: 0 });
    expect(count([asked, answered({ statusCode: 200 })]).daily).toMatchObject({ llmRequests: 1, unknownLlmTokenRequests: 1, blockingUnknownLlmTokenRequests: 1, unknownLlmCostRequests: 1 });
    expect(count([asked, answered({ statusCode: 401 })]).daily).toMatchObject({ unknownLlmTokenRequests: 1, blockingUnknownLlmTokenRequests: 0 });
    const paid = count([asked, answered({ statusCode: 200, usage: { inputTokens: 4, outputTokens: 2, costUsd: 0.25 } })]).daily;
    expect(paid).toMatchObject({ llmTokens: 6, llmCostUsd: 0.25, llmTokenUsageComplete: true, llmCostUsageComplete: true });
  });

  test("an action from an older log counts once, by what its signed text says", () => {
    const old = (id: string, meta: object, payload_inline: string | null = null) => row(id, "tool_action", { agentId, ...meta }, { payload_inline });
    const { toolExecutes } = count([open, old("a", {}, JSON.stringify({ actionClass: "DEPLOY", effectiveMode: "EXECUTE" })), old("b", { actionClass: "DEPLOY", effectiveMode: "EXECUTE" }),
      old("c", { actionClass: "DEPLOY", effectiveMode: "SIMULATE" }), old("d", { actionClass: "ANYTHING", effectiveMode: "EXECUTE" }),
      outcome(), old("e", { callId: "c1", actionClass: "WRITE_LOW", effectiveMode: "EXECUTE" })]).daily;
    expect([toolExecutes.DEPLOY, toolExecutes.WRITE_LOW]).toEqual([2, 1]);
  });
});

describe("the records of a workspace", () => {
  let workspace: string;
  beforeEach(() => {
    workspace = memoryWorkspace();
    vi.stubEnv("AMC_CREDENTIALS_FILE", join(workspace, "credentials.yaml"));
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  }, LOADED_MS);
  afterEach(() => { lockVault(workspace); cleanupMemoryFixtures(); });

  test("a signed row whose sealed details do not open stops the count and is named", () => {
    const ledger = openLedger(workspace), sessionId = randomUUID();
    try {
      ledger.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
      const id = ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", payload: "x", inline: true, meta: { agentId, __amcProtectedMetaV1: "not sealed" } });
      ledger.sealSession(sessionId);
      const read = () => readBudgetEvents(workspace, ledger);
      expect(read).toThrow(BudgetEvidenceIntegrityError);
      expect(read).toThrow(`did not authenticate (row ${id})`);
    } finally { ledger.close(); }
  }, LOADED_MS);

  test("the agent's own number for a day holds in AMC's own agent too, also for what another program did", async () => {
    await saveAgentRules({ workspace, ownerId: "owner-1", checkOwner: () => undefined, expected: null, wish: { agentId, actions: {}, dailyLimits: { WRITE_LOW: 1 }, folder: null } });
    const call: ToolExecution = { workspace, agentId, token: "t1", callId: "c1", actionClass: "WRITE_LOW", effectiveMode: "EXECUTE" } as ToolExecution;
    const ledger = openLedger(workspace);
    try { expect(countHookCall(ledger, { workspace, agentId, actionId: "elsewhere", kinds: ["WRITE_LOW"] })).toBeNull(); } finally { ledger.close(); }
    const counted = readBudgetEvents(workspace).filter(entry => entry.meta_json.includes(AGENT_ACTION_COUNTED));
    expect(counted).toHaveLength(1);
    expect(projectBudgetUsage(counted, agentId, Date.now()).daily.toolExecutes.WRITE_LOW).toBe(1);
    expect(reserveNativeToolBudget(call, "s1")).toContain("allow 1 of these a day (WRITE_LOW)");
    // A kind without a number of its own goes on, and is not taken twice for one call.
    const other = { ...call, actionClass: "READ_ONLY" } as ToolExecution;
    expect(reserveNativeToolBudget(other, "s1")).toBeUndefined();
    expect(reserveNativeToolBudget(other, "s1")).toContain("already reserved");
    expect(reserveNativeToolBudget({ ...other, signal: AbortSignal.abort() }, "s1")).toContain("cancelled before");
  }, LOADED_MS);

  test("a warning about earlier requests is never guessed from settings that cannot be checked", () => {
    expect(nativeUnknownUsageNotice(workspace, agentId)).toBeNull();
    const ledger = openLedger(workspace), sessionId = randomUUID();
    try {
      ledger.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
      ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "llm_request", payload: "x", inline: true, meta: { agentId, request_id: "r1" } });
      ledger.sealSession(sessionId);
    } finally { ledger.close(); }
    expect(nativeUnknownUsageNotice(workspace, agentId)).toMatch(/^1 earlier model request\(s\) for agent default ended without a usage report/);
    writeFileSync(budgetsPath(workspace), "budgets: {}\n");
    expect(nativeUnknownUsageNotice(workspace, agentId)).toBeNull();
  }, LOADED_MS);
});
