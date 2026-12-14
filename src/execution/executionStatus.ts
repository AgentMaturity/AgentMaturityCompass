/**
 * The I/O half of the execution contract (P2-13): the receipt states of a session's journaled actions, read from
 * verified receipt chains, and the status every surface reports from them. See ./executionContract.ts.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { actionIntentV1Schema, receiptDigest } from "../actions/receiptStates.js";
import type { TrustContext } from "../trust/trustContext.js";
import { verifyChainIn } from "../actions/actionJournal.js";
import { readAgentRunSummary } from "../agent/runReport.js";
import { openSealedMetadata, hasSealedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../ledger/ledger.js";
import { hasTable } from "../ledger/ledgerSchema.js";
import { deriveExecutionStatus, EVIDENCE_INCOMPLETE, INTEGRITY_FAILED, type ExecutionFacts, type ExecutionStatus } from "./executionContract.js";

/** The pipeline's authorization denials: the binding at admission and the pre-dispatch recheck (src/tools/toolPipeline.ts). */
const AUTHORIZATION_DENIALS = ["authorization_denied:", "recheck_failed:"];

export interface SessionActionHead {
  eventId: string;
  executionId: string;
  state: string;
  callId: string;
  agentId: string;
  toolName: string | null;
  actionClass: string | null;
  argumentsDigest: string | null;
  reconciled: boolean;
}
interface SessionJournal {
  readonly states: readonly string[];
  readonly recheckFailures: readonly string[];
  readonly actions: readonly SessionActionHead[];
}

export function sessionReceipts(workspace: string, sessionId: string) {
  const { states, recheckFailures } = sessionJournal(workspace, sessionId);
  return { states, recheckFailures };
}

/**
 * The verified head state of every execution journaled for `sessionId`, sorted, and the typed authorization failures
 * (`RecheckFailure` codes such as `purpose_violation`) of the ones the authorization step denied: their `denied`
 * receipt's `authorization_denied:<codes>` (binding) or `recheck_failed:<codes>` (pre-dispatch recheck) reason. Executions are found from the index AND
 * from the signed ACTION_STATE rows, so deleting an index row does not hide one; each chain is then verified (hash,
 * link, signature) and a chain that fails is `integrity_failed`, never skipped. A workspace with no ledger or no journal
 * table has journaled nothing. Signatures are checked against the workspace's own keys: a local audit trail.
 */
export function sessionJournal(workspace: string, sessionId: string, trust?: TrustContext): SessionJournal {
  const actions: SessionActionHead[] = [];
  const none = { states: [], recheckFailures: [], actions };
  const failed = { states: [INTEGRITY_FAILED], recheckFailures: [], actions: [] };
  if (!existsSync(join(workspace, ".amc", "evidence.sqlite"))) return none;
  let ledger: ReturnType<typeof openLedger>;
  try { ledger = openLedger(workspace, { readonly: true }); } catch { return failed; }
  try {
    ledger.db.exec("BEGIN"); // One snapshot: the executions found are the ones verified.
    if (!hasTable(ledger.db, "action_executions")) return none;
    const ids = new Set((ledger.db.prepare("SELECT execution_id FROM action_executions WHERE session_id = ?")
      .all(sessionId) as Array<{ execution_id: string }>).map((row) => row.execution_id));
    for (const row of ledger.db.prepare("SELECT id, meta_json FROM evidence_events WHERE event_type = 'audit' AND meta_json LIKE ?")
      .all('%"ACTION_STATE"%') as Array<{ id: string; meta_json: string }>) {
      const opened = hasSealedMetadata(row.meta_json) ? openSealedMetadata(workspace, row.id, row.meta_json) : row.meta_json;
      const meta = JSON.parse(opened) as Record<string, unknown>;
      if (meta.auditType === "ACTION_STATE" && meta.agentSessionId === sessionId && typeof meta.executionId === "string") ids.add(meta.executionId);
    }
    const states: string[] = [], recheckFailures: string[] = [];
    for (const id of ids) {
      const chain = verifyChainIn(ledger, id, trust ? { trust } : {});
      const head = chain.receipts.at(-1);
      if (!chain.ok || !head) { states.push(INTEGRITY_FAILED); continue; }
      const state = head.state === "completed" && !head.evidenceComplete ? EVIDENCE_INCOMPLETE : head.state;
      states.push(state);
      if (trust) {
        // verifyChainIn matched this index's session and call to the signed request in this same transaction.
        const row = ledger.db.prepare(`SELECT e.call_id, e.intent_json, t.evidence_event_id FROM action_executions e
          JOIN action_transitions t USING(execution_id) WHERE e.execution_id=? AND e.session_id=? AND t.seq=?`).get(id, sessionId, head.seq) as
          { call_id: string | null; intent_json: string | null; evidence_event_id: string } | undefined;
        if (!row?.call_id) return failed;
        const intent = row.intent_json === null ? null : actionIntentV1Schema.parse(JSON.parse(row.intent_json));
        if ((intent ? receiptDigest(intent) : null) !== head.intentDigest ||
            (intent && (intent.sessionId !== sessionId || intent.callId !== row.call_id || intent.agentId !== head.agentId || intent.executionId !== id))) return failed;
        actions.push({ eventId: row.evidence_event_id, executionId: id, state, callId: row.call_id, agentId: head.agentId,
          toolName: intent?.toolName ?? null, actionClass: intent?.actionClass ?? null, argumentsDigest: intent?.argumentsDigest ?? null,
          reconciled: chain.receipts.some(receipt => receipt.resolution !== null) });
      }
      const prefix = head.state === "denied" ? AUTHORIZATION_DENIALS.find((p) => head.reasonCode.startsWith(p)) : undefined;
      if (prefix) recheckFailures.push(...head.reasonCode.slice(prefix.length).split(","));
    }
    return { states: states.sort(), recheckFailures, actions };
  } catch {
    return failed; // An unreadable journal is an integrity failure, never "nothing journaled".
  } finally {
    if (ledger.db.inTransaction) ledger.db.exec("COMMIT");
    ledger.close();
  }
}

/** The status a surface reports: its own observations plus the session's verified receipt states. */
export function executionStatusFor(workspace: string, facts: Omit<ExecutionFacts, "receiptStates" | "recheckFailures">): ExecutionStatus {
  const receipts = sessionReceipts(workspace, facts.sessionId);
  return deriveExecutionStatus({ ...facts, receiptStates: receipts.states, recheckFailures: receipts.recheckFailures });
}

/**
 * The status of a recorded session read back cold (`amc agent-loop verify --json`): admission from the session's own
 * rows, the model phase from its latest RECORDED turn ending (rows, not a verdict), and `verified` from the verifier.
 */
export function recordedExecutionStatus(workspace: string, sessionId: string, verified: boolean | null): ExecutionStatus {
  let recorded: ReturnType<typeof readAgentRunSummary> | null = null;
  try { recorded = readAgentRunSummary(workspace, sessionId, "idle"); } catch { /* unreadable rows: the model phase reads unknown */ }
  return executionStatusFor(workspace, { sessionId, admission: recorded === null ? null : recorded.events > 0 ? "admitted" : null,
    turn: recorded === null ? "unreadable" : recorded.endings.at(-1)?.reason ?? null, verified });
}
