/**
 * Opt-in local owner pilot. Studio never owns the writer lease. The ACP worker does.
 * Process memory only identifies handles we can close; execution needs both original signed records each time.
 */
import { randomUUID } from "node:crypto";
import { recoverDrafts, settleDraft, stopPair } from "./draftRecovery.js";
import type { FileProof } from "../attest/fileCheck.js";
import type { TrustContext } from "../trust/trustContext.js";
import { reserveFiles, type FileChecker } from "./nativeFileCheck.js";
import { activeUserRecord } from "../auth/authApi.js";
import { sessionReceipts } from "../execution/executionStatus.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { killSwitchDenial } from "../runtime/killSwitch.js";
import { readApprovalAnswerMeta, readApprovalRequestMeta } from "../session/approvalEventMeta.js";
import { assertSessionOwnerAvailable, readSessionWriter } from "../session/sessionOwnership.js";
import { verifyTrustConfigSignature } from "../trust/trustConfig.js";
import { assertNativeStorageAdmission } from "./nativeResidency.js";
import { taskBodyHash, type NativeTaskDescriptor, type NativeTaskDescriptors } from "./nativeTaskDescriptors.js";
import type { Entry } from "./nativeTaskEntry.js";
import { authenticatedHistory, readNativeTimeline } from "./nativeTaskProjection.js";
import { isPersonOnlyProvider, NativeTaskServiceError, type NativeTaskActor, type NativeTaskService, type NativeTaskStartRequest,
  type NativeTaskView } from "./nativeTaskTypes.js";
import { assertQueueText, queueTerminal, queueView, taskQueue, type QueueHead, type QueueSource, type QueueState } from "./taskQueueStore.js";
import { workflowRunner } from "./nativeWorkflow.js";
import { planLimit, planMonth, planRefusal } from "./planAdmission.js";

export interface InternalTaskService extends NativeTaskService {
  start(...args: [...Parameters<NativeTaskService["start"]>, source?: QueueSource]): Promise<NativeTaskView>;
}

interface SupervisorHooks {
  workspace: string;
  environment: NodeJS.ProcessEnv;
  validationConfig: string | undefined;
  operatorTrust(): TrustContext;
  service: InternalTaskService;
  descriptors: NativeTaskDescriptors;
  active(id: string): Entry | undefined;
  assertToolPin(d: NativeTaskDescriptor): void;
  capacity(needed?: number, allowIdle?: boolean): void;
  stop(entry: Entry): Promise<void>;
  start(actor: NativeTaskActor, d: NativeTaskDescriptor, input: NativeTaskStartRequest): Promise<void>;
}
const operator = "session:LOCAL_USER:";
const no = (message: string): never => { throw new NativeTaskServiceError("DETACHED_REFUSED", 403, message); };
const actorOf = (d: NativeTaskDescriptor): NativeTaskActor => ({ agentId: d.agentId, principalId: d.principalId, demo: d.demo });
const summary = "The previous worker stopped. Use the work already recorded to summarize what finished and what remains unknown. Do not retry any action. No tools are available.";
class ClosingBeforeFirstSend extends Error {}

function sessionStatus(workspace: string, d: NativeTaskDescriptor) {
  if (!d.sessionId) return null;
  const { events, sealed } = authenticatedHistory(workspace, d.sessionId, d.agentId);
  const last = events.at(-1)!, writer = readSessionWriter(last);
  if (!writer) throw new NativeTaskServiceError("QUEUE_WRITER", 409, "The recorded session has no admitted writer.");
  let turn = -1, end = -1;
  let refusal: string | undefined;
  const waiting = new Set<string>();
  for (const [index, row] of events.entries()) {
    if (row.event_type === "turn/start") turn = index;
    if (row.event_type === "turn/end") end = index;
    if (row.event_type === "approval/request") {
      const ask = readApprovalRequestMeta(row.meta_json);
      if (ask) waiting.add(ask.approvalId); else refusal = "APPROVAL_UNAVAILABLE";
    }
    if (row.event_type === "approval/answer") {
      const answer = readApprovalAnswerMeta(row.meta_json);
      if (!answer || !waiting.delete(answer.approvalId)) refusal = "APPROVAL_UNAVAILABLE";
      else if (answer.answer !== "allow") refusal = answer.answer === "deny" ? "APPROVAL_DENIED" :
        answer.reason?.includes("expired") ? "APPROVAL_EXPIRED" : "APPROVAL_UNAVAILABLE";
    }
  }
  if (waiting.size) refusal = "APPROVAL_UNAVAILABLE";
  const setupOnly = events.every(row => ["session/open", "system/prompt", "audit", "session/release", "session/resume"].includes(row.event_type));
  return { writer, last, sealed, setupOnly, requests: events.filter(e => e.event_type === "request/header").length,
    started: turn >= 0, ended: end >= 0 && end > turn, ...(refusal ? { refusal } : {}) };
}

/** One owner request, no tools or checks, no schedule, and no prior turn of any kind. */
function unsentText(d: NativeTaskDescriptor, head: QueueHead, status: ReturnType<typeof sessionStatus>): boolean {
  return !!status && status.setupOnly && !status.sealed && !status.refusal && !d.lastFailure && !d.closed &&
    d.revision === 1 && d.pendingTurn && d.tools === "none" && !d.validation &&
    !head.admission.scheduleId && !head.admission.parentTaskId && !head.admission.workflow && !head.admission.draft &&
    head.admission.input.tools === "none" && !head.admission.input.validation;
}

/** A quiet process is not a dead writer. Even a known local death waits through the entire signed lease. */
export function canReplace(status: Pick<NonNullable<ReturnType<typeof sessionStatus>>, "writer" | "last" | "sealed">, now: number): boolean {
  if (status.sealed || status.writer.state === "released") return true;
  if (now <= status.last.ts + status.writer.leaseMs) return false;
  try { assertSessionOwnerAvailable(status.last); return true; } catch { return false; }
}
function unresolved(workspace: string, d: NativeTaskDescriptor): boolean {
  if (!d.sessionId) return false;
  if (readNativeTimeline(workspace, d.sessionId, d.agentId).review === "check-effects") return true;
  const receipts = sessionReceipts(workspace, d.sessionId);
  return receipts.states.some(state => !["completed", "denied", "cancelled"].includes(state)) || receipts.recheckFailures.length > 0;
}

export function superviseNativeTasks(hooks: SupervisorHooks) {
  const { workspace, environment, service, descriptors } = hooks;
  // Two values. The switch is for "Keep working after I leave" and for questions from another program. A plan has the
  // signature of an owner instead, so it needs no switch. Commands without a fence turn off both.
  const enabled = environment.AMC_DETACHED_TASKS === "1" && !service.shellOptIn;
  const planned = (head: QueueHead) => !!head.admission.scheduleId && !head.admission.workflow?.permit;
  const runs = (head: QueueHead) => enabled || (planned(head) && !service.shellOptIn);
  const store = taskQueue(workspace), held = new Map<string, string>(), pending = new Set<string>();
  const inFlight = new Map<string, Promise<void>>(), finished = new Set<string>();
  const checkers = new Map<string, FileChecker>();
  function discard(id: string) {
    checkers.get(id)?.close();
    checkers.delete(id);
  }
  let closing = false, nextScan = 0, nextDraftCheck = 0, draftWarning = false;
  let recovering: Promise<void> | undefined;
  const settleChild = settleDraft(hooks);
  const workflows = workflowRunner(workspace, store, service, descriptors, (actor, input, plan) => {
    assertAdmission(actor, input, false, plan);
    const limit = plan && (planLimit(workspace, actor.agentId) ?? planMonth(workspace, actor.principalId, input.provider));
    if (limit) no(limit);
  });
  function authority(principalId: string): void {
    if (!enabled || closing || resolveSessionStoreBackend(workspace) !== "sqlite")
      no("Detached tasks need the local SQLite pilot with the confined runtime. Ask the workspace owner to enable it.");
    const user = principalId.startsWith(operator) && activeUserRecord(workspace, principalId.slice(operator.length));
    if (!user || !user.roles.includes("OWNER") || user.roles.includes("AGENT") || !verifyTrustConfigSignature(workspace).valid)
      no("A current local workspace owner and verified trust settings are required.");
    assertNativeStorageAdmission(workspace);
  }
  function assertAdmission(actor: NativeTaskActor, input: NativeTaskStartRequest, trial: boolean, plan = false): void {
    if (actor.thisComputer || actor.demo || trial || input.input || isPersonOnlyProvider(input.provider)) no("Use a text task with an operator connection.");
    if (plan) {
      const why = closing ? "AMC is closing." : planRefusal(workspace, !!service.shellOptIn,
        { ownerUserId: actor.principalId.startsWith(operator) ? actor.principalId.slice(operator.length) : "", agentId: actor.agentId, provider: input.provider, toolsDigest: input.toolsDigest });
      if (why) no(why);
      assertNativeStorageAdmission(workspace);
    } else authority(actor.principalId);
    assertQueueText(input);
    if (killSwitchDenial(workspace, { kind: "model", agentId: actor.agentId, providerId: input.provider }))
      no("A stop switch prevents this task from running.");
  }
  function checked(d: NativeTaskDescriptor, repair = false) {
    const head = store.read(d.taskId, repair);
    if (!d.detached || !head || head.admission.principalId !== d.principalId ||
      head.admission.input.agentId !== d.agentId || d.submissions[0]?.bodyHash !== taskBodyHash(head.admission.input) ||
      (head.sessionId && d.sessionId !== head.sessionId))
      throw new NativeTaskServiceError("QUEUE_EVIDENCE", 409, "The signed task and queue records disagree. Review the original admission.");
    return head;
  }
  function admitDispatch(d: NativeTaskDescriptor, head: QueueHead): void {
    assertAdmission(actorOf(d), head.admission.input, false, planned(head));
    if (head.admission.scheduleId) workflows.authorize(head);
    hooks.assertToolPin(d);
    if (Date.now() - head.createdTs > 24 * 3600_000 || head.createdTs > Date.now() + 5000)
      no("This task is outside its dispatch window. Review a new task.");
  }
  // A worker may spend several seconds starting. Losing authority in that window
  // must enter the same signed cancellation and teardown path as a queued stop.
  // A claim never covers a new prompt after authority has been withdrawn.
  function authorized(d: NativeTaskDescriptor, head: QueueHead): boolean {
    try { admitDispatch(d, head); return true; }
    catch {
      if (!closing) store.advance(head, "CANCELLING", { reason: "AUTHORITY_REVOKED" });
      return false;
    }
  }
  function requireClaimAuthority(d: NativeTaskDescriptor, head: QueueHead): void {
    if (!authorized(d, head)) no("This claim is no longer authorized.");
  }
  function beforeSend(d: NativeTaskDescriptor) {
    const head = checked(d);
    if (head.state !== "CLAIMED" || held.get(d.taskId) !== head.claimId) no("The queue claim is no longer current.");
    const status = sessionStatus(workspace, d);
    if (!status || status.refusal || status.sealed || status.writer.state !== "active" || status.writer.epoch <= (head.epoch ?? 0) ||
      status.last.ts + status.writer.leaseMs <= Date.now() || unresolved(workspace, d)) return no("Check session ownership and prior effects.");
    // No prompt has left Studio. Only this exact point, before the signed RUNNING transition, may defer a start.
    if (closing && head.attempt === 1 && head.seq === 1 && unsentText(d, head, status)) throw new ClosingBeforeFirstSend();
    if (head.reason === "START_CONTINUING" && !unsentText(d, head, status)) return no("Review the changed task before continuing.");
    requireClaimAuthority(d, head);
    const verifier = checkers.get(d.taskId)?.setup;
    store.advance(head, "RUNNING", { sessionId: d.sessionId, epoch: status.writer.epoch, ...(verifier ? { verifier } : {}) });
  }
  function finish(head: QueueHead, d: NativeTaskDescriptor, state: QueueState, reason: string | null = null, proof?: FileProof) {
    discard(d.taskId);
    const status = sessionStatus(workspace, d);
    const teardown = !status ? "not-started" : status.sealed ? "sealed" : status.writer.state === "released" ? "released" : "unconfirmed";
    const terminal = store.advance(head, state, { reason, teardown, ...(proof ? { proof } : {}), sessionId: d.sessionId, epoch: status?.writer.epoch ?? null });
    if (terminal.admission.scheduleId) workflows.finish(terminal);
    held.delete(d.taskId);
    pending.delete(d.taskId);
    finished.add(d.taskId);
  }
  function interrupt(head: QueueHead, d: NativeTaskDescriptor, reason: string) {
    discard(d.taskId);
    const status = sessionStatus(workspace, d);
    const nextTs = Math.max(Date.now() + 1000, status && status.writer.state === "active" ? status.last.ts + status.writer.leaseMs + 1 : 0);
    store.advance(head, "INTERRUPTED", { sessionId: d.sessionId, epoch: status?.writer.epoch ?? null, nextTs, reason });
    held.delete(d.taskId);
  }
  async function settle(head: QueueHead, d: NativeTaskDescriptor): Promise<void> {
    const actor = actorOf(d);
    if (head.admission.workflow?.followUpMs && head.state === "RUNNING" && head.attempt === 1 && d.revision === 1 &&
      !d.pendingTurn && !d.lastFailure && service.poll(actor, d.taskId).task.turnEndReason === "complete") {
      // End the writer lease and retire credentials. Only the ledger's signed due time can authorize the second turn.
      const released = await service.release(actor, d.taskId, d.revision);
      if (checked(d).digest !== head.digest) return;
      const status = sessionStatus(workspace, d);
      if (released.state !== "released" || released.error || !status?.ended || status.refusal || status.sealed ||
        status.requests !== 1 || status.writer.state !== "released" || status.writer.epoch !== head.epoch || unresolved(workspace, d))
        return finish(head, d, "FAILED", "CLEANUP_UNCONFIRMED");
      store.advance(head, "QUEUED", { reason: "FOLLOW_UP_AT" });
      held.delete(d.taskId);
      return;
    }
    const result = await service.verify(actor, d.taskId, d.revision);
    const latest = descriptors.read(d.taskId)!;
    if (checked(latest).digest !== head.digest) return;
    const status = sessionStatus(workspace, latest);
    if (result.state !== "closed" || !status?.sealed) {
      if (hooks.active(d.taskId)?.client) await service.release(actor, d.taskId, d.revision);
      finish(head, latest, "FAILED", "CLEANUP_UNCONFIRMED");
    } else if (unresolved(workspace, latest)) {
      store.advance(head, "NEEDS_RECONCILE", { reason: "CHECK_EFFECTS", teardown: null });
      held.delete(d.taskId);
    } else if (status.refusal || result.turnEndReason !== "complete") finish(head, latest, "FAILED", status.refusal ?? "TURN_INCOMPLETE");
    else if (head.admission.workflow?.followUpMs && (head.attempt !== 2 || head.state !== "RUNNING" || status.requests !== 2 || latest.revision !== 2))
      finish(head, latest, "FAILED", "FOLLOW_UP_INCOMPLETE");
    else if (result.verification === "failed" && (head.admission.workflow || result.verificationReason !== "MONITOR_PIN_REQUIRED"))
      finish(head, latest, "NOT_VERIFIED", "EVIDENCE_UNCONFIRMED");
    else if (!d.validation) finish(head, latest, "NOT_CHECKABLE", "NO_CHECKS");
    else {
      const checker = checkers.get(d.taskId);
      if (!checker || !head.verifier || head.attempt !== 1 || !["externally-anchored", "anchored-prefix"].includes(result.verification))
        return finish(head, latest, "NOT_VERIFIED", "CHECKS_UNCONFIRMED");
      const signed = await checker.finish(head, hooks.operatorTrust()).catch(() => null).finally(() => discard(d.taskId));
      if (checked(latest).digest !== head.digest) return;
      if (!signed || unresolved(workspace, latest)) return finish(head, latest, "NOT_VERIFIED", "CHECKS_UNCONFIRMED");
      admitDispatch(latest, head);
      const verified = signed.verdict.status === "passed";
      if (verified && (result.validation.status !== "passed" || result.completion?.status !== "checks-passed"))
        return finish(head, latest, "NOT_VERIFIED", "CHECKS_UNCONFIRMED");
      finish(head, latest, verified ? "VERIFIED" : "NOT_VERIFIED", verified ? null : "CHECKS_UNCONFIRMED", signed.proof);
    }
  }
  async function launch(head: QueueHead, d: NativeTaskDescriptor, cleanup = false): Promise<void> {
    const actor = actorOf(d);
    // A plan comes at its time: an idle chat gives way to it, as it does to a new chat. Other background work waits for a free place.
    try { hooks.capacity(1, planned(head)); } catch { return; }
    if (head.attempt >= 3) return finish(head, d, "DEAD_LETTER", "ATTEMPTS_EXHAUSTED");
    const deferred = head.state === "INTERRUPTED" && head.reason === "START_DEFERRED";
    if (deferred) {
      const status = sessionStatus(workspace, d);
      if (!status || head.seq !== 2 || head.attempt !== 1 || !head.sessionId || head.sessionId !== d.sessionId ||
          head.epoch !== status.writer.epoch || status.writer.state !== "released" ||
          !unsentText(d, head, status) || unresolved(workspace, d)) return finish(head, d, "FAILED", "START_REFUSED");
    }
    const claimed = store.advance(head, "CLAIMED", deferred ? { reason: "START_CONTINUING" } : {});
    held.set(d.taskId, claimed.claimId!);
    try {
      requireClaimAuthority(d, claimed);
      if (!d.sessionId || deferred) {
        if (d.validation) {
          const checker = await reserveFiles(workspace, hooks.operatorTrust(), hooks.validationConfig, claimed);
          if (checker) {
            checkers.set(d.taskId, checker);
            if (checked(d).digest !== claimed.digest) { discard(d.taskId); return; }
            requireClaimAuthority(d, claimed);
          }
        }
        await hooks.start(actor, d, claimed.admission.input);
      } else {
        const followUp = head.admission.workflow?.followUpMs && head.state === "QUEUED" && head.reason === "FOLLOW_UP_AT"
          ? workflows.authorize(claimed) : undefined;
        if (followUp) {
          const status = sessionStatus(workspace, d);
          if (d.revision !== 1 || d.pendingTurn || d.lastFailure || !status?.ended || status.requests !== 1 || status.sealed ||
            status.writer.state !== "released" || status.writer.epoch !== head.epoch || status.refusal || unresolved(workspace, d))
            return finish(claimed, d, "FAILED", "FOLLOW_UP_INCOMPLETE");
        }
        const resumed = await service.resume(actor, d.taskId, d.revision);
        if (resumed.state !== "idle") throw new Error("Resume refused");
        if (cleanup || (head.admission.workflow?.followUpMs && !followUp) || sessionStatus(workspace, d)?.refusal)
          return await settle(claimed, descriptors.read(d.taskId)!);
        if (unresolved(workspace, d)) {
          await service.release(actor, d.taskId, d.revision);
          store.advance(claimed, "NEEDS_RECONCILE", { reason: "CHECK_EFFECTS" });
          held.delete(d.taskId);
          return;
        }
        // No prompt is replayed. A planned second turn must come from the signed timer. Recovery gets a fixed summary only.
        await service.turn(actor, d.taskId, { clientRequestId: randomUUID(), expectedRevision: d.revision, prompt: followUp?.prompt ?? summary });
      }
    } catch (error) {
      const current = descriptors.read(d.taskId)!;
      const owned = hooks.active(d.taskId);
      if (owned?.client) await hooks.stop(owned);
      const after = checked(current);
      if (after.claimId !== claimed.claimId || after.state === "CANCELLING") return;
      if (error instanceof ClosingBeforeFirstSend && after.state === "CLAIMED" && owned?.processCleanupConfirmed) {
        const status = sessionStatus(workspace, current);
        if (status?.writer.state === "released" && unsentText(current, after, status) && !unresolved(workspace, current))
          return interrupt(after, current, "START_DEFERRED");
      }
      // Lease issuance can detect revocation before beforeSend runs. Recheck only the
      // still-owned claim after teardown. Preserve ordinary failures and shutdown deferral.
      if (!closing && after.state === "CLAIMED" && !authorized(current, after)) return;
      if (after.state === "RUNNING") interrupt(after, current, "WORKER_INTERRUPTED");
      else finish(after, current, "FAILED", "START_REFUSED");
    }
  }

  async function tickOne(d: NativeTaskDescriptor): Promise<void> {
    const id = d.taskId, actor = actorOf(d);
    const head = checked(d);
    if (queueTerminal(head.state)) { discard(id); pending.delete(id); held.delete(id); finished.add(id); return; }
    if (head.state === "NEEDS_RECONCILE") { discard(id); return; }
    const mine = held.get(id) === head.claimId;
    if (head.state === "CANCELLING") {
      discard(id);
      if (mine && hooks.active(id)?.client) {
        service.cancel(actor, id, d.revision);
        await service.release(actor, id, d.revision);
      } else {
        const status = sessionStatus(workspace, d);
        if (status && !canReplace(status, Date.now())) return;
      }
      return finish(head, descriptors.read(id)!, "CANCELLED", head.reason ?? "CANCELLED");
    }
    // The pilot switch affects dispatch only. A previously requested stop must still reach a recorded teardown.
    if (!runs(head)) { pending.delete(id); return; }
    if (!authorized(d, head)) {
      if (mine && hooks.active(id)?.client) service.cancel(actor, id, d.revision);
      return;
    }
    if (head.nextTs > Date.now()) return;
    if (head.state === "QUEUED") return launch(head, d);
    if (head.state === "CLAIMED") {
      // A claimant can still be waiting for a worker. Only an authenticated session may dispatch.
      if (Date.now() - head.ts <= 180_000) return;
      const status = sessionStatus(workspace, d);
      if (!status || canReplace(status, Date.now())) interrupt(head, d, "START_INTERRUPTED");
      return;
    }
    const task = service.poll(actor, id).task;
    const local = hooks.active(id);
    if (mine && local?.client) {
      if (task.approvalError) {
        store.advance(head, "CANCELLING", { reason: "APPROVAL_UNAVAILABLE" });
        service.cancel(actor, id, d.revision);
        return;
      }
      if (local.turn || local.work || local.finishing || local.preparation) {
        const state = task.approvals.length > 0 ? "WAITING_APPROVAL" : "RUNNING";
        if (state !== head.state) store.advance(head, state);
        return;
      }
      if (task.state === "idle" || !d.pendingTurn) return settle(head, d);
      // A protocol failure is not proof of a dead process.
      await service.release(actor, id, d.revision);
      return interrupt(head, d, "WORKER_INTERRUPTED");
    }
    const status = sessionStatus(workspace, d);
    if (mine && local?.processCleanupConfirmed && !status?.sealed && head.state !== "INTERRUPTED")
      return interrupt(head, d, "WORKER_INTERRUPTED");
    if (status && !canReplace(status, Date.now())) return;
    if (status?.sealed) return settle(head, d);
    if (head.state !== "INTERRUPTED") return interrupt(head, d, "WORKER_INTERRUPTED");
    if (!status) return launch(head, d);
    // Even a cleanup-only writer must first win this exact signed head.
    // Resume first. It may reconcile a completed journal receipt that was never acknowledged in the turn.
    return launch(head, d, status.ended || !d.pendingTurn || !status.started);
  }
  const notified = new Set<string>();
  async function step(id: string): Promise<void> {
    try {
      const d = descriptors.read(id);
      if (!d?.detached) throw new Error("Missing detached task");
      await tickOne(d);
      notified.delete(id);
    } catch {
      discard(id);
      // Do not rely on a damaged descriptor to release an already-owned worker.
      const entry = hooks.active(id);
      if (entry && held.has(id) && (entry.client || entry.preparation || entry.work)) await hooks.stop(entry);
      if (!notified.has(id)) process.stderr.write("A detached task could not be authenticated or updated. Inspect its signed history.\n");
      notified.add(id);
    }
  }
  function tick(): void {
    if (closing) return;
    if (!service.shellOptIn) workflows.tick();
    if (!recovering && Date.now() >= nextDraftCheck) {
      const startup = !nextDraftCheck || draftWarning;
      nextDraftCheck = Date.now() + 60_000;
      recovering = recoverDrafts(workspace, settleChild, Date.now(), startup).then(() => { draftWarning = false; }, () => {
        if (!draftWarning) process.stderr.write("Could not check old draft records. Review the local SQLite ledger and recorder.\n");
        draftWarning = true;
      }).finally(() => { recovering = undefined; });
    }
    if (Date.now() >= nextScan) {
      nextScan = enabled ? Date.now() + 30_000 : Infinity;
      try {
        for (const d of descriptors.scan()) if (d.detached && !d.archivedAt && !pending.has(d.taskId) && !finished.has(d.taskId)) {
          try {
            let head = checked(d, enabled);
            if (!enabled && runs(head)) head = checked(d, true);
            if (runs(head) || head.state === "CANCELLING") pending.add(d.taskId);
          } catch {
            if (!notified.has(d.taskId)) process.stderr.write("A task's queue record is unavailable. Review its retention and evidence.\n");
            notified.add(d.taskId);
          }
        }
      } catch { process.stderr.write("Detached task discovery failed. Check the task store and workspace settings.\n"); }
    }
    // One slow startup must not stop other tasks checking permission or responding to a stop.
    for (const id of pending) {
      if (inFlight.has(id)) continue;
      inFlight.set(id, step(id).catch(() => {
        process.stderr.write("A detached task could not stop cleanly. Review its signed session.\n");
      }).finally(() => { inFlight.delete(id); }));
    }
  }
  const timer = setInterval(tick, 1500);
  timer.unref();

  function shown(task: NativeTaskView): NativeTaskView {
    const d = hooks.active(task.taskId)?.descriptor ?? descriptors.read(task.taskId);
    if (!d?.detached) return task;
    const head = checked(d);
    const unattended = !queueTerminal(head.state);
    const state = head.state === "CANCELLING" ? "cancel-requested" : ["QUEUED", "CLAIMED"].includes(head.state) ? "starting" :
      ["RUNNING", "WAITING_APPROVAL"].includes(head.state) ? "running" : task.state;
    const completion = task.completion?.status === "checks-passed" && head.state !== "VERIFIED"
      ? { status: "not-verified" as const, reason: "missing-record" as const, turn: task.completion.turn } : task.completion;
    return { ...task, ...(completion ? { completion } : {}), queue: { ...queueView(head), ...(planned(head) && { plan: true as const }) }, state, canResume: false,
      error: unattended && task.verification !== "failed" ? null : task.error,
      resumeBlockedReason: planned(head) ? "AMC asked this by itself, by your plan." : "Studio controls this detached task. Review its queue record before starting new work." };
  }
  function manual(actor: NativeTaskActor, id: string, allow: boolean | "retirement" = false) {
    const d = descriptors.read(id);
    if (actor.thisComputer && d?.detached)
      throw new NativeTaskServiceError("TASK_NOT_FOUND", 404, "Native task was not found.");
    const after = allow === true || (allow === "retirement" && !d?.sessionId && !!d?.retiringLeaseIds?.length);
    if (d?.detached && d.principalId === actor.principalId && d.agentId === actor.agentId && (!after || !queueTerminal(checked(d).state)))
      throw new NativeTaskServiceError("DETACHED_CONTROL", 409, "Studio controls this detached task. Cancel it or wait for the signed result.");
  }
  const publicService: NativeTaskService = {
    ...service,
    assertDraftCapacity() {
      hooks.capacity(2);
      descriptors.assertRoom(2);
    },
    stopDraftPair: id => stopPair(workspace, id, settleChild),
    ...(enabled ? { triggerWorkflow: workflows.trigger } : {}),
    ...(service.shellOptIn ? {} : { startPlan: workflows.start }),
    async configuration(actor) {
      const config = await service.configuration(actor);
      if (actor.thisComputer) return config;
      try { authority(actor.principalId); return { ...config, detachedAvailable: true }; } catch { return config; }
    },
    async start(actor, input, trial) { return shown(await service.start(actor, input, trial)); },
    list: (actor, archived) => service.list(actor, archived).map(task => {
      try { return shown(task); } catch {
        const message = "The signed background history is unavailable. Check retention and evidence before continuing.";
        return { ...task, state: "failed" as const, canResume: false, verification: "failed" as const, verificationScope: null,
          completion: { status: "not-verified" as const, reason: "missing-record" as const, turn: task.completion?.turn ?? null },
          error: message, resumeBlockedReason: message, approvals: [], approvalError: message };
      }
    }),
    poll(actor, id, cursor) { const result = service.poll(actor, id, cursor); return { ...result, task: shown(result.task) }; },
    title: (actor, id, input) => shown(service.title(actor, id, input)),
    async turn(actor, id, input) { manual(actor, id); return service.turn(actor, id, input); },
    async steer(actor, id, input) { manual(actor, id); return service.steer(actor, id, input); },
    async release(actor, id, rev, intent) {
      manual(actor, id, intent === "end-permission" ? "retirement" : false);
      return shown(await service.release(actor, id, rev, intent));
    },
    async resume(actor, id, rev, byItself) { manual(actor, id); return service.resume(actor, id, rev, byItself); },
    async fork(actor, id, input) {
      // A plan got its answer, so its person goes on in a copy. The chat of the plan stays as it is.
      const d = descriptors.read(id), ofPlan = !!d?.detached && d.principalId === actor.principalId && planned(checked(d));
      manual(actor, id, ofPlan && !(input as { readonly replaces?: unknown }).replaces);
      return service.fork(actor, id, input);
    },
    async verify(actor, id, rev) { manual(actor, id, true); return shown(await service.verify(actor, id, rev)); },
    archive(actor, id, rev) { manual(actor, id, true); return shown(service.archive(actor, id, rev)); },
    cancel(actor, id, rev) {
      const d = descriptors.read(id);
      if (!d?.detached) return service.cancel(actor, id, rev);
      const task = service.poll(actor, id).task;
      if (task.revision !== rev) throw new NativeTaskServiceError("STALE_REVISION", 409, "Refresh before cancelling this revision.");
      const head = checked(d);
      if (!queueTerminal(head.state)) pending.add(id);
      if (!queueTerminal(head.state) && head.state !== "CANCELLING") {
        const stopping = store.advance(head, "CANCELLING", { reason: "OWNER_CANCELLED" });
        if (held.get(id) === head.claimId) service.cancel(actor, id, rev);
        if (!d.sessionId && head.state === "QUEUED") finish(stopping, d, "CANCELLED", "OWNER_CANCELLED");
      }
      return shown(task);
    },
    async close() {
      closing = true;
      clearInterval(timer);
      await Promise.allSettled([...inFlight.values(), workflows.drained(), recovering]);
      for (const id of checkers.keys()) discard(id);
      await service.close();
    }
  };
  return { publicService, beforeSend, assertAdmission, accept(principal: string, input: NativeTaskStartRequest, source?: QueueSource) {
    const head = store.accept(principal, input, source);
    // Only a never-claimed admission can predate a descriptor interrupted during publication.
    if (head.state !== "QUEUED" || head.seq !== 0)
      throw new NativeTaskServiceError("QUEUE_EVIDENCE", 409, "Review the earlier task record. Studio will not replay it.");
  }, published(taskId: string) { pending.add(taskId); } };
}
