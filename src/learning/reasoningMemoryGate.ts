import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { normalizeAgentId } from "../fleet/paths.js";
import { openLedger, verifyEvidenceEventIntegrity } from "../ledger/ledger.js";
import { MEMORY_REVIEW_BINARY } from "../ledger/ledgerSessionTransactions.js";
import { captureHeadMarks, checkCapturedHead, sqliteStoreHistory, workspaceIdentity } from "../session/ledgerHeadAnchor.js";
import { artifactSigPath, readAndVerifyArtifactFileSignature } from "../lifecycle/artifactSignature.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { EvidenceEvent } from "../types.js";
import type { ReasoningMemoryItem } from "./reasoningMemory.js";

/**
 * HP-18 load gate. An item file's `status` is not trusted: the agent's folder is writable by whoever can write `.amc`.
 * An item loads only when (1) its fields hash to its `itemSha256`, (2) its artifact signature verifies when it has a
 * `.sig` file, and (3) a signed, sealed ledger row names this agent, memory ID and digest: a person's accept
 * (REVIEW_AUDIT_TYPE) or the one-time person-run list of items that existed before the gate (BASELINE_AUDIT_TYPE).
 * Everything else, including an unreadable file or unverifiable records, is held and listed, never loaded.
 */
export const REVIEW_AUDIT_TYPE = "REASONING_MEMORY_REVIEW";
export const NATIVE_REMOVAL = "REASONING_MEMORY_NATIVE_REMOVED";
export const BASELINE_AUDIT_TYPE = "REASONING_MEMORY_BASELINE";
export const REVIEW_SESSION_PREFIX = "memory-review-";
export const BASELINE_SESSION_PREFIX = "memory-baseline-";
const MAX_ROWS = 20_000;
const MAX_ROW_BYTES = 1024 * 1024;
/** Item files are read without following a link and only up to this size; anything else is held as unreadable. */
export const MAX_ITEM_BYTES = 1024 * 1024;
const MAX_SIG_BYTES = 64 * 1024;
export const MISPLACED_REASON = "the item's ID or agent does not match its file name and folder";

/**
 * An item belongs in the file it was read from only when its ID is one AMC writes, the file is named after it and it
 * names this agent. Anything else (a copy under another name or in another agent's folder, an ID that climbs out of the
 * folder) is never loaded, merged or re-saved, because saving builds the path from those fields.
 */
export function itemBelongsTo(agentId: string, file: string, item: ReasoningMemoryItem): boolean {
  if (!/^mem_[a-f0-9]{16}$/.test(item.memoryId) || basename(file) !== `${item.memoryId}.json`) return false;
  try { return normalizeAgentId(item.agentId) === agentId; } catch { return false; }
}

export interface HeldReasoningMemory { memoryId: string | null; file: string; status: string; reason: string; item: ReasoningMemoryItem | null }
export interface ReasoningMemoryEntry { file: string; item: ReasoningMemoryItem | null }

/** The digest the writer stores: every field but itemSha256 and signaturePath. */
function reasoningMemoryDigest(item: ReasoningMemoryItem): string {
  const { itemSha256: _digest, signaturePath: _sig, ...rest } = item;
  return sha256Hex(canonicalize(rest));
}

/**
 * `approved`: per agent and memory ID, the digest the newest signed decision approved, or null when that decision was a
 * reject. Rows are applied in ledger order, so a later reject, or a later accept or baseline entry naming another
 * digest, cancels every earlier approval of that memory ID.
 */
export const NATIVE_MEMORY_LIMIT = 32;
type Approvals = { approved: Map<string, string | null>; reviewed: Set<string>; baselineAgents: Set<string>;
  nativeReviews: Map<string, Map<string, string>> };
export const approvalKey = (agentId: string, memoryId: string) => `${agentId}\0${memoryId}`;

/** Signed memory rows, verified through the ledger chain up to the newest one. Throws when they cannot be verified. */
export function readMemoryApprovals(workspace: string): Approvals {
  const out: Approvals = { approved: new Map(), reviewed: new Set(), baselineAgents: new Set(), nativeReviews: new Map() };
  if (!existsSync(join(workspace, ".amc", "evidence.sqlite"))) return out; // no ledger: nothing was ever approved
  const ledger = openLedger(workspace, { readonly: true });
  try {
    // Only rows in sessions the review signer started count: the ledger refuses any other writer a session there, and
    // a row some older build let another writer add (it cannot carry the signer's binary) can neither approve nor hold.
    const rows = ledger.db.prepare(
      "SELECT e.id, e.session_id, e.event_type, CASE WHEN length(CAST(e.meta_json AS BLOB)) <= ? THEN e.meta_json ELSE '' END AS meta_json "
      + "FROM evidence_events e JOIN sessions s ON s.session_id = e.session_id "
      + "WHERE (e.session_id GLOB ? OR e.session_id GLOB ?) AND s.binary_path = ? ORDER BY e.rowid LIMIT ?"
    ).all(MAX_ROW_BYTES, `${REVIEW_SESSION_PREFIX}*`, `${BASELINE_SESSION_PREFIX}*`, MEMORY_REVIEW_BINARY, MAX_ROWS + 1) as EvidenceEvent[];
    if (rows.length > MAX_ROWS) throw new Error("too many memory review records to check");
    const head = rows.at(-1);
    if (!head) return out;
    if (!verifyEvidenceEventIntegrity({ ledger, eventId: head.id, requireSealedSession: true }).chain.ok) throw new Error("memory review records do not verify");
    // The chain cannot show that rows after the newest one were cut off (a later reject removed, say); this machine's
    // head mark can. A store that no longer holds what this machine recorded is not trusted for any decision.
    const anchored = checkCapturedHead(captureHeadMarks(workspace, workspaceIdentity(workspace)).sqlite, "sqlite", sqliteStoreHistory(ledger.db));
    if (anchored.status === "store-shorter" || anchored.status === "store-different") throw new Error("the ledger no longer holds evidence this machine recorded");
    for (const row of rows) {
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      if (row.event_type !== "audit" || typeof meta.agentId !== "string") throw new Error("a memory review record is malformed");
      if (meta.auditType === NATIVE_REMOVAL && row.session_id.startsWith(REVIEW_SESSION_PREFIX)) {
        const window = out.nativeReviews.get(meta.agentId);
        if (typeof meta.subjectId !== "string" || typeof meta.reviewEventId !== "string" ||
            window?.get(meta.subjectId) !== meta.reviewEventId) throw new Error("a native removal does not match its review");
        window.delete(meta.subjectId);
      } else if (meta.auditType === REVIEW_AUDIT_TYPE && row.session_id.startsWith(REVIEW_SESSION_PREFIX)) {
        if (typeof meta.subjectId !== "string" || (meta.decision !== "accept" && meta.decision !== "reject")) throw new Error("a memory review record is malformed");
        // The newest decision wins: a reject cancels, an accept replaces any earlier digest.
        out.reviewed.add(approvalKey(meta.agentId, meta.subjectId));
        // Replay in ledger order. A deletion must never bring an older evicted item back into recall.
        const window = out.nativeReviews.get(meta.agentId);
        window?.delete(meta.subjectId);
        if (meta.decision === "accept" && meta.nativeRecall === true) {
          const recent = window ?? new Map<string, string>();
          recent.set(meta.subjectId, row.id);
          if (recent.size > NATIVE_MEMORY_LIMIT) recent.delete(recent.keys().next().value!);
          out.nativeReviews.set(meta.agentId, recent);
        }
        out.approved.set(approvalKey(meta.agentId, meta.subjectId), meta.decision === "accept" && typeof meta.itemSha256 === "string" ? meta.itemSha256 : null);
      } else if (meta.auditType === BASELINE_AUDIT_TYPE && row.session_id.startsWith(BASELINE_SESSION_PREFIX) && Array.isArray(meta.items)) {
        out.baselineAgents.add(meta.agentId);
        for (const entry of meta.items as Array<{ memoryId?: unknown; itemSha256?: unknown }>) {
          // A person's per-item decision always outranks the list: an entry never changes a memory ID a review row decided.
          if (typeof entry.memoryId === "string" && typeof entry.itemSha256 === "string" && !out.reviewed.has(approvalKey(meta.agentId, entry.memoryId))) {
            out.approved.set(approvalKey(meta.agentId, entry.memoryId), entry.itemSha256);
          }
        }
      } else {
        throw new Error("a memory review record is malformed");
      }
    }
    return out;
  } finally {
    ledger.close();
  }
}

/** Why an active item's own bytes cannot be trusted, or null: digest and (when present) artifact signature. */
export function itemIntegrityProblem(workspace: string, file: string, item: ReasoningMemoryItem): string | null {
  if (reasoningMemoryDigest(item) !== item.itemSha256) return "the item does not match its own digest (edited after it was written)";
  if (!existsSync(artifactSigPath(file))) return null;
  const signature = verifyItemSignature(workspace, file);
  return signature.valid ? null : `the item's artifact signature does not verify (${signature.reason ?? "invalid"})`;
}

const verifyItemSignature = (workspace: string, file: string) => readAndVerifyArtifactFileSignature({ workspace, path: file,
  artifactKind: "reasoning-memory-item", maxArtifactBytes: MAX_ITEM_BYTES, maxSignatureBytes: MAX_SIG_BYTES });

/** Split an agent's item files into the ones that may load and the ones held, with the reason for each. */
export function gateReasoningMemory(workspace: string, agentId: string, entries: readonly ReasoningMemoryEntry[]):
  { loadable: ReasoningMemoryItem[]; held: HeldReasoningMemory[] } {
  const loadable: ReasoningMemoryItem[] = [];
  const held: HeldReasoningMemory[] = [];
  let approvals: Approvals | null = null;
  let approvalError: string | null = null;
  try { approvals = readMemoryApprovals(workspace); } catch (error) { approvalError = error instanceof Error ? error.message : String(error); }
  for (const { file, item } of entries) {
    if (!item) { held.push({ memoryId: null, file, status: "unreadable", reason: "the item file cannot be read or parsed", item: null }); continue; }
    if (!itemBelongsTo(agentId, file, item)) {
      if (item.status === "pending" || item.status === "active") held.push({ memoryId: item.memoryId, file, status: "misplaced", reason: MISPLACED_REASON, item });
      continue;
    }
    if (item.status === "pending") { held.push({ memoryId: item.memoryId, file, status: "pending", reason: "waiting for a person's review", item }); continue; }
    if (item.status !== "active") continue; // rejected, expired and merged items never load and need no review.
    const hold = (reason: string) => held.push({ memoryId: item.memoryId, file, status: "active-unverified", reason, item });
    const problem = itemIntegrityProblem(workspace, file, item);
    if (problem) { hold(problem); continue; }
    if (!approvals) { hold(`the signed review records could not be checked: ${approvalError}`); continue; }
    const approved = approvals.approved.get(approvalKey(agentId, item.memoryId));
    if (approved === item.itemSha256) { loadable.push(item); continue; }
    hold(approved === null ? "the newest signed decision for this item is a reject"
      : approved !== undefined ? "the newest signed approval of this item names another digest"
      : approvals.baselineAgents.has(agentId) ? "no signed acceptance names this item and digest"
      : "no signed acceptance names this item and digest, and no list of pre-gate items was recorded (amc memory retrieve --record-existing)");
  }
  return { loadable, held };
}

/** True only when the item has an artifact signature file that verifies against the workspace key. */
export function hasVerifyingSignature(workspace: string, file: string): boolean {
  return existsSync(artifactSigPath(file)) && verifyItemSignature(workspace, file).valid;
}
