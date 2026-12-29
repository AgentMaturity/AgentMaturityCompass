import { withUpdateNotice } from "../setup/updateNotice.js";
import { lstatSync, readFileSync, opendirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { recordedToolNamesSchema } from "../agent/nativeToolSelection.js";
import { chatMcpSchema } from "../mcp/chatMcpRecord.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { getSigningKey, getPublicKeyHistory, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { writeFileAtomic } from "../utils/fs.js";
import { acquireControlFileLock, ControlFileLockError, withControlFileLock } from "../lifecycle/controlFileLock.js";
import { CHAT_MAX_TOKENS } from "../llm/chatOutputLimit.js";
import { MOST_STEPS } from "../agent/answerSteps.js";
import { chosenForChat } from "../settings/settingTypes.js";
import { nativeTaskValidationSelectionSchema } from "./nativeTaskValidation.js";
import { chatWaySchema } from "./chatWay.js";
import { chatNotHere, isPersonOnlyProvider, NATIVE_TASK_MAX_CHATS, NATIVE_TASK_MAX_MESSAGES, STUDIO_TRIAL_PROVIDERS, NativeTaskServiceError, type NativeTaskActor } from "./nativeTaskTypes.js";
import { isCopyName } from "../toolhub/copyPlaces.js";
import { trialBinding } from "./nativeTrialBinding.js";
import { turnFailureSchema } from "./nativeResidency.js";

const id = z.string().uuid();
const runtimeLeaseId = z.string().regex(/^lease_[a-f0-9]{32}$/);
const revision = z.number().int().min(1).max(NATIVE_TASK_MAX_MESSAGES);
/** A whole set-up under one name (src/presets/agentPresets.ts), exactly as the person saw it. */
export const setupPin = z.strictObject({ name: z.string().min(1).max(200), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
/** A copy of the folder (src/toolhub/folderCopy.ts). */
export const folderCopyName = z.string().refine(isCopyName);
const MAX_RECORD_BYTES = 32 * 1024;
const submission = z.object({ clientRequestId: id, bodyHash: z.string().regex(/^[a-f0-9]{64}$/), revision }).strict();
type Submission = z.infer<typeof submission>;
/** Up to this number of messages the record names each one. A longer chat keeps the first, which is its identity, and the newest. */
const NAMED_MESSAGES = 100, NEWEST_MESSAGES = 49;
/** A message that was sent twice is found among the newest. An older one fails the check of its number. */
export function withSubmission(before: readonly Submission[], next: Submission): Submission[] {
  const all = [...before, next];
  return next.revision <= NAMED_MESSAGES ? all : [all[0]!, ...all.slice(-NEWEST_MESSAGES)];
}
const inOrder = (named: readonly Submission[], last: number): boolean => named.length === (last <= NAMED_MESSAGES ? last : NEWEST_MESSAGES + 1)
  && named[0]!.revision === 1 && named.slice(1).every((one, index) => one.revision === last - (named.length - 2 - index));
export const taskDescriptorSchema = z.object({
  kind: z.literal("amc/studio-native-task/v1"), taskId: z.string().regex(/^[a-f0-9]{64}$/),
  principalId: z.string().min(1).max(256), agentId: z.string().min(1).max(128), demo: z.boolean(),
  sessionId: z.string().min(1).max(200).nullable(), provider: z.enum(STUDIO_TRIAL_PROVIDERS),
  model: z.string().min(1).max(200).nullable(), tools: z.enum(["none", "workspace", "web"]),
  toolsDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  // Optional without a default: parsing old signed v1 descriptors must preserve their exact body.
  toolNames: recordedToolNamesSchema.optional(),
  // The tool programs that a person chose for this chat (src/mcp/chatServers.ts); omitted likewise.
  mcp: chatMcpSchema.optional(),
  // The settings the chat started with (src/settings/chatSettings.ts); omitted likewise.
  settings: chosenForChat.optional(),
  // The person chose the faster way, for more money, when this chat started. A copy of the chat does not have it.
  fast: z.literal(true).optional(),
  // What one "Go on for … more" adds to a limit of the chat (src/studio/nativeTaskStop.ts); omitted likewise.
  stopSteps: z.strictObject({ "chat.stop-usd": z.number().positive().optional(), "chat.stop-tokens": z.number().positive().optional() }).optional(),
  /** `refuse`: a plan by the clock that reads the folder. Nobody sits beside it, so nobody is asked, and only reading runs. */
  approvalMode: z.enum(["default", "untrusted", "plan", "refuse"]).optional(),
  // The set-up the chat started with (src/studio/chatSetup.ts): its name and its fingerprint, never its words.
  setup: setupPin.optional(),
  trial: trialBinding.optional(),
  dispatchSession: z.strictObject({ digest: z.string().regex(/^[a-f0-9]{64}$/), ownerGeneration: z.string().regex(/^[a-f0-9]{32}$/).optional(),
    signerIds: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).optional() }).optional(),
  detached: z.literal(true).optional(),
  // How the AI works for the last message (src/studio/chatWay.ts); omitted for the usual way.
  way: chatWaySchema.optional(),
  // Only beside the way "plan": the chat asked before every step until then. Omitted likewise.
  wayBefore: z.literal("ask-all").optional(),
  // The copy of the folder that the chat works in for good (src/studio/chatCopyFolder.ts); omitted likewise.
  folderCopy: folderCopyName.optional(),
  // What the last answer put in front of the person, for the list of chats; gone with the next message. Never its words.
  handed: z.enum(["plan", "question"]).optional(),
  validation: nativeTaskValidationSelectionSchema.optional(),
  maxSteps: z.number().int().min(1).max(MOST_STEPS), maxTokens: z.number().int().min(1).max(CHAT_MAX_TOKENS),
  createdAt: z.number().int().nonnegative(), updatedAt: z.number().int().nonnegative(),
  revision, pendingTurn: z.boolean(), closed: z.boolean(),
  // As with validation, omission must preserve the body of existing signed descriptors.
  archivedAt: z.number().int().nonnegative().optional(),
  // P1-67: the id (never the token) of the lease minted for the latest runtime under a compiled plan; omitted likewise.
  leaseId: runtimeLeaseId.optional(),
  // IDs to retire on recovery. Before handoff this records the proposed runtime. Once a new writer
  // owns the session this records its predecessors. The per-task claim protects both transitions.
  retiringLeaseIds: z.array(runtimeLeaseId).min(1).max(2).optional(),
  // P2-13: the parent task and session a forked task's lineage names; omitted likewise. `toolsDigest`: the parent's list
  // of tools, when the person let the copy begin with the list of today (this record's own `toolsDigest`). `stepsStay`: only
  // the words went along. `named`: both chats stay in the list, and the first message after this number names the copy.
  forkedFrom: z.object({ taskId: z.string().regex(/^[a-f0-9]{64}$/), sessionId: z.string().min(1).max(200), toolsDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(), stepsStay: z.literal(true).optional(), named: revision.optional() }).strict().optional(),
  // Another AI answered this message without a question, because the person allowed it in the settings; omitted likewise.
  tookOver: z.strictObject({ provider: z.enum(STUDIO_TRIAL_PROVIDERS), message: revision }).optional(),
  // The messages (their numbers in the chat) that went out by themselves, without a press; omitted likewise.
  wentByItself: z.array(revision).min(1).max(NATIVE_TASK_MAX_MESSAGES).optional(),
  // Its person paused the chat, so nothing goes into it by itself (src/studio/nativeTaskPause.ts); omitted likewise.
  pausedByPerson: z.literal(true).optional(),
  // The chat that goes on in place of this one (src/studio/nativeTaskFork.ts); omitted likewise.
  continuedBy: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  // Why the turn of a revision was refused (fixed codes, so its words survive a Studio restart); omitted likewise.
  lastFailure: turnFailureSchema.optional(),
  // The name that the person gave the chat, sealed (src/studio/nativeTaskNames.ts); omitted likewise.
  // A single visible character may contain several joined emoji. Keep the same sealed bytes and record cap.
  name: z.string().regex(/^[A-Za-z0-9+/]{100,8192}={0,2}$/).optional(),
  // When its person had the words deleted (src/studio/nativeTaskDelete.ts); omitted likewise. The record stays, in no list.
  wordsDeletedAt: z.number().int().nonnegative().optional(),
  submissions: z.array(submission).min(1).max(NAMED_MESSAGES)
}).strict().superRefine((value, ctx) => {
  if (value.retiringLeaseIds && (value.tools !== "workspace" || (value.leaseId && value.retiringLeaseIds.includes(value.leaseId))
    || new Set(value.retiringLeaseIds).size !== value.retiringLeaseIds.length))
    ctx.addIssue({ code: "custom", message: "Previous runtime leases must be distinct from the current lease" });
  if (!inOrder(value.submissions, value.revision)
    || new Set(value.submissions.map(s => s.clientRequestId)).size !== value.submissions.length
    || value.taskId !== nativeTaskId(value.principalId, value.submissions[0]!.clientRequestId)
    || (value.tools === "workspace") !== (value.toolsDigest !== null)
    // A background task cannot request individual tools. Studio itself pins its offered list at admission.
    || (value.tools === "web" && (value.detached || value.leaseId || !["anthropic", "openai-responses"].includes(value.provider)))
    || (value.approvalMode && (value.tools !== "workspace" || (value.approvalMode === "refuse") !== (value.detached === true) || value.trial || value.demo))
    || (value.toolNames && value.tools !== "workspace")
    || (value.wayBefore && value.way !== "plan")
    || (value.folderCopy !== undefined && (value.tools !== "workspace" || value.demo || value.trial || value.detached || value.validation || value.mcp))
    || (value.way && (value.tools !== "workspace" || value.detached || value.validation))
    || (value.mcp && (value.tools !== "workspace" || value.demo || value.trial || value.detached))
    || (value.dispatchSession && !value.trial?.approvedPlan)
    || (value.trial && (value.demo || value.tools !== "none" || value.revision !== 1 || value.maxSteps !== 1 || value.maxTokens !== 1024 || value.forkedFrom))
    || (value.detached && (value.demo || value.trial || value.forkedFrom || isPersonOnlyProvider(value.provider)))
    || (value.validation !== undefined && (value.demo || value.tools !== "workspace"))
    || (value.archivedAt !== undefined && (!value.closed || !value.sessionId || value.pendingTurn
      || value.archivedAt < value.createdAt || value.archivedAt > value.updatedAt))
    || (value.demo && (value.provider !== "stub" || value.tools !== "none"))) ctx.addIssue({ code: "custom", message: "Descriptor identity or revision is inconsistent" });
});
export type NativeTaskDescriptor = z.infer<typeof taskDescriptorSchema>;
function withoutExampleSession(task: NativeTaskDescriptor): boolean {
  return Boolean(task.trial?.approvedPlan && !task.closed && task.sessionId === null);
}
export function pendingExampleStart(task: NativeTaskDescriptor): boolean {
  return withoutExampleSession(task) && task.pendingTurn;
}
/** The same record with another sealed name, or with none. A name is no part of the work: no message number and no time changes with it. */
export function withName({ name: _before, ...rest }: NativeTaskDescriptor, name: string | undefined): NativeTaskDescriptor {
  return name === undefined ? rest : { ...rest, name };
}
/** The same record with or without the pause of its person. Like a name, it is no part of the work. */
export function withPause({ pausedByPerson: _before, ...rest }: NativeTaskDescriptor, paused: boolean | undefined): NativeTaskDescriptor {
  return paused ? { ...rest, pausedByPerson: true } : rest;
}
/** The chat with the numbers of the messages that went out by themselves. `message`: the number of the next one, null when AMC cannot tell it. */
export function withByItself({ wentByItself = [], ...rest }: NativeTaskDescriptor, message: number | null, byItself: boolean): NativeTaskDescriptor {
  const all = message === null ? wentByItself : [...wentByItself.filter(number => number < message), ...(byItself ? [message] : [])];
  return all.length === 0 ? rest : { ...rest, wentByItself: all };
}
/** The signed row beside the question in the record, which itself says only who asked and when. Without it the question does not go out. */
export function recordWentByItself(workspace: string, { taskId, sessionId, agentId }: NativeTaskDescriptor, message: number | null, clientRequestId: string): void {
  appendOpsAuditEvent({ workspace, auditType: "CHAT_MESSAGE_WENT_BY_ITSELF", agentId, ...(sessionId === null ? {} : { subjectId: sessionId }), payload: { chat: taskId, message, clientRequestId, byItself: true } });
}
/** A person sees only their own tasks. The session of this computer sees plain chats, and the demo its made-up ones. */
export function visible(actor: NativeTaskActor, d: NativeTaskDescriptor): boolean {
  return d.principalId === actor.principalId && (actor.everyAgent || d.agentId === actor.agentId) && d.wordsDeletedAt === undefined &&
    (!actor.thisComputer || (d.tools === "none" && !d.detached && !d.trial)) &&
    (!actor.demo || (d.demo && d.provider === "stub" && d.tools === "none"));
}

/** Why a chat stays shut. Only its own person hears what became of it, or with which of their agents it is. */
export function notSeen(actor: NativeTaskActor, d: NativeTaskDescriptor): NativeTaskServiceError {
  if (d.wordsDeletedAt === undefined || d.principalId !== actor.principalId) return chatNotHere(visible({ ...actor, agentId: d.agentId }, d) ? d.agentId : undefined);
  return new NativeTaskServiceError("TASK_NOT_FOUND", 404, d.settings?.["chat.private"]
    ? "This chat was private and has ended. Its words are gone. You can begin a new one here." : "You deleted the words of this chat. You can begin a new one here.");
}

export function nativeTaskId(principalId: string, requestId: string): string {
  return sha256Hex(canonicalize(["amc/studio-native-task-id/v1", principalId, requestId]));
}
export function taskBodyHash(value: unknown): string { return sha256Hex(canonicalize(value)); }

/** Records that were read and checked before. The same bytes under the same keys need no second check. */
const checked = new Map<string, { readonly bytes: string; readonly keys: string; readonly descriptor: NativeTaskDescriptor }>();

/** Signed control metadata only. The native ledger remains the sole transcript/ownership authority. */
export class NativeTaskDescriptors {
  readonly directory: string;
  constructor(private readonly workspace: string) { this.directory = join(workspace, ".amc", "studio-native-tasks"); }
  private assertDirectory(): boolean {
    try { const info = lstatSync(this.directory); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw new NativeTaskServiceError("TASK_STORE_UNTRUSTED", 409, "The native task descriptor directory is not usable."); }
  }
  private path(taskId: string): string {
    if (!/^[a-f0-9]{64}$/.test(taskId)) throw chatNotHere();
    return join(this.directory, `${taskId}.json`);
  }
  read(taskId: string, known?: string[]): NativeTaskDescriptor | null {
    const path = this.path(taskId);
    if (!this.assertDirectory()) return null;
    try {
      const info = lstatSync(path);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_RECORD_BYTES) throw new Error();
      const bytes = readFileSync(path, "utf8"), keys = known ?? getPublicKeyHistory(this.workspace, "auditor"), signers = keys.join("\n"), before = checked.get(path);
      if (before?.bytes === bytes && before.keys === signers) return before.descriptor;
      const envelope = z.object({ descriptor: taskDescriptorSchema, signature: z.string().max(1024) }).strict().parse(JSON.parse(bytes));
      if (envelope.descriptor.taskId !== taskId || !verifyHexDigestAny(taskBodyHash(envelope.descriptor), envelope.signature, keys)) throw new Error();
      if (checked.size >= 2 * NATIVE_TASK_MAX_CHATS) checked.clear();
      const descriptor = Object.freeze(envelope.descriptor);
      checked.set(path, { bytes, keys: signers, descriptor });
      return descriptor;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new NativeTaskServiceError("TASK_DESCRIPTOR_UNTRUSTED", 409, "The native task descriptor did not verify; it cannot authorize continuation.");
    }
  }
  /** All retained identities, including archives. Read and authenticate one bounded file at a time. */
  *scan(): Generator<NativeTaskDescriptor> {
    if (!this.assertDirectory()) return;
    const directory = opendirSync(this.directory), keys = getPublicKeyHistory(this.workspace, "auditor");
    try {
      for (let file = directory.readSync(); file; file = directory.readSync()) {
        if (!/^[a-f0-9]{64}\.json$/.test(file.name)) continue;
        const descriptor = this.read(file.name.slice(0, -5), keys);
        if (descriptor) yield descriptor;
      }
    } finally { directory.closeSync(); }
  }
  list(includeArchived = false): NativeTaskDescriptor[] {
    const selected: NativeTaskDescriptor[] = [];
    for (const descriptor of this.scan()) {
      // A stopped pre-session admission can never be sealed or archived. Retain it for
      // inspection and retry matching without charging an active slot for it forever.
      const stopped = withoutExampleSession(descriptor) && !descriptor.pendingTurn;
      if (includeArchived || (descriptor.archivedAt === undefined && descriptor.continuedBy === undefined && !stopped)) selected.push(descriptor);
    }
    return selected;
  }
  /** Refuses when no place is left for so many new chats. */
  assertRoom(places = 1, chats = this.list().length): void {
    if (chats + places > NATIVE_TASK_MAX_CHATS) throw new NativeTaskServiceError("TASK_HISTORY_LIMIT", 409,
      `This folder has ${chats.toLocaleString("en-US")} chats that are not closed, and AMC takes ${NATIVE_TASK_MAX_CHATS.toLocaleString("en-US")}. Close old chats for good, then start another.`);
  }
  /** This claim belongs to Studio, separate from the child process's session writer lock. */
  claimLeasedRuntime(descriptor: NativeTaskDescriptor): () => void {
    const { taskId } = descriptor;
    this.path(taskId);
    if (!this.assertDirectory()) throw new NativeTaskServiceError("TASK_CHANGED", 409, "The task disappeared. Refresh the task list.");
    let release: () => void;
    try {
      release = acquireControlFileLock({ root: this.directory, name: `runtime-${taskId}`, queueInRoot: true, timeoutMs: 0 });
    } catch (error) {
      if (error instanceof ControlFileLockError) throw new NativeTaskServiceError("ALREADY_ACTIVE", 409,
        "Another Studio session is already using this task. Release it there first, then refresh.");
      throw new NativeTaskServiceError("LEASE_UNAVAILABLE", 409, "Studio could not reserve the task. Check access to the workspace and retry.");
    }
    try {
      const current = this.read(taskId);
      if (!current || taskBodyHash(current) !== taskBodyHash(descriptor))
        throw new NativeTaskServiceError("TASK_CHANGED", 409, "The task changed before it could start. Refresh the task list.");
      return release;
    } catch (error) { release(); throw error; }
  }
  lock<T>(operation: () => T): T {
    this.assertDirectory();
    return withControlFileLock({ root: this.directory, name: "admission", timeoutMs: 1000, operation });
  }
  /** Call under lock. No text of the person and no credential value enters this file, except a sealed name. */
  write(descriptor: NativeTaskDescriptor): void {
    const body = taskDescriptorSchema.parse(descriptor);
    const signature = signHexDigest(taskBodyHash(body), getSigningKey(this.workspace, "artifact-seal"));
    const record = JSON.stringify({ descriptor: body, signature });
    // `read` refuses a longer file, which would lock the chat for good. The record before this one stays in place.
    if (Buffer.byteLength(record) > MAX_RECORD_BYTES) throw new NativeTaskServiceError("TASK_RECORD_FULL", 409, "This chat's record is full. Start a new chat to go on.");
    withUpdateNotice(this.workspace, true, () => writeFileAtomic(this.path(body.taskId), record, 0o600));
  }
}
