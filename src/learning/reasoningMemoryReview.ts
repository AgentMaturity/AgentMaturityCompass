import { getMode } from "../mode/mode.js";
import { checkStudioPassword, sessionSigner, transportRefusal, type SigningRequest } from "../studio/studioPassword.js";
import { randomUUID } from "node:crypto";
import { refreshNativeMemory } from "./nativeMemory.js";
import { openLedger } from "../ledger/ledger.js";
import { claimMemoryReviewSessionCapability, MEMORY_REVIEW_BINARY, runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { resolveAgentId } from "../fleet/paths.js";
import { recordLedgerHead } from "../session/ledgerHeadAnchor.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { visibleApprovalName } from "../utils/terminalEscape.js";
import { agentMarker, interactiveOperator, operatorRefusalText, type OperatorFactor } from "../vault/operatorContext.js";
import { listReasoningMemoryEntries, reasoningMemoryItemFile, reviewedReasoningMemoryItem, saveReviewedReasoningMemoryItem,
  type ReasoningMemoryItem } from "./reasoningMemory.js";
import { BASELINE_AUDIT_TYPE, BASELINE_SESSION_PREFIX, approvalKey, gateReasoningMemory, hasVerifyingSignature, itemBelongsTo, itemIntegrityProblem,
  MISPLACED_REASON, NATIVE_REMOVAL, readMemoryApprovals, REVIEW_AUDIT_TYPE, REVIEW_SESSION_PREFIX, type HeldReasoningMemory } from "./reasoningMemoryGate.js";

/**
 * HP-18: a person's review of agent-derived reasoning memory. `amc memory show <id>` prints the item's digest; accept
 * and reject take that digest and refuse when the item on disk is not the one reviewed. The decision is a signed,
 * sealed ledger row (the item digest, never its text) written before the item changes. A signing failure, a changed
 * item or a caller without a terminal check or a fresh owner password stops the review.
 */
/** Only this module may open `memory-review-` and `memory-baseline-` ledger sessions (claimed once, kept private). */
const SESSION_CAPABILITY = claimMemoryReviewSessionCapability();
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

type Review = { workspace: string; agentId?: string; memoryId: string; reviewedSha256: string; decision: "accept" | "reject" };
type Reviewed = { item: ReasoningMemoryItem; auditEventId: string };
type StudioFactor = { how: "studio-password"; user: string; userId: string; failedAttempts: number };

export function reviewReasoningMemory(input: Review & { factor: OperatorFactor }): Reviewed {
  assertPerson(input.workspace, "review memory");
  return applyReview(input);
}

export function studioReviewAllowed(workspace: string): boolean {
  return getMode(workspace) !== "agent" && agentMarker() === null && process.env.AMC_NO_SIGN !== "1";
}

/** Whether a page shows every character of a note. One with hidden characters is accepted in a terminal, which writes them out. */
export function noteShownWhole(summary: string): boolean {
  return visibleApprovalName(summary.replace(/[\n\t]/g, ""));
}
class HiddenNoteText extends Error {}

/** The actor is derived from the live cookie and the password check. A caller cannot supply a Studio factor. */
export function reviewMemoryInStudio(ctx: SigningRequest, ownerId: string, input: Omit<Review, "workspace">, password: string):
  { auditEventId: string } | { status: 403 | 409 | 429; code: string; error: string; retry?: number } {
  const signer = sessionSigner(ctx);
  const headers = ctx.req.headers;
  if (!signer || signer.userId !== ownerId || ownerId === "local-demo" || signer.roles.includes("AGENT") || !signer.roles.includes("OWNER")
    || !studioReviewAllowed(ctx.workspace) || ["authorization", "x-amc-admin-token", "x-amc-agent-token", "x-amc-lease", "x-api-key"].some(h => headers[h] !== undefined))
    return { status: 403, code: "OWNER_REQUIRED", error: "Sign in as a local workspace owner to review memory." };
  if (transportRefusal(ctx)) return { status: 403, code: "TLS_REQUIRED", error: "Use HTTPS or open AMC on this computer." };
  const checked = checkStudioPassword(ctx, signer, password, input.memoryId);
  if ("gate" in checked) return { status: 429, code: "SIGNING_THROTTLED", error: "Too many attempts. Wait before trying again.", retry: checked.gate.retryAfterSeconds };
  if ("attempt" in checked || !checked.roles.includes("OWNER") || checked.roles.includes("AGENT"))
    return { status: 403, code: "PASSWORD_REFUSED", error: "AMC could not confirm your owner password. Nothing was signed." };
  try {
    const { auditEventId } = applyReview({ ...input, workspace: ctx.workspace,
      factor: { how: "studio-password", user: signer.username, userId: signer.userId, failedAttempts: checked.failedAttempts } });
    return { auditEventId };
  } catch (error) {
    if (!(error instanceof HiddenNoteText)) throw error;
    return { status: 409, code: "MEMORY_HIDDEN_TEXT", error: "This note has characters that a page does not show. Read it in a terminal with amc memory show, or reject it here." };
  }
}

function applyReview(input: Review & { factor: OperatorFactor | StudioFactor }): Reviewed {
  if (!/^[a-f0-9]{64}$/.test(input.reviewedSha256)) throw new Error("Give the item digest that amc memory show printed (64 hex characters).");
  const agentId = resolveAgentId(input.workspace, input.agentId ?? "default");
  const file = reasoningMemoryItemFile(input.workspace, agentId, input.memoryId);
  const entry = listReasoningMemoryEntries(input.workspace, agentId).find((candidate) => candidate.file === file);
  const item = entry?.item;
  if (!item || item.memoryId !== input.memoryId || item.agentId !== agentId) throw new Error(`Memory item ${input.memoryId} was not found or cannot be read.`);
  // An active item that does not load (written before the gate, without a verifying signature) is accepted one by one too.
  if (input.factor.how === "studio-password" && (item.status !== "pending" || !(Date.parse(item.expiresAt) > Date.now())))
    throw new Error("It changed while you were reading. Open it again.");
  if (item.status !== "pending" && item.status !== "active") throw new Error(`Memory item ${item.memoryId} is ${item.status}, not pending or active.`);
  if (item.itemSha256 !== input.reviewedSha256) throw new Error(`Memory item ${item.memoryId} is not the item you reviewed (its digest is now ${item.itemSha256}). Show it again.`);
  const problem = itemIntegrityProblem(input.workspace, file, item);
  if (problem) throw new Error(`Memory item ${item.memoryId} cannot be reviewed: ${problem}.`);
  if (input.factor.how === "studio-password" && input.decision === "accept" && !noteShownWhole(item.summary)) throw new HiddenNoteText();
  const updated = reviewedReasoningMemoryItem(item, input.decision);
  const native = item.allowedConsumers.includes("native");
  const auditEventId = signRow(input.workspace, REVIEW_SESSION_PREFIX, { auditType: REVIEW_AUDIT_TYPE, subjectId: item.memoryId, agentId,
    ...(native ? { nativeRecall: input.decision === "accept" } : {}),
    decision: input.decision, reviewedSha256: item.itemSha256, itemSha256: updated.itemSha256, fingerprint: item.fingerprint, summarySha256: sha256Hex(item.summary),
    actor: input.factor });
  const saved = saveReviewedReasoningMemoryItem(input.workspace, item.itemSha256, updated);
  if (native) {
    try { refreshNativeMemory(input.workspace, agentId); }
    catch (cause) { throw new Error(`Review recorded as ${auditEventId}, but the native memory file could not be refreshed.`, { cause }); }
  }
  return { item: saved, auditEventId };
}

/** Personal history uses the same verified review sessions as recall, with no note text. */
export function studioMemoryDecisions(workspace: string, userId: string): Array<{
  memoryId: string; agentId: string; ts: number; decision: "accept" | "reject";
}> {
  const { reviewed } = readMemoryApprovals(workspace);
  if (!reviewed.size) return [];
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const rows = ledger.db.prepare("SELECT e.ts, e.meta_json FROM evidence_events e JOIN sessions s ON s.session_id = e.session_id " +
      "WHERE e.session_id GLOB ? AND s.binary_path = ? AND e.event_type = 'audit' ORDER BY e.rowid")
      .all(REVIEW_SESSION_PREFIX + "*", MEMORY_REVIEW_BINARY) as { ts: number; meta_json: string }[];
    return rows.flatMap(row => {
      const meta = JSON.parse(row.meta_json) as { actor?: { userId?: string; how?: string }; auditType?: string; agentId: string;
        subjectId: string; decision: "accept" | "reject" };
      return meta.auditType === REVIEW_AUDIT_TYPE && meta.actor?.how === "studio-password" && meta.actor.userId === userId &&
        reviewed.has(approvalKey(meta.agentId, meta.subjectId))
        ? [{ agentId: meta.agentId, memoryId: meta.subjectId, ts: row.ts, decision: meta.decision }] : [];
    });
  } finally { ledger.close(); }
}

export interface ExistingMemoryList {
  agentId: string;
  /** sha256 of the canonical [{ memoryId, itemSha256 }] list: what the person passes back to sign. */
  listSha256: string;
  /** The listed items in full: `itemSha256` covers every field, so the list digest binds exactly what is shown. */
  items: ReasoningMemoryItem[];
  /** Active items left off the list, with why; each needs its own accept. */
  excluded: Array<{ memoryId: string; itemSha256: string; reason: string }>;
}

/**
 * The list `--record-existing` would sign: active items of this agent whose digest checks out and whose artifact
 * signature verifies. Items without a verifying signature are left off and need a per-item accept.
 */
export function previewExistingReasoningMemory(workspace: string, agentId?: string): ExistingMemoryList {
  const agent = resolveAgentId(workspace, agentId ?? "default");
  const items: ExistingMemoryList["items"] = [];
  const excluded: ExistingMemoryList["excluded"] = [];
  const { reviewed } = readMemoryApprovals(workspace); // unverifiable records refuse the listing
  for (const { file, item } of listReasoningMemoryEntries(workspace, agent)) {
    if (!item || item.status !== "active") continue;
    const problem = !itemBelongsTo(agent, file, item) ? MISPLACED_REASON
      : reviewed.has(approvalKey(agent, item.memoryId)) ? "a person already decided this item; the list never overrides that decision"
      : itemIntegrityProblem(workspace, file, item)
      ?? (hasVerifyingSignature(workspace, file) ? null : "the item has no verifying artifact signature; accept it on its own");
    if (problem) excluded.push({ memoryId: item.memoryId, itemSha256: item.itemSha256, reason: problem });
    else items.push(item);
  }
  items.sort((a, b) => a.memoryId.localeCompare(b.memoryId));
  const listSha256 = sha256Hex(canonicalize(items.map(({ memoryId, itemSha256 }) => ({ memoryId, itemSha256 }))));
  return { agentId: agent, listSha256, items, excluded };
}

/**
 * Signs the one-time list of pre-gate items, only when the list on disk still hashes to `listSha256`, the digest the
 * person read with the preview. Refuses when a list for this agent already exists, so a later item can never join it.
 */
export function recordExistingReasoningMemory(workspace: string, agentId: string | undefined, listSha256: string, factor: OperatorFactor): ExistingMemoryList & { auditEventId: string } {
  assertPerson(workspace, "record the existing memory list");
  if (!/^[a-f0-9]{64}$/.test(listSha256)) throw new Error("Give the list digest that amc memory retrieve --record-existing printed (64 hex characters).");
  const list = previewExistingReasoningMemory(workspace, agentId);
  if (readMemoryApprovals(workspace).baselineAgents.has(list.agentId)) throw new Error(`A list of pre-gate memory items for ${list.agentId} was already recorded.`);
  if (list.listSha256 !== listSha256) throw new Error(`The items on disk changed since you read the list (its digest is now ${list.listSha256}). Read it again.`);
  if (list.items.length > MAX_BASELINE_ITEMS) throw new Error(`More than ${MAX_BASELINE_ITEMS} active items; review them one by one instead.`);
  const items = list.items.map(({ memoryId, itemSha256 }) => ({ memoryId, itemSha256 }));
  return { ...list, auditEventId: signRow(workspace, BASELINE_SESSION_PREFIX, { auditType: BASELINE_AUDIT_TYPE, subjectId: list.agentId,
    agentId: list.agentId, listSha256, items, actor: factor }) };
}

/** Withdraw exactly one native grant. This can neither approve an item nor change a terminal review for another consumer. */
export function removeNativeRecall(workspace: string, agentId: string, memoryId: string, reviewEventId: string, ownerId: string) {
  if (process.env.AMC_NO_SIGN === "1" || !ownerId) throw new Error("A signed removal requires a Studio owner.");
  const auditEventId = signRow(workspace, REVIEW_SESSION_PREFIX, {
    auditType: NATIVE_REMOVAL, subjectId: memoryId, agentId, reviewEventId, actor: { userId: ownerId, source: "studio" }
  }, () => {
    // Compare under the same writer lock as the receipt. A stale tab must never revoke a newer acceptance.
    if (readMemoryApprovals(workspace).nativeReviews.get(agentId)?.get(memoryId) !== reviewEventId) {
      throw new Error("The selected acceptance is no longer current.");
    }
  });
  try { refreshNativeMemory(workspace, agentId); }
  catch { return { auditEventId, refreshed: false }; }
  return { auditEventId, refreshed: true };
}

function signRow(workspace: string, prefix: string, meta: Record<string, unknown>, beforeSign?: () => void): string {
  const ledger = openLedger(workspace);
  try {
    return runImmediateTransaction(ledger.db, () => {
      beforeSign?.();
      const sessionId = `${prefix}${randomUUID()}`;
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: MEMORY_REVIEW_BINARY, binarySha256: sha256Hex(MEMORY_REVIEW_BINARY),
        capability: SESSION_CAPABILITY });
      const entry = ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit", meta: { ...meta, source: "ops", trustTier: "OBSERVED" } });
      ledger.sealSession(sessionId);
      return entry.id;
    });
  } finally {
    // The seal inside the transaction cannot raise this machine's head mark (the row was not committed yet); raise it
    // now, so a decision cut off the end of the ledger later is seen by the gate.
    recordLedgerHead(workspace, "sqlite");
    ledger.close();
  }
}
