/**
 * A chat goes on without a button. A message to a chat whose process was released, was idle too long, failed or ended
 * with AMC starts that process again, through the same checks as the resume route. A chat that its person paused starts
 * only for a message that the person sends (nativeTaskPause.ts). Four processes run at a time. When one more is needed,
 * the person’s own idle chats give way first, oldest first.
 */
import { placeStamp } from "./nativeTaskConnections.js";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { hasNeverClosedPart } from "../ledger/neverClosedPart.js";
import { NEVER_CLOSED_FINDING, NEVER_CLOSED_NEXT_STEP } from "../session/startRefusal.js";
import { endYesesOfChat } from "../approvals/standing/grant.js";
import { activeUserRecord } from "../auth/authApi.js";
import { DEFAULT_STALE_AFTER_MS, recoverSession } from "../session/sessionRecovery.js";
import { authenticateJsonlContinuation, JsonlContinuationRefused } from "../session/jsonlContinuation.js";
import { AMCNativeRefusedError } from "../sdk/nativeAgentErrors.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import type { NativeTaskDescriptor, NativeTaskDescriptors } from "./nativeTaskDescriptors.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import type { ChatWay } from "./chatWay.js";
import type { Entry } from "./nativeTaskEntry.js";
import { commandsOf, keepCommands } from "./nativeTaskRest.js";
import { assertNotPaused } from "./nativeTaskPause.js";
import { TOO_LONG } from "./nativeTaskProjection.js";
import { NATIVE_TASK_MAX_MESSAGES, NativeTaskServiceError, type NativeTaskActor, type NativeTaskState } from "./nativeTaskTypes.js";

/** A pass of a ChatGPT plan is good for about an hour. After this time the next message gets a new one. */
const PLAN_PASS_MS = 50 * 60_000;

/** The chat holds one of the places: its process runs, or is being started. */
export const inUse = (entry: Entry): boolean => !!entry.client || !!entry.preparation || entry.state === "starting";

/** It neither writes nor waits for a decision. A background task and a reviewed example keep their place. */
const canGiveWay = (entry: Entry): boolean => !!entry.client && (entry.state === "idle" || entry.state === "failed")
  && !entry.turn && !entry.work && !entry.preparation && !entry.descriptor.detached && !entry.descriptor.trial;

/** Its last answer left a command running in the background, which ends with the chat. So this chat gives way after the quiet ones. */
const works = (entry: Entry): number => Number(entry.projection?.lastCheck?.reason === "background-work-running");

/** Count reservations on admission. Only a start that passed every check can displace another writer. */
export function nativeTaskPlaces(workspace: string, maxActive: number, descriptors: NativeTaskDescriptors,
  usedPlaces: () => Entry[], stopping: () => boolean, stop: (entry: Entry) => Promise<void>): {
    capacity(needed?: number, allowIdle?: boolean): void;
    takePlace(entry: Entry, replaces?: Entry): Promise<void>;
  } {
  const limit = () => resolveSessionStoreBackend(workspace) === "jsonl" ? 1 : maxActive;
  function capacity(needed = 1, allowIdle = false): void {
    if (stopping()) throw new NativeTaskServiceError("SHUTTING_DOWN", 409, "AMC is closing, so it starts nothing new. Start AMC again, then try again.");
    const most = limit();
    const busy = usedPlaces().filter(e => !allowIdle || (!canGiveWay(e) && !e.finishing));
    if (busy.length + needed > most) throw new NativeTaskServiceError("CAPACITY", 429, most === 1
      ? "Another chat is writing, and this folder has room for one at a time. Wait until it is finished, then send your message again."
      : needed === 2 ? "Two drafts need two free places. Close an idle chat and try again."
      : "Four chats are busy, and AMC runs four at a time. Wait until one is finished, or stop one, then try again.");
  }
  async function takePlace(entry: Entry, replaces?: Entry): Promise<void> {
    let asked: { readonly client: Entry["client"]; readonly commands: Awaited<ReturnType<typeof commandsOf>> } | undefined;
    for (;;) {
      checkStart(entry);
      const idle = descriptors.lock(() => {
        capacity(0, true);
        const current = descriptors.read(entry.descriptor.taskId);
        if (!current || current.revision !== entry.descriptor.revision || current.sessionId !== entry.descriptor.sessionId
          || current.continuedBy !== entry.descriptor.continuedBy || current.closed !== entry.descriptor.closed)
          throw new NativeTaskServiceError("TASK_CHANGED", 409, "This chat changed. Open it again.");
        const used = usedPlaces().filter(e => !e.checkingStart);
        if (used.length < limit()) { entry.checkingStart = false; return; }
        const other = (e: Entry) => Number(e.descriptor.principalId !== entry.descriptor.principalId);
        return used.find(e => e.finishing) ?? used.filter(canGiveWay).sort((a, b) =>
          Number(b === replaces) - Number(a === replaces) || works(a) - works(b) || other(a) - other(b) || a.touchedAt - b.touchedAt)[0];
      });
      if (!idle) return;
      if (!idle.finishing) {
        // Its person reads later what ran. The answer takes a moment, and a message can come meanwhile. So AMC chooses again after it.
        if (asked === undefined || asked.client !== idle.client) { asked = { client: idle.client, commands: await commandsOf(idle) }; continue; }
        keepCommands(idle, asked.commands);
      }
      await stop(idle);
    }
  }
  return { capacity, takePlace };
}

const BUSY: Partial<Record<NativeTaskState, string>> = {
  releasing: "This chat is stopping. Wait a moment, then send your message again.",
  starting: "This chat is just starting. Wait a moment, then send your message again.",
  running: "The last answer is not finished yet. Wait for it, or stop it, then send your message again.",
  "cancel-requested": "The last answer is being stopped. Wait a moment, then send your message again.",
  verifying: "AMC is checking the record of this chat. Wait a moment, then send your message again."
};

export const goesOnElsewhere = (): NativeTaskServiceError =>
  new NativeTaskServiceError("TASK_CONTINUED", 409, "This chat goes on in a new chat, so it takes no more messages. Open the new chat.");

/** Refuses a message that this chat cannot take, before any process is started for it. `byItself`: nobody pressed for this one. */
export function assertNextMessage(entry: Entry, d: NativeTaskDescriptor, expectedRevision: number, byItself?: true): void {
  if (d.archivedAt !== undefined) throw new NativeTaskServiceError("TASK_ARCHIVED", 409, "This chat is archived, so it takes no more messages. Start a new chat to go on.");
  if (d.continuedBy !== undefined) throw goesOnElsewhere();
  if (d.closed) throw new NativeTaskServiceError("TASK_CLOSED", 409, "This chat is closed, so it takes no more messages. Start a new chat to go on.");
  assertNotPaused(d, byItself);
  const busy = BUSY[entry.state];
  if (busy) throw new NativeTaskServiceError("TURN_BUSY", 409, busy);
  if (expectedRevision !== d.revision || d.revision !== entry.descriptor.revision)
    throw new NativeTaskServiceError("STALE_REVISION", 409, "This chat has a newer message than the one you read. Read it again, then send yours.");
  if (d.revision >= NATIVE_TASK_MAX_MESSAGES)
    throw new NativeTaskServiceError("TURN_LIMIT", 409, `This chat has ${NATIVE_TASK_MAX_MESSAGES.toLocaleString("en-US")} messages, and it cannot take more. Start a new chat to go on.`);
}

const BAD_RECORD = "Its record does not check out. In a terminal, amc session check shows what is wrong and what you can do.";
const LOST_RECORD = "AMC does not find its way through the record of this chat. Start a new chat to go on.";
/** Why a recorded chat did not start again, and what to do, by the reason its own process gave (src/session/sessionResume.ts) or by AMC's code. */
const WHY: Readonly<Record<string, string>> = {
  LIVE_WRITER: "It is open in another AMC window or in a terminal. Close it there, then try again.",
  CONFIGURATION_MISMATCH: "The instructions, tools or settings of this agent have changed since the chat began, and a chat keeps the ones it began with. Start a new chat to go on.",
  SEALED: "It was closed in the meantime. Start a new chat to go on.",
  TAMPERED: BAD_RECORD, ROLLBACK_DETECTED: BAD_RECORD, FORK_DETECTED: BAD_RECORD, MISSING: LOST_RECORD, UNRECOVERED: LOST_RECORD,
  UNRESOLVED_CHILD: "An agent that it started has not finished. Wait for that agent, then try again.",
  NATIVE_CREDENTIAL_MISSING: "AMC has no key for the AI company of this chat. Add the key, or unlock the password program that holds it, then try again.",
  NATIVE_SCOPE_CHANGED: "The tools that this agent may use have changed since the chat began. Start a new chat to go on."
};
export function whyNot(error: unknown, workspace: string): string {
  const reason = error instanceof AMCNativeRefusedError ? (error.data as { reason?: unknown } | null | undefined)?.reason
    : error instanceof NativeTaskServiceError ? error.code : undefined;
  if (reason === "TAMPERED" && hasNeverClosedPart(workspace)) return `${NEVER_CLOSED_FINDING} ${NEVER_CLOSED_NEXT_STEP}`;
  if (typeof reason === "string" && Object.hasOwn(WHY, reason)) return WHY[reason]!;
  return error instanceof NativeTaskServiceError ? error.message : "AMC could not start the program behind it. Try again, or start a new chat.";
}

export function checkStart(entry: Entry, signal = entry.startupAbort.signal): void {
  if (signal.aborted || entry.startupAbort.signal !== signal || entry.startupCancelled || entry.finishing)
    throw new NativeTaskServiceError("START_CANCELLED", 409, "This chat was stopped before your message was sent. Send it again.");
}

/** Install the promise before the first operation can yield or call back into Studio. Cleanup runs outside it,
 * so the stop that owns a partial client can wait for the whole start without waiting for itself. */
export async function startProgram(entry: Entry, start: () => Promise<void>): Promise<void> {
  if (entry.preparation || entry.finishing) throw new NativeTaskServiceError("TURN_BUSY", 409, BUSY.starting!);
  entry.checkingStart = true;
  entry.background = undefined;
  entry.state = "starting";
  entry.startupCancelled = false;
  entry.startupAbort = new AbortController();
  entry.touchedAt = Date.now();
  const signal = entry.startupAbort.signal;
  entry.preparation = Promise.resolve().then(() => { checkStart(entry, signal); return start(); });
  try {
    await entry.preparation;
    checkStart(entry, signal);
  } finally { entry.checkingStart = false; entry.preparation = undefined; }
}

/** Recover only the signed owner seen before dispatch, after the owned child actually closed. The ordinary
 * recovery path rechecks ownership and fences the head again when claiming it. */
function recoverInterrupted(workspace: string, sessionId: string, entry: Entry): void {
  const { interruptedAt, writer } = entry.projection!;
  if (interruptedAt === undefined || Date.now() - interruptedAt > DEFAULT_STALE_AFTER_MS) return;
  const exited = entry.exitedWriter;
  if (exited && writer?.state === "active" && exited.hostId === hostname() && writer.token === exited.token
    && writer.pid === exited.pid && writer.hostId === exited.hostId) {
    const report = recoverSession({ workspace, sessionId, observedExit: exited,
      claimant: { pid: process.pid, hostId: hostname(), bootId: randomUUID(), startedAt: Math.round(Date.now() - process.uptime() * 1000) } });
    if (report.verdict === "RECOVERED") return;
    if (report.verdict === "TAMPERED") throw new NativeTaskServiceError("RESUME_REFUSED", 409, BAD_RECORD);
  }
  throw new NativeTaskServiceError("RESUME_REFUSED", 409,
    "AMC lost the program behind this chat and waits a minute before it starts it again. Send your message again then. Your message was not sent.");
}

export interface WakeHooks {
  readonly workspace: string;
  /** How long one answer may take, and how long a process may still live at `now`. */
  timeLeft(entry: Entry): number;
  control(actor: NativeTaskActor, taskId: string, expectedRevision: number): Entry;
  capacity(needed: number, allowIdle: boolean): void;
  settledRefresh(entry: Entry): Promise<boolean>;
  prepare(actor: NativeTaskActor, entry: Entry): Promise<void>;
  persist(entry: Entry, patch: { readonly pendingTurn: false; readonly lastFailure: undefined }): void;
  stop(entry: Entry): Promise<void>;
}

export function nativeTaskWake(hooks: WakeHooks): {
  startAgain(actor: NativeTaskActor, entry: Entry): Promise<AbortSignal>;
  wake(actor: NativeTaskActor, entry: Entry, way?: ChatWay, byItself?: true): Promise<AbortSignal>;
} {
  /**
   * Starts the chat's process again on its own recorded session. What is known before the start is thrown and leaves the
   * chat as it was. A start that fails leaves the chat "failed", with the reason as its error.
   */
  async function startAgain(actor: NativeTaskActor, entry: Entry): Promise<AbortSignal> {
    const { sessionId, agentId, closed, archivedAt } = entry.descriptor, before = entry.state;
    if (inUse(entry) || entry.finishing || before === "verifying")
      throw new NativeTaskServiceError("ALREADY_ACTIVE", 409, BUSY[before] ?? "This chat is busy. Wait a moment, then try again.");
    if (archivedAt !== undefined) throw new NativeTaskServiceError("TASK_ARCHIVED", 409, "This chat is archived, so it cannot go on. Start a new chat.");
    if (!sessionId || closed) throw new NativeTaskServiceError("NOT_RESUMABLE", 409, closed
      ? "This chat is closed, so it cannot go on. Start a new chat." : "This chat never started, so it cannot go on. Start a new chat.");
    let preparing = false;
    const startup = startProgram(entry, async () => {
      hooks.capacity(0, true);
      const fresh = await hooks.settledRefresh(entry);
      checkStart(entry);
      if (entry.tooLong) throw new NativeTaskServiceError("CHAT_TOO_LONG", 409, TOO_LONG);
      if (!fresh || !entry.projection) throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, entry.changedSince === undefined
        ? "AMC could not check the record of this chat, so it did not go on with it. In a terminal, amc session check shows what is wrong and what you can do."
        : "AMC could not read the record of this chat, because other work was written to it all the time. Try again in a moment.");
      if (entry.projection.closed) throw new NativeTaskServiceError("RESUME_REFUSED", 409,
        `This chat could not start again. ${WHY.SEALED} Your message was not sent.`);
      if (entry.projection.history.backend === "jsonl") {
        try { authenticateJsonlContinuation({ workspace: hooks.workspace, sessionId, agentId, verifyPayloads: false }); }
        catch (error) {
          throw new NativeTaskServiceError("RECOVERY_REFUSED", 409, error instanceof JsonlContinuationRefused ? error.message
            : "AMC could not check the record of this chat. In a terminal, amc session check shows what is wrong and what you can do.");
        }
      } else recoverInterrupted(hooks.workspace, sessionId, entry);
      checkStart(entry);
      preparing = true;
      await hooks.prepare(actor, entry);
      checkStart(entry);
      hooks.persist(entry, { pendingTurn: false, lastFailure: undefined });
    });
    const signal = entry.startupAbort.signal;
    try { await startup; }
    catch (error) {
      if (signal.aborted) await entry.finishing;
      else {
        if (!preparing) { entry.state = before; throw error; }
        entry.error = `This chat could not start again. ${whyNot(error, hooks.workspace)}`;
        await hooks.stop(entry);
        entry.state = "failed";
      }
    }
    return signal;
  }

  /** The program has the time of one whole answer. The pass of a ChatGPT plan ends earlier, so there its age counts. */
  const lasts = (entry: Entry): boolean => entry.planStopsAt === undefined ? hooks.timeLeft(entry) >= entry.times.turnTimeoutMs : Date.now() - entry.runtimeStartedAt < PLAN_PASS_MS;
  /** Before a message is admitted: the chat's process runs in the way of this message, and has at least the time that one answer may take.
   *  Its person can pause the chat while its old process ends, and while the new one starts. Then a message that nobody pressed for ends here. */
  async function wake(actor: NativeTaskActor, entry: Entry, way?: ChatWay, byItself?: true): Promise<AbortSignal> {
    if (entry.preparation || entry.finishing) throw new NativeTaskServiceError("TURN_BUSY", 409, BUSY.starting!);
    entry.wayWanted = way ?? "usual";
    const { sessionId } = entry.descriptor;
    if (way === "ask-all" && sessionId) await endYesesOfChat(hooks.workspace, sessionId, activeUserRecord(hooks.workspace, browserPerson(actor.principalId) ?? "")?.username ?? actor.principalId);
    if (entry.client && entry.state === "idle" && entry.wayRunning === entry.wayWanted && lasts(entry) && entry.place === placeStamp(hooks.workspace, entry.descriptor)) return entry.startupAbort.signal;
    if (entry.client) await hooks.stop(entry);
    if (byItself) assertNotPaused(hooks.control(actor, entry.descriptor.taskId, entry.descriptor.revision).descriptor, true);
    const signal = await startAgain(actor, entry);
    assertNotPaused(entry.descriptor, byItself);
    if (entry.state === "failed") throw new NativeTaskServiceError("RESUME_REFUSED", 409, `${entry.error} Your message was not sent.`);
    checkStart(entry, signal);
    return signal;
  }
  return { startAgain, wake };
}
