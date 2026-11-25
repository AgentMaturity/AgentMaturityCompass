import { randomUUID } from "node:crypto";
import { openLedger } from "../ledger/ledger.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { resolveAgentId } from "../fleet/paths.js";
import { sha256Hex } from "../utils/hash.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import { listReasoningMemoryEntries, reasoningMemoryItemFile, reviewedReasoningMemoryItem, saveReviewedReasoningMemoryItem,
  type ReasoningMemoryItem } from "./reasoningMemory.js";
import { BASELINE_AUDIT_TYPE, BASELINE_SESSION_PREFIX, gateReasoningMemory, itemIntegrityProblem, readMemoryApprovals, REVIEW_AUDIT_TYPE,
  REVIEW_SESSION_PREFIX, type HeldReasoningMemory } from "./reasoningMemoryGate.js";

/**
 * HP-18: a person's review of agent-derived reasoning memory. `amc memory show <id>` prints the item's digest; accept
 * and reject take that digest and refuse when the item on disk is not the one reviewed. The decision is a signed,
 * sealed ledger row (the item digest, never its text) written before the item changes. A signing failure, a changed
 * item or a caller that is not a person at their own terminal refuses; nothing here falls back to accepting.
 */
const BINARY = "amc-memory-review";
const MAX_BASELINE_ITEMS = 2000;

function assertPerson(workspace: string, what: string): void {
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) throw new Error(`A person must ${what} at their own terminal: ${operatorRefusalText(operator)}.`);
  if (process.env.AMC_NO_SIGN === "1") throw new Error("Memory review requires a signed record; unset AMC_NO_SIGN.");
}

/** Items held from loading (pending, unverified active, unreadable), with the reason for each. */
export function listHeldReasoningMemory(workspace: string, agentId?: string): HeldReasoningMemory[] {
  const agent = resolveAgentId(workspace, agentId ?? "default");
  return gateReasoningMemory(workspace, agent, listReasoningMemoryEntries(workspace, agent)).held;
}

export function reviewReasoningMemory(input: { workspace: string; agentId?: string; memoryId: string; reviewedSha256: string; decision: "accept" | "reject" }):
  { item: ReasoningMemoryItem; auditEventId: string } {
  assertPerson(input.workspace, "review memory");
  if (!/^[a-f0-9]{64}$/.test(input.reviewedSha256)) throw new Error("Give the item digest that amc memory show printed (64 hex characters).");
  const agentId = resolveAgentId(input.workspace, input.agentId ?? "default");
  const file = reasoningMemoryItemFile(input.workspace, agentId, input.memoryId);
  const entry = listReasoningMemoryEntries(input.workspace, agentId).find((candidate) => candidate.file === file);
  const item = entry?.item;
  if (!item || item.memoryId !== input.memoryId || item.agentId !== agentId) throw new Error(`Memory item ${input.memoryId} was not found or cannot be read.`);
  if (item.status !== "pending") throw new Error(`Memory item ${item.memoryId} is ${item.status}, not pending review.`);
  if (item.itemSha256 !== input.reviewedSha256) throw new Error(`Memory item ${item.memoryId} is not the item you reviewed (its digest is now ${item.itemSha256}). Show it again.`);
  const problem = itemIntegrityProblem(input.workspace, file, item);
  if (problem) throw new Error(`Memory item ${item.memoryId} cannot be reviewed: ${problem}.`);
  const updated = reviewedReasoningMemoryItem(item, input.decision);
  const auditEventId = signRow(input.workspace, REVIEW_SESSION_PREFIX, { auditType: REVIEW_AUDIT_TYPE, subjectId: item.memoryId, agentId,
    decision: input.decision, reviewedSha256: item.itemSha256, itemSha256: updated.itemSha256, fingerprint: item.fingerprint, summarySha256: sha256Hex(item.summary) });
  return { item: saveReviewedReasoningMemoryItem(input.workspace, item.itemSha256, updated), auditEventId };
}

/**
 * The one-time, person-run list of the items that were active before the gate. Only active items whose digest and
 * signature check out are listed; the person should read them first (amc memory retrieve --pending). Refuses when a
 * list for this agent already exists, so a later item can never join it.
 */
export function recordExistingReasoningMemory(workspace: string, agentId?: string): { items: Array<{ memoryId: string; itemSha256: string }>; auditEventId: string } {
  assertPerson(workspace, "record the existing memory list");
  const agent = resolveAgentId(workspace, agentId ?? "default");
  if (readMemoryApprovals(workspace).baselineAgents.has(agent)) throw new Error(`A list of pre-gate memory items for ${agent} was already recorded.`);
  const items = listReasoningMemoryEntries(workspace, agent)
    .flatMap(({ file, item }) => item && item.status === "active" && item.agentId === agent && !itemIntegrityProblem(workspace, file, item)
      ? [{ memoryId: item.memoryId, itemSha256: item.itemSha256 }] : []);
  if (items.length > MAX_BASELINE_ITEMS) throw new Error(`More than ${MAX_BASELINE_ITEMS} active items; review them one by one instead.`);
  return { items, auditEventId: signRow(workspace, BASELINE_SESSION_PREFIX, { auditType: BASELINE_AUDIT_TYPE, subjectId: agent, agentId: agent, items }) };
}

function signRow(workspace: string, prefix: string, meta: Record<string, unknown>): string {
  const ledger = openLedger(workspace);
  try {
    return runImmediateTransaction(ledger.db, () => {
      const sessionId = `${prefix}${randomUUID()}`;
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: BINARY, binarySha256: sha256Hex(BINARY) });
      const entry = ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit", meta: { ...meta, source: "ops", trustTier: "OBSERVED" } });
      ledger.sealSession(sessionId);
      return entry.id;
    });
  } finally {
    ledger.close();
  }
}
