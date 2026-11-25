import { randomUUID } from "node:crypto";
import { openLedger } from "../ledger/ledger.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { sha256Hex } from "../utils/hash.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import { applyReasoningMemoryReview, listReasoningMemoryItems, loadReasoningMemoryItem, recomputedReasoningMemorySha256,
  type ReasoningMemoryItem } from "./reasoningMemory.js";

/**
 * HP-18: a person's review of agent-derived reasoning memory. A new writeback is held as "pending" and never retrieved;
 * `amc memory show <id> --accept|--reject` records the decision as a signed ledger row (audit type
 * REASONING_MEMORY_REVIEW, the item digest and never its text) and only then changes the item. A signing failure,
 * a changed item or a caller that is not a person at their own terminal refuses; nothing here falls back to accepting.
 */
const AUDIT_TYPE = "REASONING_MEMORY_REVIEW";
const BINARY = "amc-memory-review";

export function listPendingReasoningMemory(workspace: string, agentId?: string): ReasoningMemoryItem[] {
  return listReasoningMemoryItems({ workspace, agentId }).filter((item) => item.status === "pending");
}

export function reviewReasoningMemory(input: { workspace: string; agentId?: string; memoryId: string; decision: "accept" | "reject" }):
  { item: ReasoningMemoryItem; auditEventId: string } {
  const operator = interactiveOperator({ workspace: input.workspace });
  if (!operator.ok) throw new Error(`A person must review memory at their own terminal: ${operatorRefusalText(operator)}.`);
  if (process.env.AMC_NO_SIGN === "1") throw new Error("Memory review requires a signed record; unset AMC_NO_SIGN.");
  const item = loadReasoningMemoryItem({ workspace: input.workspace, agentId: input.agentId, selector: input.memoryId });
  if (item.memoryId !== input.memoryId) throw new Error(`Name the memory item by its exact ID (${item.memoryId}).`);
  if (item.status !== "pending") throw new Error(`Memory item ${item.memoryId} is ${item.status}, not pending review.`);
  if (recomputedReasoningMemorySha256(item) !== item.itemSha256) {
    throw new Error(`Memory item ${item.memoryId} does not match its own digest; it was edited after it was written. Reject it by hand or write it again.`);
  }
  const auditEventId = signReview(input.workspace, item, input.decision);
  const current = loadReasoningMemoryItem({ workspace: input.workspace, agentId: item.agentId, selector: item.memoryId });
  return { item: applyReasoningMemoryReview({ workspace: input.workspace, item: current, reviewedSha256: item.itemSha256, decision: input.decision }), auditEventId };
}

function signReview(workspace: string, item: ReasoningMemoryItem, decision: "accept" | "reject"): string {
  const ledger = openLedger(workspace);
  try {
    return runImmediateTransaction(ledger.db, () => {
      const sessionId = `memory-review-${randomUUID()}`;
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: BINARY, binarySha256: sha256Hex(BINARY) });
      const entry = ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit",
        meta: { auditType: AUDIT_TYPE, source: "ops", trustTier: "OBSERVED", subjectId: item.memoryId, agentId: item.agentId,
          decision, itemSha256: item.itemSha256, fingerprint: item.fingerprint, summarySha256: sha256Hex(item.summary) } });
      ledger.sealSession(sessionId);
      return entry.id;
    });
  } finally {
    ledger.close();
  }
}
