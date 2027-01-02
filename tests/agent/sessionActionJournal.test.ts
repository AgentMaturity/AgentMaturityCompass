import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { openActionJournal, type ActionJournal } from "../../src/actions/actionJournal.js";
import { bindAuthorization } from "../../src/actions/authorize.js";
import { recordedExecutionStatus, sessionJournal } from "../../src/execution/executionStatus.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { closeSqlitePool } from "../../src/storage/sqlitePool.js";
import type { ToolExecution } from "../../src/tools/toolTypes.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { FAULT_ARGUMENTS, PAYMENT_TOOL, prepareFaultWorkspace } from "../helpers/actionFaults.js";
import { workspaceKeyTrust } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
const FAILED = { states: ["integrity_failed"], recheckFailures: [], actions: [] };
const roots: string[] = [];
const closePool = (ws: string) => closeSqlitePool(`ledger:${resolve(ws)}:${join(ws, ".amc", "evidence.sqlite")}`);
afterEach(() => {
  for (const root of roots.splice(0)) {
    const ws = join(root, "workspace");
    closePool(ws);
    lockVault(ws);
    rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function folder(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-action-list-")));
  roots.push(root);
  mkdirSync(join(root, "workspace"));
  return root;
}

function workspace(): string {
  const root = folder();
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_LEDGER_SQLITE_POOL_SIZE", "1");
  return prepareFaultWorkspace(join(root, "workspace"));
}

function payment(ws: string, journal: ActionJournal, sessionId: string, dispatched: boolean) {
  const callId = `call-${randomUUID()}`;
  const execution: ToolExecution = { token: randomUUID(), callId, rootCallId: callId, parentToken: null, workspace: ws, name: PAYMENT_TOOL,
    agentId: "default", actionClass: "FINANCIAL", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: { ...FAULT_ARGUMENTS[PAYMENT_TOOL] } };
  const bound = bindAuthorization(execution, { sessionId });
  if (!bound.ok) throw new Error(bound.reason);
  const { executionId, idempotencyKey } = bound.record;
  journal.request({ executionId, agentId: "default", toolName: PAYMENT_TOOL, actionClass: "FINANCIAL", sessionId, callId,
    parentExecutionId: null, idempotencyKey });
  if (dispatched) {
    journal.authorize(executionId, bound.digest);
    journal.start(executionId, bound.record);
    journal.complete(executionId, { effect: "applied", outcomeDigest: sha256Hex("paid"), externalRef: null, reasonCode: "paid" });
  } else journal.deny(executionId, "authorization_denied:purpose_violation,budget_exceeded");
  return { executionId, callId };
}

test("a trusted action list names what was dispatched, and leaves a refused call without a claimed tool", () => {
  const ws = workspace(), sessionId = `session-${randomUUID()}`;
  const journal = openActionJournal(ws);
  let paid: ReturnType<typeof payment>, refused: ReturnType<typeof payment>;
  try {
    payment(ws, journal, `other-${randomUUID()}`, true);
    paid = payment(ws, journal, sessionId, true);
    refused = payment(ws, journal, sessionId, false);
  } finally { journal.close(); }

  const listed = sessionJournal(ws, sessionId, workspaceKeyTrust(ws));
  expect(listed.states).toEqual(["completed", "denied"]);
  expect(listed.recheckFailures).toEqual(["purpose_violation", "budget_exceeded"]);
  expect(listed.actions).toHaveLength(2);
  expect(listed.actions.find(action => action.executionId === paid.executionId)).toMatchObject({ state: "completed", callId: paid.callId,
    agentId: "default", toolName: PAYMENT_TOOL, actionClass: "FINANCIAL", argumentsDigest: expect.stringMatching(/^[a-f0-9]{64}$/), reconciled: false });
  // Only the signed intent of a dispatched action proves its tool. A refused call has none.
  expect(listed.actions.find(action => action.executionId === refused.executionId)).toMatchObject({ state: "denied", callId: refused.callId,
    toolName: null, actionClass: null, argumentsDigest: null });
  expect(sessionJournal(ws, sessionId).actions).toEqual([]);

  const edit = (sql: string, ...values: unknown[]) => {
    const ledger = openLedger(ws);
    try { expect(ledger.db.prepare(sql).run(...values).changes).toBe(1); } finally { ledger.close(); }
  };
  // The index is unsigned: a changed argument or a hidden call must never be listed as the recorded one.
  edit("UPDATE action_executions SET intent_json = json_set(intent_json, '$.argumentsDigest', ?) WHERE execution_id = ?",
    "f".repeat(64), paid.executionId);
  expect(sessionJournal(ws, sessionId, workspaceKeyTrust(ws))).toEqual(FAILED);
  edit("UPDATE action_executions SET intent_json = '{' WHERE execution_id = ?", paid.executionId);
  expect(sessionJournal(ws, sessionId, workspaceKeyTrust(ws))).toEqual(FAILED);
}, LOADED_MS);

test("no ledger means nothing was journaled, but an unreadable ledger is an integrity failure", () => {
  const ws = join(folder(), "workspace");
  expect(sessionJournal(ws, "missing")).toEqual({ states: [], recheckFailures: [], actions: [] });
  mkdirSync(join(ws, ".amc"));
  writeFileSync(join(ws, ".amc", "evidence.sqlite"), "not a database, only some text ".repeat(200));
  expect(sessionJournal(ws, "missing")).toEqual(FAILED);
  expect(recordedExecutionStatus(ws, "missing", false).phases).toEqual({ admission: "pending", "model-completion": "unknown",
    "side-effect-completion": "failed", "evidence-verification": "failed" });
}, LOADED_MS);

test("a session nobody recorded is still pending, and a ledger without a journal has no actions", () => {
  const ws = workspace(), sessionId = `session-${randomUUID()}`;
  expect(recordedExecutionStatus(ws, sessionId, null).phases).toMatchObject({ admission: "pending", "model-completion": "pending" });
  const ledger = openLedger(ws);
  try { ledger.db.exec("DROP TABLE action_transitions; DROP TABLE action_executions"); } finally { ledger.close(); }
  expect(sessionJournal(ws, sessionId)).toEqual({ states: [], recheckFailures: [], actions: [] });
}, LOADED_MS);
