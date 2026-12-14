import { statSync } from "node:fs";
import { join } from "node:path";
import { discardDraftDirectory } from "../a4/draftWorktrees.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import type { NativeTaskDescriptors } from "./nativeTaskDescriptors.js";
import type { Entry } from "./nativeTaskEntry.js";
import { authenticatedHistory } from "./nativeTaskProjection.js";
import { taskQueue, type DraftStop, type QueueHead } from "./taskQueueStore.js";

export const reviewWindow = 30 * 60_000;
type Settle = (child: QueueHead) => Promise<DraftStop>;
type Owner = { workspace: string; descriptors: NativeTaskDescriptors; active(id: string): Entry | undefined; stop(entry: Entry): Promise<void> };
const unresolved = (): never => { throw new Error("This draft still needs its authenticated task record."); };

/** A task ID by itself never lets a local supervisor stop an unrelated user task. */
export function settleDraft(hooks: Owner): Settle {
  return async child => {
    const { principalId, draft, input } = child.admission;
    const read = () => {
      const d = hooks.descriptors.read(child.taskId);
      if (d && (!draft || !d.trial || d.agentId !== input.agentId || d.principalId !== principalId ||
          d.submissions[0]?.bodyHash !== draft.inputDigest || d.submissions.length !== 1 || d.tools !== "none")) unresolved();
      return d;
    };
    const owned = hooks.active(child.taskId);
    if (owned) {
      const prior = read();
      if (!prior || owned.descriptor.taskId !== prior.taskId || owned.descriptor.trial?.reviewDigest !== prior.trial!.reviewDigest) unresolved();
      if (owned.state === "verifying" && owned.work) await owned.work;
      if (owned.client || owned.preparation || owned.finishing || owned.work) await hooks.stop(owned);
      if (owned.client || owned.work || owned.preparation || owned.finishing || owned.processCleanupConfirmed === false) unresolved();
    }
    const d = read();
    if (!d?.sessionId) return { sessionId: null, teardown: "not-started" };
    const { events, sealed } = authenticatedHistory(hooks.workspace, d.sessionId, d.agentId);
    if (!sealed) {
      const { readSessionWriter, assertSessionOwnerAvailable } = await import("../session/sessionOwnership.js");
      const last = events.at(-1);
      const writer = last && readSessionWriter(last);
      if (!last || !writer) return unresolved();
      if (writer.state === "released") return { sessionId: d.sessionId, teardown: "released" };
      if (Date.now() <= last.ts + writer.leaseMs) return unresolved();
      assertSessionOwnerAvailable(last);
      return { sessionId: d.sessionId, teardown: "unconfirmed" };
    }
    const end = events.slice().reverse().find(event => event.event_type === "turn/end");
    const complete = !!end && readTurnEndMeta(end.meta_json)?.reason === "complete" && !d.pendingTurn && !d.lastFailure;
    return { sessionId: d.sessionId, teardown: "sealed", complete };
  };
}

export async function stopPair(workspace: string, parentId: string, settle: Settle, expiredBefore?: number) {
  const queue = taskQueue(workspace), parent = queue.read(parentId);
  const approval = parent?.admission.draft;
  if (!parent || approval?.role !== "parent" || !approval.children || !["CLAIMED", "RUNNING"].includes(parent.state) ||
      (expiredBefore !== undefined && parent.ts > expiredBefore)) return;
  const heads = queue.series([parentId, ...approval.children]);
  if (heads.length !== 3 || heads[0]?.digest !== parent.digest || heads.slice(1).some(h => h.state !== "CLAIMED" ||
      h.admission.parentTaskId !== parentId || h.admission.principalId !== parent.admission.principalId ||
      h.admission.draft?.reviewDigest !== approval.reviewDigest)) return unresolved();
  if (parent.stage) discardDraftDirectory(parent.stage);
  const results = await Promise.allSettled([settle(heads[1]!), settle(heads[2]!)]);
  if (results[0].status !== "fulfilled" || results[1].status !== "fulfilled") return unresolved();
  queue.stopDrafts(heads, expiredBefore === undefined ? "DRAFT_FAILED" : "REVIEW_EXPIRED", [results[0].value, results[1].value]);
}

/** Independent of browser polling and the detached-execution switch. Never sends another model request. */
export async function recoverDrafts(workspace: string, settle: Settle, now = Date.now()) {
  // A workspace without a signed SQLite ledger cannot have a signed draft queue.
  if (!statSync(join(workspace, ".amc", "evidence.sqlite"), { throwIfNoEntry: false })) return;
  const before = now - reviewWindow;
  let failed = false;
  for (const parent of taskQueue(workspace).oldDraftParents(before)) {
    try { await stopPair(workspace, parent, settle, before); }
    catch { failed = true; }
  }
  if (failed) unresolved();
}
