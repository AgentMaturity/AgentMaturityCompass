/**
 * A new chat that comes from an old one. By itself it only names the old chat (P2-13). With `words` it begins with the
 * conversation so far, as text that every AI can read (src/session/forkWords.ts): that is how a person changes the AI in
 * the middle, asks again, or changes an earlier message.
 */
import { chatMaxTokens } from "../llm/chatOutputLimit.js";
import { AMCNativeRefusedError } from "../sdk/nativeAgentErrors.js";
import { prepareForkWords, type ForkWords, type PreparedForkWords } from "../session/forkWords.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { assertSessionOwnerAvailable } from "../session/sessionOwnership.js";
import type { EvidenceEvent } from "../types.js";
import { assertChosenAi } from "./nativeTaskConnections.js";
import { nativeTaskId, taskBodyHash, type NativeTaskDescriptor, type NativeTaskDescriptors } from "./nativeTaskDescriptors.js";
import type { Entry } from "./nativeTaskEntry.js";
import { assertNativeTaskData, nativeTaskForkSchema } from "./nativeTaskInput.js";
import { settingsForNext } from "./nativeTaskSettings.js";
import { authenticatedHistory } from "./nativeTaskProjection.js";
import { SETTLE_MS } from "./nativeTaskReads.js";
import { assertNativeStorageAdmission } from "./nativeResidency.js";
import { assertPersonal } from "./nativePlanChat.js";
import { assertContinuable } from "./nativeTrial.js";
import { goesOnElsewhere, startProgram, whyNot } from "./nativeTaskWake.js";
import { NativeTaskServiceError, type NativeTaskActor, type NativeTaskConfiguration, type NativeTaskService, type NativeTaskView } from "./nativeTaskTypes.js";

export interface ForkHooks {
  readonly workspace: string;
  readonly descriptors: NativeTaskDescriptors;
  control(actor: NativeTaskActor, taskId: string, expectedRevision: number): Entry;
  assertOwner(actor: NativeTaskActor, d: NativeTaskDescriptor): void;
  assertUniqueSubmission(actor: NativeTaskActor, taskId: string, requestId: string): void;
  /** Refuses an AI that has no key, and tools that are not ready. */
  assertOffered(actor: NativeTaskActor, ai: Pick<NativeTaskDescriptor, "provider" | "model" | "tools">): Promise<NativeTaskConfiguration>;
  assertToolPin(d: NativeTaskDescriptor): void;
  capacity(needed: number, allowIdle: boolean): void;
  remember(d: NativeTaskDescriptor): Entry;
  prepare(actor: NativeTaskActor, entry: Entry, mode: { readonly forkFrom: string; readonly words?: ForkWords; readonly replaces?: Entry }): Promise<void>;
  stop(entry: Entry): Promise<void>;
  /** Ends the old chat, and names the new one in it. */
  endFor(old: Entry, continuedBy: string): Promise<void>;
  carryName(from: Entry, to: Entry): void;
  view(entry: Entry): NativeTaskView;
}

const unfinished = (): never => { throw new NativeTaskServiceError("TURN_BUSY", 409, "The last answer is not finished yet. Wait for it, or stop it, then try again."); };
/** An answer of this chat is being written, or its message is about to be sent. */
const answering = (entry: Entry): boolean => !!entry.turn || !!entry.work || ["starting", "running", "cancel-requested"].includes(entry.state);

export function nativeTaskFork(hooks: ForkHooks): NativeTaskService["fork"] {
  const { workspace, descriptors } = hooks;

  /** The checked record of the old chat. While other work is written to the same store, a read waits for a quiet moment. */
  async function recordOf(sessionId: string, agentId: string): Promise<readonly EvidenceEvent[]> {
    for (const deadline = Date.now() + SETTLE_MS; ; await new Promise(done => { setTimeout(done, 250); })) {
      try { return authenticatedHistory(workspace, sessionId, agentId).events; }
      catch (error) {
        if (!(error instanceof SessionHistoryRefused && error.code === "CHANGED"))
          throw new NativeTaskServiceError("FORK_TAMPERED", 409, "The record of this chat does not check out, so AMC copied nothing. Run amc verify to see what is wrong.");
        if (Date.now() > deadline)
          throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "AMC could not read the record of this chat, because other work was written to it all the time. Try again in a moment.");
      }
    }
  }

  /** Reads all that would be copied, so that a refusal leaves no new chat behind and the old one as it was. */
  async function assertCopyable(old: Entry, sessionId: string, { upTo }: ForkWords, target: Pick<NativeTaskDescriptor, "provider" | "model">): Promise<void> {
    if (answering(old) && upTo === undefined) unfinished();
    const events = await recordOf(sessionId, old.descriptor.agentId);
    let copy: PreparedForkWords;
    try { copy = prepareForkWords(workspace, events, upTo === undefined ? {} : { upTo }); }
    catch (error) {
      if (!(error instanceof SessionHistoryRefused)) throw error;
      throw new NativeTaskServiceError(`FORK_${error.code}`, 409, error.message.slice(error.code.length + 2));
    }
    // An answer whose process is gone is not written any more. The new chat then starts without it.
    if (copy.openTurn) try { assertSessionOwnerAvailable(events.at(-1)!); } catch { unfinished(); }
    // When retrying the very first question the copied prefix is empty. Its destination must still be allowed.
    const failed = old.descriptor.lastFailure?.revision === old.descriptor.revision;
    if ((copy.messages || failed) && target.model && (target.provider !== old.descriptor.provider || target.model !== old.descriptor.model)) {
      const { wordsDestination } = await import("./chatNext.js");
      if (!wordsDestination(workspace, old.descriptor, failed ? events : copy.rows, target.provider, target.model))
        throw new NativeTaskServiceError("DESTINATION_DENIED", 403, "The rules for this chat do not allow that AI to read it.");
    }
    if (upTo === undefined || upTo <= copy.messages) return;
    if (answering(old)) unfinished();
    throw new NativeTaskServiceError("FORK_UP_TO", 400, `This chat has ${copy.messages} ${copy.messages === 1 ? "message" : "messages"}. Choose a number from 0 to ${copy.messages}.`);
  }

  /** Nobody pressed anything, so AMC looks again itself: the failure, the order and the ticks of the person, and the rules. */
  async function assertTakesOver(old: NativeTaskDescriptor, actor: NativeTaskActor, ai: Pick<NativeTaskDescriptor, "provider" | "model">, upTo: number | undefined, config: NativeTaskConfiguration): Promise<void> {
    const { nextAi } = await import("./chatNext.js"), next = nextAi(workspace, old, actor, config);
    if (!next || next.provider !== ai.provider || next.model !== ai.model || next.takesOver === undefined || next.takesOver - 1 !== upTo)
      throw new NativeTaskServiceError("FORK_TAKE_OVER", 409, "This AI may not take over without a question. Choose it yourself in the chat.");
  }

  /** The new chat is ready, so the old one can go. A message that came to the old one in the meantime is not in the new one: then both stay. */
  async function takePlace(old: Entry, entry: Entry, expectedRevision: number): Promise<void> {
    if (old.descriptor.continuedBy !== undefined) {
      if (old.descriptor.continuedBy !== entry.descriptor.taskId) entry.error = "The old chat already goes on in another new chat.";
      return;
    }
    if (entry.preparation || entry.state === "failed" || entry.startupCancelled || !entry.descriptor.sessionId) return;
    try {
      if (old.descriptor.revision !== expectedRevision || answering(old)) throw new Error("The old chat went on");
      await hooks.endFor(old, entry.descriptor.taskId);
    } catch (error) {
      if (error instanceof NativeTaskServiceError && error.code === "NATIVE_TASK_CONTINUED") { entry.error = error.message; return; }
      if (old.descriptor.continuedBy === undefined) { entry.error = "The old chat changed in the meantime, so it stays in the list."; return; }
    }
    try { hooks.carryName(old, entry); } catch { /* Then the first words are its name. */ }
  }

  return async (actor, taskId, input) => {
    assertNativeTaskData(input);
    const parsed = nativeTaskForkSchema.safeParse(input);
    if (!parsed.success) throw new NativeTaskServiceError("INPUT_INVALID", 400, "AMC could not tell what to copy. Open the chat again.");
    const { clientRequestId, expectedRevision, upTo, provider, model, maxTokens, replaces, tools, takeOver } = parsed.data;
    const old = hooks.control(actor, taskId, expectedRevision), parent = old.descriptor, sessionId = parent.sessionId;
    assertContinuable(parent); assertPersonal(actor, parent);
    if (!sessionId) throw new NativeTaskServiceError("NO_SESSION", 409, "This chat never started, so there is nothing to go on with. Start a new chat.");
    if (tools !== undefined && parent.tools === "workspace")
      throw new NativeTaskServiceError("FORK_FOLDER", 409, "This chat works in a folder. Start a new chat for the web, or for a chat without a folder.");
    const sameCompany = provider === undefined || provider === parent.provider;
    const ai = { provider: provider ?? parent.provider, model: model ?? (sameCompany ? parent.model : null), tools: tools ?? parent.tools };
    assertChosenAi(actor, { ...ai, model: ai.model ?? undefined }); assertPersonal(actor, ai);
    const words: ForkWords | undefined = parsed.data.words && (upTo === undefined ? {} : { upTo });
    const childId = nativeTaskId(actor.principalId, clientRequestId), bodyHash = taskBodyHash({ fork: taskId, ...parsed.data });
    if (!descriptors.read(childId)) { // An exact retry of an admitted request starts nothing.
      if (replaces && parent.continuedBy !== undefined) throw goesOnElsewhere();
      if (replaces && answering(old)) unfinished();
      hooks.assertToolPin(parent);
      const config = await hooks.assertOffered(actor, ai);
      if (takeOver) await assertTakesOver(parent, actor, ai, upTo, config);
      if (words) await assertCopyable(old, sessionId, words, ai);
      else await recordOf(sessionId, parent.agentId);
    }
    let admitted = false;
    const d = descriptors.lock(() => {
      hooks.assertUniqueSubmission(actor, childId, clientRequestId);
      const existing = descriptors.read(childId);
      if (existing) {
        hooks.assertOwner(actor, existing);
        if (existing.submissions[0]!.bodyHash !== bodyHash || existing.trial !== undefined) throw new NativeTaskServiceError("REQUEST_CONFLICT", 409, "AMC already used this request for another chat. Load the page again.");
        return existing;
      }
      hooks.capacity(1, true); assertNativeStorageAdmission(workspace);
      if (descriptors.list().length >= 256) throw new NativeTaskServiceError("TASK_HISTORY_LIMIT", 409, "This workspace has 256 chats. Check an old chat, close it and archive it before you start another.");
      const now = Date.now(), sameAi = ai.provider === parent.provider && ai.model === parent.model;
      // A later copy still tells of it, as long as it holds that message.
      const tookOver = takeOver && upTo !== undefined ? { provider: parent.provider, message: upTo + 1 }
        : parent.tookOver && words && (upTo ?? parent.tookOver.message) >= parent.tookOver.message ? parent.tookOver : undefined;
      const descriptor: NativeTaskDescriptor = { kind: parent.kind, taskId: childId, principalId: parent.principalId, agentId: parent.agentId, demo: parent.demo,
        sessionId: null, ...ai, toolsDigest: parent.toolsDigest, ...(parent.toolNames ? { toolNames: [...parent.toolNames] } : {}),
        ...(parent.approvalMode ? { approvalMode: parent.approvalMode } : {}), ...settingsForNext(parent, ai, parsed.data.settings),
        ...(parent.validation ? { validation: parent.validation } : {}), maxSteps: parent.maxSteps,
        maxTokens: maxTokens ?? (sameAi ? parent.maxTokens : chatMaxTokens(ai.provider, ai.model)),
        createdAt: now, updatedAt: now, revision: 1, pendingTurn: false, closed: false, forkedFrom: { taskId, sessionId }, ...(tookOver ? { tookOver } : {}),
        submissions: [{ clientRequestId, bodyHash, revision: 1 }] };
      descriptors.write(descriptor); admitted = true; return descriptor;
    });
    const entry = hooks.remember(d);
    if (!admitted) { if (replaces) await takePlace(old, entry, expectedRevision); return hooks.view(entry); }
    let refusal: string | undefined;
    try { await startProgram(entry, () => hooks.prepare(actor, entry, { forkFrom: sessionId, ...(replaces ? { replaces: old } : {}), ...(words ? { words } : {}) })); }
    catch (error) {
      if (entry.startupCancelled) { await entry.finishing; return hooks.view(entry); }
      const reason = error instanceof AMCNativeRefusedError ? (error.data as { reason?: unknown } | undefined)?.reason : undefined;
      refusal = typeof reason === "string" && /^[A-Z_]{1,64}$/.test(reason) ? reason : undefined;
      entry.error = words && refusal === "UNSUPPORTED_FORMAT" // all else that has this reason was refused before
        ? "The old chat holds a text that AMC now hides as a secret, so its words cannot be copied. Start a new chat."
        : `AMC could not go on from the old chat. ${whyNot(error)}`;
      entry.admissionRefused = error instanceof NativeTaskServiceError || refusal !== undefined;
      await hooks.stop(entry); entry.state = "failed";
    }
    if (refusal) throw new NativeTaskServiceError(`FORK_${refusal}`, 409, entry.error!);
    if (replaces) await takePlace(old, entry, expectedRevision);
    return hooks.view(entry);
  };
}
