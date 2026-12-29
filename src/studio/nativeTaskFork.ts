/**
 * A new chat that comes from an old one. By itself it only names the old chat (P2-13). With `words` it begins with the
 * conversation so far, as text that every AI can read (src/session/forkWords.ts): that is how a person changes the AI in
 * the middle, asks again, or changes an earlier message. With `whole` it begins with all of it, the steps too
 * (src/session/forkConversation.ts): a chat with a folder goes on that way, and so does a chat of the terminal. Where AMC
 * cannot copy the steps, such a chat goes on with its words, and the page says that the steps stayed in the old chat.
 */
import { assertSetupKept } from "./chatSetup.js";
import { handedIn } from "./handedOver.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import { eligibleStudioTools } from "../agent/nativeToolSelection.js";
import { chatMaxTokens } from "../llm/chatOutputLimit.js";
import { parseToolSchemas } from "../llm/request/requestSources.js";
import { STUDIO_TRIAL_PROVIDERS } from "../llm/studioProviders.js";
import { AMCNativeRefusedError } from "../sdk/nativeAgentErrors.js";
import { readEventPayload } from "../session/eventPayload.js";
import { prepareForkConversation, selectForkPrefix } from "../session/forkConversation.js";
import { prepareForkWords, type ForkWords, type PreparedForkWords } from "../session/forkWords.js";
import { BACKGROUND_TOOLS } from "../setup/startingRules.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { assertSessionOwnerAvailable } from "../session/sessionOwnership.js";
import { FOLDER_TOOL } from "../toolhub/folderFields.js";
import { openFoldersNow } from "../toolhub/openFolders.js";
import { needOf, type AskUserItem, type Need } from "../tools/builtin/askUserTool.js";
import type { EvidenceEvent } from "../types.js";
import { assertFolderCopy, namesInCopy } from "./chatCopyFolder.js";
import { copyOfRows } from "../session/chatCopyRow.js";
import { waysHere } from "./chatWay.js";
import { pinnable } from "./chatToolNames.js";
import { folderChatMode } from "./folderChatApproval.js";
import { assertChosenAi } from "./nativeTaskConnections.js";
import { nativeTaskId, taskBodyHash, type NativeTaskDescriptor, type NativeTaskDescriptors } from "./nativeTaskDescriptors.js";
import type { Entry } from "./nativeTaskEntry.js";
import { assertNativeTaskData, nativeTaskForkSchema } from "./nativeTaskInput.js";
import { askedBeforeAll } from "../harness/harnessRows.js";
import type { ChatAi } from "../settings/chatSettings.js";
import { checkedPrivate } from "./nativeTaskPrivate.js";
import { chosenSteps, settingsForChat, settingsForNext } from "./nativeTaskSettings.js";
import type { ChatOfAi } from "./nativeTaskTools.js";
import { authenticatedHistory, ChatTooLongError, MOST_COPIED_BYTES } from "./nativeTaskProjection.js";
import { SETTLE_MS } from "./nativeTaskReads.js";
import { assertNativeStorageAdmission } from "./nativeResidency.js";
import { assertPersonal } from "./nativePlanChat.js";
import { assertContinuable } from "./nativeTrial.js";
import { assertNotPaused, markPause } from "./nativeTaskPause.js";
import { goesOnElsewhere, startProgram, whyNot } from "./nativeTaskWake.js";
import { NativeTaskServiceError, type NativeTaskActor, type NativeTaskConfiguration, type NativeTaskService, type NativeTaskView } from "./nativeTaskTypes.js";

/** What a new chat takes along from the session it comes from. Nothing, its words, or the whole conversation. */
export interface CopyMode { readonly forkFrom: string; readonly words?: ForkWords; readonly whole?: true; readonly replaces?: Entry }

/** Why AMC cannot copy all of a chat, by the code of `prepareForkConversation`. */
export const noCopyWords = (code: unknown): string =>
  code === "UNSUPPORTED_FORMAT" ? "AMC cannot copy this chat yet. A part of it cannot go along: for example sound, a picture without an answer, or an answer of an AI whose chats AMC cannot copy."
    : code === "UNSEALED" ? "AMC cannot copy this chat now: its last answer did not end." : "AMC cannot read all words of this chat, so it does not copy it.";

const unfinished = (): never => { throw new NativeTaskServiceError("TURN_BUSY", 409, "The last answer is not finished yet. Wait for it, or stop it, then try again."); };
/** An answer whose process is gone is not written any more. The new chat then starts without it. */
function assertNobodyWrites(copy: PreparedForkWords, rows: readonly EvidenceEvent[]): void {
  if (copy.openTurn) try { assertSessionOwnerAvailable(rows.at(-1)!); } catch { unfinished(); }
}

/** All of a chat for `ai`, read before a new one exists: with its steps, or as words when it has no steps, when AMC cannot copy them, or when its last answer broke off. The steps then stay in the old chat. */
function wholeCopy(workspace: string, rows: readonly EvidenceEvent[], ai: Pick<NativeTaskDescriptor, "provider" | "model">): Pick<CopyMode, "whole" | "words"> {
  try { prepareForkConversation(workspace, selectForkPrefix(rows).rows, ai); return { whole: true }; }
  catch (error) {
    if (!(error instanceof SessionHistoryRefused)) throw error;
    if (error.code !== "UNSUPPORTED_FORMAT" && error.code !== "UNSEALED") throw new NativeTaskServiceError(`FORK_${error.code}`, 409, noCopyWords(error.code));
    for (const words of [{}, { stepsStay: true }] as const) {
      let copy: PreparedForkWords;
      try { copy = prepareForkWords(workspace, rows, words); }
      catch (again) { if (again instanceof SessionHistoryRefused) continue; throw again; }
      assertNobodyWrites(copy, rows);
      return { words };
    }
    throw new NativeTaskServiceError(`FORK_${error.code}`, 409, "AMC cannot copy this chat: some of its words are not in its record any more.");
  }
}

/** The tools that the AI was offered in this chat. An answer that only planned had fewer of them. A chat's record says no more about a list that somebody chose for it. */
function offeredTools(workspace: string, rows: readonly EvidenceEvent[]): readonly string[] {
  const cited = new Set(rows.flatMap(row => row.event_type === "request/header" ? parseRequestHeaderMeta(row.meta_json)?.toolSchemaEventId ?? [] : []));
  return [...new Set(rows.filter(({ id }) => cited.has(id)).flatMap(row => {
    const read = readEventPayload(workspace, row);
    return (read.status === "ok" ? parseToolSchemas(read.bytes) ?? [] : []).map(tool => tool.name);
  }))];
}

export interface ForkHooks {
  readonly workspace: string;
  /** The steps that an answer of a new chat may take. */
  readonly maxSteps: number;
  readonly descriptors: NativeTaskDescriptors;
  control(actor: NativeTaskActor, taskId: string, expectedRevision: number): Entry;
  assertOwner(actor: NativeTaskActor, d: NativeTaskDescriptor): void;
  assertUniqueSubmission(actor: NativeTaskActor, taskId: string, requestId: string): void;
  /** Refuses an AI that has no key, and tools that are not ready. */
  assertOffered(actor: NativeTaskActor, ai: Pick<NativeTaskDescriptor, "provider" | "model" | "tools">): Promise<NativeTaskConfiguration>;
  assertToolPin(d: NativeTaskDescriptor): void;
  /** The signed list of tools of today, for a new chat with a folder. */
  toolsNow(actor: NativeTaskActor): Pick<NativeTaskDescriptor, "toolsDigest" | "toolNames">;
  /** This chat had every tool that a new chat had when it began. */
  hadAll(actor: NativeTaskActor, d: NativeTaskDescriptor, had: readonly string[]): boolean;
  capacity(needed: number, allowIdle: boolean): void;
  remember(d: NativeTaskDescriptor): Entry;
  prepare(actor: NativeTaskActor, entry: Entry, mode: CopyMode): Promise<void>;
  stop(entry: Entry): Promise<void>;
  /** Ends the old chat, and names the new one in it. */
  endFor(old: Entry, continuedBy: string): Promise<void>;
  carryName(from: Entry, to: Entry): void;
  view(entry: Entry): NativeTaskView;
  /** The AI, with what this workspace adds to the settings of such a chat. */
  chatAi(ai: ChatAi, chat: ChatOfAi): ChatAi;
}

/** An answer of this chat is being written, or its message is about to be sent. */
const answering = (entry: Entry): boolean => !!entry.turn || !!entry.work || ["starting", "running", "cancel-requested"].includes(entry.state);

const NEEDED_TOOLS: Readonly<Record<Need, readonly string[]>> = { command: ["bash", ...BACKGROUND_TOOLS.map(({ name }) => name)], page: ["web_fetch"], folder: [FOLDER_TOOL] };
const STILL_CLOSED: Readonly<Record<Need, string>> = { command: "Commands are still off in this folder. An owner switches them on first.", page: "Web pages are still closed in this folder. An owner opens them first.",
  folder: "The other folder is still closed. An owner opens it first." };
/** What the AI needed, when the last thing that it put in front of the person was such a wish (src/agent/handOver.ts). */
function lastNeed(workspace: string, rows: readonly EvidenceEvent[]): (AskUserItem & { readonly need: Need }) | undefined {
  const last = rows.filter(row => row.event_type === "turn/start" || row.event_type === "turn/end").at(-1);
  const end = last?.event_type === "turn/end" ? readTurnEndMeta(last.meta_json) : null;
  const question = end && handedIn(workspace, rows, end)?.questions?.[0], need = question && needOf(question);
  return question && need ? { ...question, need } : undefined;
}

export function nativeTaskFork(hooks: ForkHooks): Pick<NativeTaskService, "fork" | "fromTerminal"> {
  const { workspace, descriptors } = hooks;

  /**
   * Today's signed list for a copy, with only the tools that the old chat had. A plan, a signed set-up or the person can have
   * given it fewer than the folder allowed, and then the copy has no more either.
   * `more`: commands, web pages or other folders that the AI asked for while the folder had none. Null: nobody kept a tool
   * from the old chat (`hadAll`), so the copy has what a new chat of this person has today.
   */
  function toolsToday(actor: NativeTaskActor, folderCopy: string | undefined, had: readonly string[], more: readonly string[] | null = []): Pick<NativeTaskDescriptor, "toolsDigest" | "toolNames"> | null {
    const { toolsDigest, toolNames = [] } = hooks.toolsNow(actor);
    // A tool that needs another one goes with it. The shell was looked at already in `toolsNow`.
    const same = toolNames.filter(name => more === null || had.includes(name) || more.includes(name)).map(name => ({ name })), kept = namesInCopy(folderCopy, [...pinnable(eligibleStudioTools(same, "confined", true), same)].sort());
    return kept.length > 0 ? { toolsDigest, toolNames: kept } : null;
  }

  /** The checked record of the old chat. While other work is written to the same store, a read waits for a quiet moment. */
  async function recordOf(sessionId: string, agentId: string): Promise<readonly EvidenceEvent[]> {
    for (const deadline = Date.now() + SETTLE_MS; ; await new Promise(done => { setTimeout(done, 250); })) {
      try { return authenticatedHistory(workspace, sessionId, agentId, undefined, MOST_COPIED_BYTES).events; }
      catch (error) {
        if (error instanceof ChatTooLongError) throw new NativeTaskServiceError("CHAT_TOO_LONG", 409, error.message);
        if (!(error instanceof SessionHistoryRefused && error.code === "CHANGED"))
          throw new NativeTaskServiceError("FORK_TAMPERED", 409, "The record of this chat does not check out, so AMC copied nothing. In a terminal, amc session check shows what is wrong and what you can do.");
        if (Date.now() > deadline)
          throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "AMC could not read the record of this chat, because other work was written to it all the time. Try again in a moment.");
      }
    }
  }

  /** Another AI goes on: the rules must let it read what the old one read. */
  async function assertMayRead(old: NativeTaskDescriptor, rows: readonly EvidenceEvent[], { provider, model }: Pick<NativeTaskDescriptor, "provider" | "model">): Promise<void> {
    if (!model || (provider === old.provider && model === old.model)) return;
    const { wordsDestination } = await import("./chatNext.js");
    if (!wordsDestination(workspace, old, rows, provider, model))
      throw new NativeTaskServiceError("DESTINATION_DENIED", 403, "The rules for this chat do not allow that AI to read it.");
  }

  /** Reads all that would be copied, so that a refusal leaves no new chat behind and the old one as it was. */
  async function assertCopyable(old: Entry, sessionId: string, words: ForkWords, target: Pick<NativeTaskDescriptor, "provider" | "model">): Promise<void> {
    const { upTo } = words;
    if (answering(old) && upTo === undefined) unfinished();
    const events = await recordOf(sessionId, old.descriptor.agentId);
    let copy: PreparedForkWords;
    try { copy = prepareForkWords(workspace, events, words); }
    catch (error) {
      if (!(error instanceof SessionHistoryRefused)) throw error;
      throw new NativeTaskServiceError(`FORK_${error.code}`, 409, error.message.slice(error.code.length + 2));
    }
    assertNobodyWrites(copy, events);
    // When retrying the very first question the copied prefix is empty. Its destination must still be allowed.
    const failed = old.descriptor.lastFailure?.revision === old.descriptor.revision;
    if (copy.messages || failed) await assertMayRead(old.descriptor, failed ? events : copy.rows, target);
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

  /** Starts the program of an admitted copy. A copy that the record refuses fails with the reason. */
  async function begin(actor: NativeTaskActor, entry: Entry, mode: CopyMode): Promise<void> {
    try { await startProgram(entry, () => hooks.prepare(actor, entry, mode)); }
    catch (error) {
      if (entry.startupCancelled) { await entry.finishing; return; }
      const reason = error instanceof AMCNativeRefusedError ? (error.data as { reason?: unknown } | undefined)?.reason : undefined;
      const refusal = typeof reason === "string" && /^[A-Z_]{1,64}$/.test(reason) ? reason : undefined;
      entry.error = (mode.words || mode.whole) && refusal === "UNSUPPORTED_FORMAT" // all else that has this reason was refused before
        ? "The old chat holds a text that AMC now hides as a secret, so its words cannot be copied. Start a new chat."
        : `AMC could not go on from the old chat. ${whyNot(error, hooks.workspace)}`;
      entry.admissionRefused = error instanceof NativeTaskServiceError || refusal !== undefined;
      await hooks.stop(entry); entry.state = "failed";
      if (refusal) throw new NativeTaskServiceError(`FORK_${refusal}`, 409, entry.error);
    }
  }

  const fork: NativeTaskService["fork"] = async (actor, taskId, input) => {
    assertNativeTaskData(input);
    const parsed = nativeTaskForkSchema.safeParse(input);
    if (!parsed.success) throw new NativeTaskServiceError("INPUT_INVALID", 400, "AMC could not tell what to copy. Open the chat again.");
    const { byItself = parsed.data.takeOver, ...wish } = parsed.data; // nobody pressed for this copy
    const { clientRequestId, expectedRevision, upTo, provider, model, maxTokens, replaces, tools: web, takeOver, whole, newTools, asked, stepsStay, again } = wish;
    const old = hooks.control(actor, taskId, expectedRevision), parent = old.descriptor, sessionId = parent.sessionId;
    assertContinuable(parent); assertPersonal(actor, parent);
    if (!sessionId) throw new NativeTaskServiceError("NO_SESSION", 409, "This chat never started, so there is nothing to go on with. Start a new chat.");
    if (web !== undefined && parent.tools === "workspace")
      throw new NativeTaskServiceError("FORK_FOLDER", 409, "This chat works in a folder. Start a new chat for the web, or for a chat without a folder.");
    const sameCompany = provider === undefined || provider === parent.provider;
    const ai = { provider: provider ?? parent.provider, model: model ?? (sameCompany ? parent.model : null), tools: web ?? parent.tools };
    assertChosenAi(actor, { ...ai, model: ai.model ?? undefined }); assertPersonal(actor, ai);
    assertSetupKept(workspace, parent, ai, parsed.data); assertFolderCopy(workspace, parent);
    const words: ForkWords | undefined = parsed.data.words && { ...(upTo === undefined ? {} : { upTo }), ...(stepsStay && { stepsStay }) };
    let copy: Pick<CopyMode, "whole" | "words"> = words ? { words } : {}, tools: ReturnType<typeof toolsToday> = null;
    const childId = nativeTaskId(actor.principalId, clientRequestId), bodyHash = taskBodyHash({ fork: taskId, ...wish }); // the same copy, also when a press asks for it again
    if (!descriptors.read(childId)) { // An exact retry of an admitted request starts nothing.
      assertNotPaused(parent, byItself);
      if (replaces && parent.continuedBy !== undefined) throw goesOnElsewhere();
      if (replaces && answering(old)) unfinished();
      if (!newTools) hooks.assertToolPin(parent);
      const config = await hooks.assertOffered(actor, ai);
      if (takeOver) await assertTakesOver(parent, actor, ai, upTo, config);
      if (whole && answering(old)) unfinished();
      if (words) await assertCopyable(old, sessionId, words, ai);
      else if (whole) {
        const rows = await recordOf(sessionId, parent.agentId);
        await assertMayRead(parent, rows, ai);
        copy = wholeCopy(workspace, rows, ai);
        // The person pressed "Go on under the new rules": the signed record of the copy names the old list and the one of today.
        if (newTools && parent.tools === "workspace") {
          // `ask_user` asks only for a tool that the folder did not have (or that this chat has), so nobody kept it from this chat alone.
          const { need, folder } = (asked ? lastNeed(workspace, rows) : undefined) ?? {};
          if (asked && need === undefined) throw new NativeTaskServiceError("NOTHING_ASKED", 409, "This chat did not ask for more. Start a new chat to use other tools.");
          const had = parent.toolNames ?? offeredTools(workspace, rows);
          tools = toolsToday(actor, parent.folderCopy, had, need !== undefined ? NEEDED_TOOLS[need] : hooks.hadAll(actor, parent, had) ? null : []);
          if (need !== undefined && (!tools?.toolNames?.includes(NEEDED_TOOLS[need][0]!) || folder !== undefined && !openFoldersNow(workspace, parent.agentId).includes(folder))) throw new NativeTaskServiceError("STILL_CLOSED", 409, STILL_CLOSED[need]);
          if (tools === null) throw new NativeTaskServiceError("TOOLS_GONE", 409, "The rules of this folder allow none of the tools that this chat had, so it cannot go on. Start a new chat.");
        }
      }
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
      assertNotPaused(descriptors.read(taskId) ?? parent, byItself); // its person can pause it while AMC reads it
      hooks.capacity(1, true); assertNativeStorageAdmission(workspace);
      descriptors.assertRoom();
      const now = Date.now(), sameAi = ai.provider === parent.provider && ai.model === parent.model;
      // A later copy still tells of it, as long as it holds that message.
      const tookOver = takeOver && upTo !== undefined ? { provider: parent.provider, message: upTo + 1 }
        : parent.tookOver && (words || whole) && (upTo ?? parent.tookOver.message) >= parent.tookOver.message ? parent.tookOver : undefined;
      const next = checkedPrivate(workspace, actor.principalId, ai, settingsForNext(parent, hooks.chatAi({ ...ai, agentId: parent.agentId }, { ...parent, ...tools }), parsed.data.settings)), effort = next.settings?.["chat.effort"];
      const keepsLength = sameAi && effort === parent.settings?.["chat.effort"] && parsed.data.settings?.["chat.max-tokens"] === undefined;
      // An earlier question in other words: the old chat stays in the list too, so the first message of its own names the copy. A later copy that takes its place keeps that name, and so does the same question to another AI.
      const before = parent.forkedFrom?.named, named = words && !replaces && !again ? upTo || undefined : before !== undefined && (upTo ?? before) >= before ? before : undefined;
      const wentByItself = words || whole ? parent.wentByItself?.filter(message => upTo === undefined || message <= upTo) : undefined;
      const descriptor: NativeTaskDescriptor = { kind: parent.kind, taskId: childId, principalId: parent.principalId, agentId: parent.agentId, demo: parent.demo,
        sessionId: null, ...ai, toolsDigest: parent.toolsDigest, ...(parent.toolNames ? { toolNames: [...parent.toolNames] } : {}), ...(parent.folderCopy ? { folderCopy: parent.folderCopy } : {}), ...(parent.mcp ? { mcp: parent.mcp } : {}), ...tools,
        ...(parent.approvalMode === "refuse" ? folderChatMode(workspace, { ...actor, pageChat: true }) : parent.approvalMode ? { approvalMode: parent.approvalMode } : {}), ...(parent.setup ? { setup: { ...parent.setup } } : {}), ...(parent.way === "ask-all" || parent.wayBefore ? { way: "ask-all" as const } : {}), ...next,
        ...(parent.validation ? { validation: parent.validation } : {}), maxSteps: chosenSteps(parsed.data.settings) ?? parent.maxSteps,
        maxTokens: maxTokens ?? (keepsLength ? parent.maxTokens
          : chatMaxTokens(ai.provider, ai.model, { effort, length: next.settings?.["chat.max-tokens"], workspace, agentId: parent.agentId })),
        createdAt: now, updatedAt: now, revision: 1, pendingTurn: false, closed: false, forkedFrom: { taskId, sessionId, ...(tools && { toolsDigest: parent.toolsDigest! }), ...(copy.words?.stepsStay && { stepsStay: true as const }), ...(named !== undefined && { named }) }, ...(tookOver ? { tookOver } : {}), ...(wentByItself?.length ? { wentByItself } : {}),
        submissions: [{ clientRequestId, bodyHash, revision: 1 }] };
      descriptors.write(descriptor); admitted = true; return descriptor;
    });
    const entry = hooks.remember(d);
    if (admitted) await begin(actor, entry, { forkFrom: sessionId, ...(replaces ? { replaces: old } : {}), ...copy });
    const before = byItself ? descriptors.read(taskId) : null;
    if (before?.pausedByPerson) { // Its person paused it while the copy started. The old chat stays, and their next message goes into it.
      if (admitted) { markPause(descriptors, entry, true); await hooks.stop(entry); }
      assertNotPaused(before, byItself);
    }
    if (replaces && !entry.startupCancelled) await takePlace(old, entry, expectedRevision);
    return hooks.view(entry);
  };

  /** A chat of the terminal goes on in the browser: a new chat of this person with the same AI and all of the conversation. */
  const fromTerminal: NativeTaskService["fromTerminal"] = async (actor, sessionId, clientRequestId, { chat, admit }) => {
    const taskId = nativeTaskId(actor.principalId, clientRequestId), bodyHash = taskBodyHash({ terminal: sessionId, clientRequestId });
    const known = descriptors.read(taskId);
    if (known) { // The same press once more: no second copy.
      hooks.assertOwner(actor, known);
      if (known.submissions[0]!.bodyHash !== bodyHash) throw new NativeTaskServiceError("REQUEST_CONFLICT", 409, "AMC already used this request for another chat. Load the page again.");
      return hooks.view(hooks.remember(known));
    }
    const { ai: used, state } = chat();
    if (state === "busy") throw new NativeTaskServiceError("CHAT_IN_TERMINAL", 409, "This chat is open in a terminal. End it there, then go on here.");
    if (state === "stopped") throw new NativeTaskServiceError("CHAT_CUT_OFF", 409, `Its last answer was cut off. Repair it first in the terminal: amc session recover ${sessionId}`);
    const provider = STUDIO_TRIAL_PROVIDERS.find(id => id === used?.provider);
    if (!provider) throw new NativeTaskServiceError("AI_NOT_HERE", 409, "The AI of this chat works only in the terminal.");
    const rows = await recordOf(sessionId, actor.agentId), copy = wholeCopy(workspace, rows, { provider, model: used!.model });
    const asked = parseRequestHeaderMeta(rows.filter(row => row.event_type === "request/header").at(-1)?.meta_json ?? "{}");
    const worked = rows.some(row => row.event_type === "tool/call"), folderCopy = copyOfRows(rows);
    const today = asked?.toolSchemaEventId != null || worked ? toolsToday(actor, folderCopy, offeredTools(workspace, rows)) : null, folder = today !== null;
    if (worked && !folder) throw new NativeTaskServiceError("TOOLS_GONE", 409, "This chat used tools, and the page can use none of them in this folder now. Go on with it in the terminal.");
    const ai = { provider, model: provider === "stub" ? null : used!.model, tools: folder ? "workspace" as const : "none" as const };
    assertChosenAi(actor, { ...ai, model: ai.model ?? undefined }); assertPersonal(actor, ai); admit(ai);
    await hooks.assertOffered(actor, ai);
    if (folder) assertFolderCopy(workspace, { ...ai, agentId: actor.agentId, folderCopy });
    const d = descriptors.lock(() => {
      hooks.assertUniqueSubmission(actor, taskId, clientRequestId);
      hooks.capacity(1, true); assertNativeStorageAdmission(workspace);
      descriptors.assertRoom();
      const now = Date.now(), chosen = settingsForChat(actor.principalId, hooks.chatAi({ ...ai, agentId: actor.agentId }, { ...today }), undefined);
      const descriptor: NativeTaskDescriptor = { kind: "amc/studio-native-task/v1", taskId, principalId: actor.principalId, agentId: actor.agentId, demo: actor.demo,
        sessionId: null, ...ai, toolsDigest: null, ...(folder ? { ...today, ...(folderCopy === undefined ? {} : { folderCopy }), ...folderChatMode(workspace, { ...actor, pageChat: true }), ...(askedBeforeAll(rows) && waysHere(workspace, actor.agentId).includes("ask-all") ? { way: "ask-all" as const } : {}) } : {}),
        ...chosen, maxSteps: chosenSteps(chosen.settings) ?? hooks.maxSteps,
        maxTokens: chatMaxTokens(provider, ai.model, { effort: chosen.settings?.["chat.effort"], length: chosen.settings?.["chat.max-tokens"], workspace, agentId: actor.agentId }),
        createdAt: now, updatedAt: now, revision: 1, pendingTurn: false, closed: false, submissions: [{ clientRequestId, bodyHash, revision: 1 }] };
      descriptors.write(descriptor); return descriptor;
    });
    const entry = hooks.remember(d);
    await begin(actor, entry, { forkFrom: sessionId, ...copy });
    return hooks.view(entry);
  };
  return { fork, fromTerminal };
}
