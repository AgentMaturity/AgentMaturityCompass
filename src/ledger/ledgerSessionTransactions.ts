import type Database from "better-sqlite3";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import type { AppendEvidenceInput } from "./ledger.js";
import { assertSessionWriteAllowed, hasSessionWriter, SESSION_WRITER_META, SessionWriterRefused } from "../session/sessionOwnership.js";
import { evidenceWithOpenedMetadata } from "./encryption/ledgerCipher.js";

export function runImmediateTransaction<T>(db: Database.Database, fn: () => T): T {
  // Preserve an admission transaction's immediate lock. A nested ledger append
  // owns only its savepoint; it must never commit or roll back its caller.
  if (db.inTransaction) return db.transaction(fn)();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn(); db.exec("COMMIT"); return result;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* preserve the original failure */ }
    throw error;
  }
}

function lastSessionEvent(workspace: string, db: Database.Database, sessionId: string): EvidenceEvent | null {
  const row = db.prepare("SELECT * FROM evidence_events WHERE session_id = ? ORDER BY rowid DESC LIMIT 1").get(sessionId) as EvidenceEvent | undefined;
  return row ? evidenceWithOpenedMetadata(workspace, row) : null;
}

/** The binary the A4 store (src/a4/a4Store.ts) starts each of its `a4-<projectId>-<seq>` sessions with. */
export const A4_STORE_BINARY = "a4-store";

/** The binary the reasoning memory review (src/learning/reasoningMemoryReview.ts) starts its signed decision sessions with. */
export const MEMORY_REVIEW_BINARY = "amc-memory-review";
export const TASK_QUEUE_BINARY = "amc-task-queue";

/**
 * Reserved session namespaces: each is written only by one module, which starts its sessions as its binary with a
 * capability (a symbol no request body, flag or file can carry). Each module claims its capability once at module load
 * and keeps it private; a second claim is refused, so the owner fails closed rather than share it.
 * - `a4-`: A4 transitions (src/a4/a4Store.ts).
 * - `memory-review-`, `memory-baseline-`: a person's signed memory decisions (HP-18). A row there that another writer
 *   could add (an agent naming the session through the bridge) would hold, or with a forged audit row approve, memory.
 */
const NAMESPACES = [
  { prefixes: ["task-queue-"], binary: TASK_QUEUE_BINARY, code: "TASK_QUEUE_SESSION_RESERVED", owner: "the native task supervisor", capability: null as symbol | null },
  { prefixes: ["a4-"], binary: A4_STORE_BINARY, code: "A4_SESSION_RESERVED", owner: "the A4 store", capability: null as symbol | null },
  { prefixes: ["memory-review-", "memory-baseline-"], binary: MEMORY_REVIEW_BINARY, code: "MEMORY_REVIEW_SESSION_RESERVED", owner: "a person's memory review",
    capability: null as symbol | null }
];

function claim(binary: string): symbol {
  const namespace = NAMESPACES.find((entry) => entry.binary === binary)!;
  if (namespace.capability !== null) throw new Error(`${namespace.code}: the session capability is already claimed`);
  return (namespace.capability = Symbol(binary));
}
export const claimA4SessionCapability = (): symbol => claim(A4_STORE_BINARY);
export const claimMemoryReviewSessionCapability = (): symbol => claim(MEMORY_REVIEW_BINARY);
export const claimTaskQueueSessionCapability = (): symbol => claim(TASK_QUEUE_BINARY);

/**
 * A reserved session is started only as its owner's binary with the owner's capability, and appended to only while it is
 * open and was started that way. Any other session start (`binaryPath` given, whatever string it names) or append in a
 * reserved namespace is refused, whichever route named the session id.
 */
export function assertSessionNamespace(db: Database.Database, sessionId: string, binaryPath?: string, capability?: symbol): void {
  const namespace = NAMESPACES.find((entry) => entry.prefixes.some((prefix) => sessionId.startsWith(prefix)));
  if (!namespace) return;
  const allowed = binaryPath !== undefined
    ? binaryPath === namespace.binary && capability !== undefined && capability === namespace.capability
    : (db.prepare("SELECT binary_path FROM sessions WHERE session_id = ? AND ended_ts IS NULL").get(sessionId) as { binary_path: string | null } | undefined)?.binary_path === namespace.binary;
  if (!allowed) throw new Error(`${namespace.code}: only ${namespace.owner} writes session ${sessionId}`);
}

/** Called inside the existing write transaction, before payload materialization. */
export function assertLedgerSessionAppend(workspace: string, db: Database.Database, input: AppendEvidenceInput): void {
  assertSessionNamespace(db, input.sessionId);
  const record = db.prepare("SELECT * FROM sessions WHERE session_id = ? LIMIT 1").get(input.sessionId) as SessionRecord | undefined;
  assertSessionWriteAllowed(input, lastSessionEvent(workspace, db, input.sessionId), record ?? null);
}

/** Native sessions promise one durable append at a time. Refuse a mixed batch
 * before its first legacy blob can mutate files outside the SQL rollback. */
export function assertLedgerSessionBatch(workspace: string, db: Database.Database, inputs: readonly AppendEvidenceInput[]): void {
  for (const input of inputs) {
    if (input.sessionWriteFence || SESSION_WRITER_META in (input.meta ?? {}) || hasSessionWriter(lastSessionEvent(workspace, db, input.sessionId))) {
      throw new SessionWriterRefused("INVALID_FENCE", "owned native sessions require individual atomic appends");
    }
  }
}
