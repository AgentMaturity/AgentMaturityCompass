/** Signed definitions are the only source of instructions. The timer and event receiver can only name a due workflow. */
import { assertScheduleClaim, currentScheduleClaim, claimDueRun, completeRun, dueSchedules, interruptedClaims, MAX_CONSECUTIVE_FAILURES,
  readSchedules, type Schedule } from "../autonomy/scheduleStore.js";
import { nativeTaskId, taskBodyHash, type NativeTaskDescriptors } from "./nativeTaskDescriptors.js";
import { nextCalendarOccurrence } from "../autonomy/scheduleCalendar.js";
import { assertWorkflowPermitCurrent, verifyWorkflowPermit, type PermitRecord } from "../autonomy/workflowPermit.js";
import type { InternalTaskService } from "./nativeTaskSupervisor.js";
import { NativeTaskServiceError, type NativeTaskActor, type NativeTaskStartRequest } from "./nativeTaskTypes.js";
import { assertQueueText, queueTerminal, type QueueHead, type taskQueue } from "./taskQueueStore.js";

type Store = ReturnType<typeof taskQueue>;
function refuse(): never {
  throw new NativeTaskServiceError("WORKFLOW_REFUSED", 409,
    "This workflow cannot start. Check the signed definition, owner, run limits, permission and earlier results.");
}
export function plan(schedule: Schedule) {
  const d = schedule.dispatch ?? refuse();
  const actor: NativeTaskActor = { principalId: `session:LOCAL_USER:${d.ownerUserId}`, agentId: schedule.runAs, demo: false };
  // Pausing, resuming or editing a human-readable title must not reset a spending limit.
  const definition = taskBodyHash({ id: schedule.id, goal: schedule.goal, runAs: schedule.runAs,
    ...(schedule.calendar ? { calendar: schedule.calendar } : { everyMs: schedule.everyMs }), dispatch: d, ...(schedule.scope ? { scope: schedule.scope } : {}) });
  // Only a plan that an owner let read this folder has the two. Studio gives it the tools that read and no other (chatToolNames.ts).
  const files = d.toolsDigest === undefined ? { tools: "none" as const, maxSteps: 1 } : { tools: "workspace" as const, toolsDigest: d.toolsDigest, maxSteps: d.maxSteps ?? refuse() };
  function request(ordinal: number): NativeTaskStartRequest & { prompt: string } {
    // A deterministic UUIDv8 identifies this occurrence even if the unsigned scheduler state is lost.
    const h = taskBodyHash(["amc/scheduled-task/v1", definition, ordinal]);
    const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
    return { clientRequestId: id, agentId: schedule.runAs, provider: d.provider, ...(d.model ? { model: d.model } : {}),
      ...files, maxTokens: d.maxTokens, prompt: schedule.goal, detached: true };
  }
  function validate(head: QueueHead, ordinal: number) {
    const a = head.admission;
    if (a.principalId !== actor.principalId || a.scheduleId !== schedule.id || !a.occurrence ||
      a.workflow?.followUpMs !== d.followUp?.afterMs ||
      a.workflow?.definition !== definition || a.workflow.ordinal !== ordinal || taskBodyHash(a.input) !== taskBodyHash(request(ordinal))) refuse();
  }
  const ids = Array.from({ length: d.maxRuns }, (_, i) => nativeTaskId(actor.principalId, request(i + 1).clientRequestId));
  function history(store: Store) {
    const heads = store.series(ids);
    heads.forEach((head, i) => {
      validate(head, i + 1);
      if (head.admission.parentTaskId !== (i === 0 ? null : ids[0])) refuse();
    });
    return heads;
  }
  return { d, definition, actor, request, validate, history };
}

export function completed(head: QueueHead): boolean {
  // A sealed answer is a completed occurrence, never evidence of factual correctness.
  const expected = head.admission.workflow?.followUpMs ? 2 : 1;
  return head.state === "NOT_CHECKABLE" && head.teardown === "sealed" && head.attempt === expected;
}

/** Signed runs say when the last one was asked for. The unsigned clock file can be lost or turned back; this holds without it. */
export function tooSoon(schedule: Schedule, lastTs: number, now: number): boolean {
  if (!schedule.calendar) return now < lastTs + schedule.everyMs!;
  const next = nextCalendarOccurrence(schedule.calendar, lastTs);
  return next === null || now < next;
}

export function workflowRunner(workspace: string, store: Store, service: InternalTaskService, descriptors: NativeTaskDescriptors,
  admit: (actor: NativeTaskActor, input: NativeTaskStartRequest, plan: boolean) => void) {
  const exhausted = new Set<string>();
  /** Plans that something stops now. AMC looks again after a minute, not after each tick: a look reads the signed budget rows. */
  const later = new Map<string, number>();
  let running: Promise<void> | undefined, next = 0, warned = false;
  function authorize(head: QueueHead) {
    const { scheduleId, occurrence, workflow } = head.admission;
    if (!scheduleId || !occurrence || !workflow) return refuse();
    const sent = head.state === "RUNNING" || head.state === "WAITING_APPROVAL";
    const schedule = sent ? currentScheduleClaim(workspace, scheduleId, occurrence).schedule
      : assertScheduleClaim(workspace, scheduleId, occurrence, workflow.configDigest);
    const current = plan(schedule);
    current.validate(head, workflow.ordinal);
    if (Date.now() >= current.d.expiresTs || workflow.ordinal > current.d.maxRuns) refuse();
    if (current.d.kind === "event") {
      if (!workflow.permit) return refuse();
      assertWorkflowPermitCurrent(workspace, schedule, workflow.permit, sent);
    } else if (workflow.permit) refuse();
    return current.d.followUp;
  }
  function finish(head: QueueHead) {
    const { scheduleId, occurrence, workflow } = head.admission;
    if (!scheduleId || !occurrence || !workflow || !queueTerminal(head.state)) return refuse();
    const ok = completed(head);
    completeRun(workspace, scheduleId, { ok, outcome: ok ? "completed" : "failed",
      summary: `Studio task ${head.taskId}, ${head.state}. Inspect its signed session and check the answer.`,
      ...(head.sessionId ? { sessionId: head.sessionId } : {}) }, occurrence);
  }
  async function ensurePublished(actor: NativeTaskActor, head: QueueHead) {
    const { input, scheduleId, occurrence, workflow, parentTaskId } = head.admission;
    const descriptor = descriptors.read(head.taskId);
    if (descriptor) {
      if (!descriptor.detached || descriptor.principalId !== actor.principalId || descriptor.agentId !== input.agentId ||
        descriptor.submissions[0]?.bodyHash !== taskBodyHash(input)) return refuse();
      return head.taskId;
    }
    // A worker needs a descriptor and a signed CLAIMED transition. Only republish the admission before either existed.
    if (head.state !== "QUEUED" || head.seq !== 0 || !scheduleId || !occurrence || !workflow) return refuse();
    currentScheduleClaim(workspace, scheduleId, occurrence);
    const view = await service.start(actor, input, undefined, { scheduleId, occurrence, workflow, parentTaskId });
    if (view.taskId !== head.taskId) return refuse();
    return view.taskId;
  }
  async function enqueue(schedule: Schedule, digest: string, permit?: PermitRecord, early = false) {
    const current = plan(schedule);
    if ((current.d.kind === "event") !== !!permit) return refuse();
    const previous = current.history(store);
    const existing = permit && previous.find(h => h.admission.workflow?.permit?.leaseId === permit.leaseId);
    if (existing) return ensurePublished(current.actor, existing);
    const last = previous.at(-1), ordinal = previous.length + 1, now = Date.now();
    // After three failures in a row only an owner asks again. One answer that works lets the plan go on by itself.
    if (ordinal > current.d.maxRuns || (!early && previous.length >= MAX_CONSECUTIVE_FAILURES &&
      previous.slice(-MAX_CONSECUTIVE_FAILURES).every(h => queueTerminal(h.state) && !completed(h)))) {
      exhausted.add(digest + schedule.id);
      return;
    }
    if (last && (!queueTerminal(last.state) || (!early && tooSoon(schedule, last.createdTs, now)))) return;
    const input = current.request(ordinal);
    if (current.d.followUp) {
      if (now + current.d.followUp.afterMs >= current.d.expiresTs) return refuse();
      assertQueueText({ ...input, prompt: current.d.followUp.prompt });
    }
    admit(current.actor, input, !permit);
    const claim = claimDueRun(workspace, schedule.id, now, digest, current.d.kind, early);
    if (!claim.ok) return;
    try {
      const view = await service.start(current.actor, input, undefined, { scheduleId: schedule.id, occurrence: claim.claimId,
        parentTaskId: previous[0]?.taskId ?? null, workflow: { definition: current.definition, configDigest: digest, ordinal,
          ...(current.d.followUp ? { followUpMs: current.d.followUp.afterMs } : {}), ...(permit ? { permit } : {}) } });
      const head = store.read(view.taskId);
      if (head?.admission.occurrence !== claim.claimId) refuse();
      return view.taskId;
    } catch (error) {
      // A queue commit may have succeeded. Never spend the claim twice or report an ambiguous effect as unstarted.
      const head = store.read(nativeTaskId(current.actor.principalId, input.clientRequestId));
      if (!head || head.admission.occurrence !== claim.claimId)
        completeRun(workspace, schedule.id, { ok: false, outcome: "failed", summary: "No matching Studio admission." }, claim.claimId);
      throw error;
    }
  }
  async function trigger(id: string, token: string) {
    const read = readSchedules(workspace);
    if (!read.ok) return refuse();
    const schedule = read.schedules.find(s => s.id === id);
    if (!schedule) return refuse();
    const permit = verifyWorkflowPermit(workspace, schedule, read.digest, token);
    return await enqueue(schedule, read.digest, permit) ?? refuse();
  }
  /** An owner asks for the next run now. It counts like every other: only the wait for its time is left out. */
  async function start(id: string, expectedDigest: string) {
    const read = readSchedules(workspace);
    const schedule = read.ok && read.digest === expectedDigest ? read.schedules.find(s => s.id === id && s.dispatch?.kind === "timer") : undefined;
    exhausted.delete(expectedDigest + id);
    later.delete(expectedDigest + id);
    return (schedule && await enqueue(schedule, expectedDigest, undefined, true)) ?? refuse();
  }
  async function run() {
    const read = readSchedules(workspace);
    if (!read.ok) return refuse();
    if (!read.schedules.some(s => s.dispatch)) return;
    // Reconcile either side of publishing the descriptor and recording the terminal outcome.
    let unavailable = false;
    for (const open of interruptedClaims(workspace)) {
      const schedule = read.schedules.find(s => s.id === open.scheduleId);
      if (!schedule?.dispatch || !open.claimId) continue;
      try {
        const current = plan(schedule), head = current.history(store).at(-1);
        if (head?.admission.occurrence !== open.claimId) continue;
        if (queueTerminal(head.state)) finish(head);
        else if (head.state === "QUEUED") await ensurePublished(current.actor, head);
      } catch { unavailable = true; }
    }
    const due = new Set(dueSchedules(workspace, Date.now(), "timer").map(s => s.id));
    for (const schedule of read.schedules) {
      const key = read.digest + schedule.id;
      if (!due.has(schedule.id) || schedule.dispatch?.kind !== "timer" || exhausted.has(key) || (later.get(key) ?? 0) > Date.now()) continue;
      try { await enqueue(schedule, read.digest); } catch { unavailable = true; later.set(key, Date.now() + 60_000); }
    }
    if (unavailable) refuse();
  }
  function tick() {
    if (running || Date.now() < next) return;
    next = Date.now() + 4000;
    running = run().then(() => { warned = false; }).catch(() => {
      if (!warned) process.stderr.write("A signed workflow could not be scheduled. Review the owner, limits and recorded claims.\n");
      warned = true;
    }).finally(() => { running = undefined; });
  }
  return { authorize, finish, tick, trigger, start, drained: async () => { await running; } };
}
