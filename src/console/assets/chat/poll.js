const STATES = new Set(["starting","idle","running","cancel-requested","releasing","released","failed","verifying","closed"]);
const EVENT_KINDS = new Set(["user","assistant","tool","tool-update","plan"]);
const VALIDATION_STATES = new Set(["not-requested","pending","passed","failed","unavailable"]);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
export function taskView(value) {
  if (!object(value) || typeof value.taskId !== "string" || typeof value.agentId !== "string" || !STATES.has(value.state)
    || !integer(value.revision) || !integer(value.nextCursor) || !integer(value.firstCursor) || !integer(value.droppedEvents)
    || !object(value.validation) || !VALIDATION_STATES.has(value.validation.status) || !Array.isArray(value.validation.checks) || !Array.isArray(value.validationOutputs)
    || !object(value.history) || !["authenticated","unavailable","not-started","not-read"].includes(value.history.status)
    || !["sqlite","jsonl","postgres",null].includes(value.history.backend) || !integer(value.history.eventCount)
    || typeof value.history.message !== "string"
    || (value.recovery != null && (!object(value.recovery) || typeof value.recovery.eligible !== "boolean"
      || !["ready","interrupted","blocked"].includes(value.recovery.state) || typeof value.recovery.message !== "string"
      || value.recovery.eligible !== (value.recovery.state !== "blocked")))
    || !(value.resumeBlockedReason === null || typeof value.resumeBlockedReason === "string")
    || (value.plans !== undefined && (!Array.isArray(value.plans) || value.plans.length > 2 || value.plans.some(plan => !object(plan)
      || !["todo","plan"].includes(plan.kind) || !integer(plan.revision) || plan.revision < 1 || plan.evidence !== "committed"
      || plan.scope !== "current-record" || typeof plan.text !== "string" || plan.text.length > 100_000
      || typeof plan.recordSha256 !== "string" || !/^[a-f0-9]{64}$/.test(plan.recordSha256))))
    || !Array.isArray(value.approvals) || typeof value.canResume !== "boolean" || typeof value.archived !== "boolean"
    || !["not-verified","workspace-key-consistency","externally-anchored","anchored-prefix","failed"].includes(value.verification)) {
    throw new Error("Studio returned an unsupported task state. Refresh this page after updating Studio.");
  }
  return value;
}

/** As many parts as AMC shows at once (MOST_EVENTS, src/studio/nativeTaskProjection.ts). */
const MOST_EVENTS = 2048, MOST_BYTES = 8 * 1024 * 1024;
const tooMany = (events, most, bytes) => events.length > most
  || new TextEncoder().encode(JSON.stringify(events)).byteLength > bytes + events.length * 2 + 2;

/** One part of a chat has the form that this page can draw. */
const whole = event => object(event) && integer(event.cursor) && EVENT_KINDS.has(event.kind) && event.evidence === "committed" && typeof event.text === "string"
  && (event.toolCallId === undefined || (typeof event.toolCallId === "string" && event.toolCallId && event.toolCallId.length <= 256))
  && (event.status === undefined || (typeof event.status === "string" && event.status.length <= 128))
  && (event.attachment === undefined || (object(event.attachment) && event.kind === "user"
    && integer(event.attachment.byteLength) && event.attachment.byteLength >= 1
    && typeof event.attachment.sha256 === "string" && /^[a-f0-9]{64}$/.test(event.attachment.sha256)
    && (event.attachment.type === "image" && ["image/png","image/jpeg","image/gif","image/webp","application/pdf"].includes(event.attachment.mimeType)
      || event.attachment.type === "audio" && event.attachment.mimeType === "audio/wav")));

/** The parts of the same chat that stand before `before`, in their order. Throws when one of them does not belong there. */
export function earlierParts(value, current, before) {
  const view = taskView(value?.task), { events } = value;
  if (view.taskId !== current.taskId || view.agentId !== current.agentId || view.history.status !== "authenticated"
    || typeof value.truncated !== "boolean" || !Array.isArray(events) || tooMany(events, MOST_EVENTS, MOST_BYTES)
    || events.some((event, index) => !whole(event) || event.cursor >= before || event.cursor < 1 || (index > 0 && event.cursor <= events[index - 1].cursor))) {
    throw new Error("AMC could not show the earlier answers. Load the page again.");
  }
  return { events, more: value.truncated };
}

/**
 * Validate the whole page before touching the DOM or advancing the committed cursor.
 * @param {unknown} value The raw poll response; nothing in it is trusted until validated here.
 * @param {{taskId: string, agentId: string, revision: number}} current
 * @param {number} cursor
 * @param {{maxEvents?: number, maxEventBytes?: number}} [limits]
 * @returns {{task: Record<string, any>, events: Array<Record<string, any> & {cursor: number}>, truncated: boolean, page?: Record<string, any>}}
 */
export function validateNativeTaskPoll(value, current, cursor, limits = {}) {
  if (!object(value) || !Array.isArray(value.events) || typeof value.truncated !== "boolean") throw new Error("Unsupported task event response. Refresh status before continuing.");
  const view = taskView(value.task), page = value.page;
  if (page !== undefined && (!object(page) || page.format !== "amc-session-event-page-v1" || page.committed !== true
    || page.sessionId !== view.sessionId || page.agentId !== view.agentId || value.truncated
    || !integer(page.headSeq) || !integer(page.firstSeq) || !integer(page.nextSeq) || page.firstSeq !== cursor + 1
    || page.nextSeq < page.firstSeq || page.nextSeq > page.headSeq + 1
    || typeof page.headEventHash !== "string" || !/^[a-f0-9]{64}$/.test(page.headEventHash)
    || !(page.nextCursor === null || typeof page.nextCursor === "string" && page.nextCursor.length > 0 && page.nextCursor.length <= 2048)
    || typeof page.resumeCursor !== "string" || !page.resumeCursor || page.resumeCursor.length > 2048
    || (page.nextCursor === null ? page.nextSeq !== page.headSeq + 1 : page.nextSeq <= page.firstSeq || page.nextSeq > page.headSeq)
    || view.history.status !== "authenticated")) {
    throw new Error("The verified task page identity or sequence is invalid. No partial page was displayed.");
  }
  if (view.taskId !== current.taskId || view.agentId !== current.agentId || view.revision < current.revision) {
    throw new Error("Task identity or revision changed unexpectedly. No updates were applied.");
  }
  if (tooMany(value.events, Math.max(1, Math.min(limits.maxEvents || MOST_EVENTS, MOST_EVENTS)), Math.max(1, Math.min(limits.maxEventBytes || MOST_BYTES, MOST_BYTES)))) {
    throw new Error("The task event page exceeded its display bound. No partial page was applied.");
  }
  if (view.history.status !== "authenticated") {
    if (value.events.length || view.approvals.length) throw new Error("Studio supplied activity without authenticated history. No activity was displayed.");
    return { task: view, events: [], truncated: value.truncated };
  }
  if (page === undefined && (view.nextCursor < cursor || view.firstCursor < 1 || view.firstCursor > view.nextCursor + 1)) {
    throw new Error("The committed event cursor moved backwards. Refresh status from cursor zero.");
  }
  let previous = page === undefined ? 0 : cursor, observed = cursor;
  for (const event of value.events) {
    if (!whole(event) || event.cursor <= previous || event.cursor < (page?.firstSeq ?? view.firstCursor)
      || event.cursor >= (page?.nextSeq ?? view.nextCursor + 1)) {
      throw new Error("Unsupported or out-of-order committed task update. No partial page was displayed.");
    }
    previous = event.cursor;
    if (event.cursor <= cursor) continue;
    if (page === undefined && !value.truncated && event.cursor !== observed + 1) throw new Error("Task updates contain an unexplained cursor gap. Refresh the original history.");
    observed = event.cursor;
  }
  if (page === undefined && !value.truncated && observed !== view.nextCursor) throw new Error("Studio omitted updates without a retention notice. Refresh the original history.");
  return { task: view, events: value.events.filter(event => event.cursor > cursor), truncated: value.truncated, ...(page === undefined ? {} : { page }) };
}
