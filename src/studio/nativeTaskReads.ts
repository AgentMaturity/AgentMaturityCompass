import { sessionReceipts } from "../execution/executionStatus.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import type { Entry } from "./nativeTaskEntry.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";
import { ChatTooLongError, readNativeTaskProjection, TOO_LONG, type NativeTaskProjection } from "./nativeTaskProjection.js";

/** P0-62: how long reads may keep meeting a moving store (CHANGED) before Studio fails closed and names that cause. */
export const SETTLE_MS = 30_000;
const MOVING = "Committed history was changing while it was read, so no authenticated snapshot is shown yet. Nothing was concluded from a partial read; refresh in a moment.";
export const UNSETTLED = "Committed history kept changing while it was read, for 30 s, so no authenticated snapshot could be taken. Nothing was concluded from a partial read; refresh once writers are quiet.";

/** The last views of this many chats stay in memory, so that a look at a chat where nothing happened does not build it again. */
const KEPT_LOOKS = 4;

export function nativeTaskReads(workspace: string) {
  const looks = new Map<string, NativeTaskProjection>();
  function look(entry: Entry): NativeTaskProjection {
    const { taskId, sessionId, agentId } = entry.descriptor, last = looks.get(taskId);
    looks.delete(taskId); // A refusal keeps nothing.
    const next = readNativeTaskProjection(workspace, sessionId!, agentId, last);
    looks.set(taskId, next);
    if (looks.size > KEPT_LOOKS) looks.delete(looks.keys().next().value!);
    return next;
  }
  /**
   * Read the session's authenticated projection; true only for a fresh, complete read. CHANGED (another writer appended
   * while this read ran) is not unauthenticated evidence (P0-62): the last authenticated snapshot stays for display
   * until SETTLE_MS of continuous change, which fails closed with that cause. Every other refusal fails closed at once.
   * Decisions (dispatch, a turn's outcome, verification, resume) use only fresh reads.
   */
  function refresh(entry: Entry): boolean {
    // The 250 ms display cache belongs to a live writer. A verifier can have populated
    // it after closing the writer. A fresh owner read must still authenticate the store.
    if (!entry.descriptor.sessionId) return false;
    if (entry.client && Date.now() - entry.projectionAt < 250) return entry.projection !== undefined;
    try {
      entry.projection = look(entry);
      entry.receipts = sessionReceipts(workspace, entry.descriptor.sessionId);
      entry.projectionError = undefined; entry.tooLong = undefined; entry.changedSince = undefined;
      // A later read never softens a failed verdict; it only withdraws a positive one whose head moved.
      if (entry.verification !== "failed" && entry.verificationStoreHead !== entry.projection.storeHeadEventHash) entry.verification = "not-verified";
      entry.projectionAt = Date.now();
      return true;
    } catch (error) {
      const moving = error instanceof SessionHistoryRefused && error.code === "CHANGED";
      entry.changedSince = moving ? entry.changedSince ?? Date.now() : undefined;
      if (entry.verification !== "failed") entry.verification = "not-verified";
      entry.verificationStoreHead = undefined;
      if (moving && Date.now() - entry.changedSince! < SETTLE_MS) {
        if (!entry.projection) entry.projectionError = MOVING;
        return false;
      }
      entry.projection = undefined; entry.receipts = undefined;
      entry.tooLong = error instanceof ChatTooLongError;
      entry.projectionError = entry.tooLong ? TOO_LONG : moving ? UNSETTLED : "Committed native evidence could not be authenticated or exceeded the display bound. No transcript or approval is shown. Restore the original evidence and refresh; no alternate history was substituted.";
      return false;
    }
  }
  /** The parts of a chat that stand before this position. The position gives no right: the caller has checked whose chat it is. */
  function earlier(entry: Entry, before: number): NativeTaskProjection["events"] {
    try { return readNativeTaskProjection(workspace, entry.descriptor.sessionId!, entry.descriptor.agentId, undefined, before).events; }
    catch { throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "AMC could not check the earlier part of this chat, so it shows nothing of it. Try again."); }
  }

  /** A fresh read that waits, with bounded backoff, for a moving store to settle (P0-62); false when none was taken. */
  async function settledRefresh(entry: Entry): Promise<boolean> {
    const deadline = Date.now() + SETTLE_MS;
    for (let delay = 25; ; delay = Math.min(delay * 2, 1_000)) {
      entry.projectionAt = 0;
      if (refresh(entry)) return true;
      if (entry.changedSince === undefined || Date.now() + delay > deadline) return false;
      await new Promise(done => setTimeout(done, delay));
    }
  }

  /** A one-use trial cannot resume. Only an authenticated complete ending AND session close
   * can recover a missed close read, never a release, a pending turn or a failed task.
   * This restores the lifecycle flag only. Verification still compares both store heads. */
  async function observedTrialClose(entry: Entry): Promise<boolean> {
    const d = entry.descriptor;
    if (!d.trial || d.closed || d.pendingTurn || d.lastFailure || entry.client || entry.processCleanupConfirmed === false ||
        entry.changedSince !== undefined || !await settledRefresh(entry)) return false;
    return entry.projection?.closed === true && entry.projection.ending === "complete";
  }

  return { refresh, earlier, settledRefresh, observedTrialClose };
}
