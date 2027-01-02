import type { z } from "zod";
import type { nativeTaskForkSchema } from "./nativeTaskInput.js";
import { STUDIO_TRIAL_PROVIDERS, type STUDIO_KEY_PROVIDERS } from "../llm/studioProviders.js";
export { isPersonOnlyProvider, isTrialOnlyProvider, STUDIO_TRIAL_PROVIDERS, STUDIO_KEY_PROVIDERS, STUDIO_LOCAL_PROVIDERS, STUDIO_NATIVE_PROVIDERS } from "../llm/studioProviders.js";
import type { DelegationChainView } from "../agent/delegationChain.js";
import type { ApprovalNotice } from "./nativeTaskGuidance.js";
import type { BackgroundCommand } from "../agent/nativeBackground.js";
import type { NativeValidationResult } from "../agent/nativeValidation.js";
import type { AcpSessionUpdatePage } from "../acp/acpSessionUpdatePage.js";
import type { NativeTaskWay } from "../acp/acpRuntimeContracts.js";
import type { ExecutionStatus } from "../execution/executionContract.js";
import type { SessionResumeNotice } from "../session/sessionOrphanDisposition.js";
import type { TrialLaunch } from "./nativeTrial.js";
import type { TrialBinding } from "./nativeTrialBinding.js";
import type { SteeringResult } from "../agent/steering.js";
import type { LiveReader, LiveStream } from "./nativeTaskLive.js";
import type { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import type { ChatAi } from "../settings/chatSettings.js";
import type { SettingValue } from "../settings/settingTypes.js";
import type { AllowedStep, RefusedStep } from "./refusedSteps.js";

/** `holds`: the chat takes no message before its person says that it goes on. `more`: what one press adds. `unmeasured`: the AI did not say what a request used, so AMC can no longer count. `about`: a stopped or failed request is in the sum by an estimate. `fixed`: the organisation set the limit, so a person cannot raise it. */
export interface NativeTaskStop { readonly condition: import("../session/sessionTypes.js").TurnLimitCondition | "month"; readonly at: number; readonly holds: boolean; readonly more?: number; readonly unmeasured?: true; readonly about?: true; readonly fixed?: true }

/** Browser-safe contract. Workspace, credentials, process and grant selection stay server-owned. */
/** Studio never takes an endpoint or a credential name from the browser. */
export const STUDIO_QUEUE_STATES = ["QUEUED", "CLAIMED", "RUNNING", "WAITING_APPROVAL", "INTERRUPTED", "NEEDS_RECONCILE",
  "CANCELLING", "CANCELLED", "FAILED", "DEAD_LETTER", "VERIFIED", "NOT_VERIFIED", "NOT_CHECKABLE"] as const;
/** The most messages one chat takes. Its signed record then stays well under the 32 KiB that AMC reads back. */
export const NATIVE_TASK_MAX_MESSAGES = 1_000;
/** Chats that are not closed for good. */
export const NATIVE_TASK_MAX_CHATS = 2_000;
export type NativeTaskProvider = typeof STUDIO_TRIAL_PROVIDERS[number];
export class NativeTaskServiceError extends Error {
  readonly code: string;
  /** Fixed codes a page may show beside the message (a residency refusal's reason and detail); never raw error text. */
  constructor(code: string, readonly statusCode: number, message: string, readonly detail?: Readonly<Record<string, string>>) {
    super(message); this.name = "NativeTaskServiceError"; this.code = code.startsWith("NATIVE_") ? code : `NATIVE_${code}`;
  }
}
/** One answer for a chat of another person, a deleted one and a number that no chat has. It never says which of them it is.
 *  `agentId`: the chat is the person's own, with another agent than the address names. The answer names that agent, so that the page can go there. */
export const chatNotHere = (agentId?: string): NativeTaskServiceError => agentId === undefined ? new NativeTaskServiceError("TASK_NOT_FOUND", 404,
  "Nothing here for your account. Chats belong to the person who began them, and deleted ones are gone.")
  : new NativeTaskServiceError("TASK_NOT_FOUND", 404, "This chat is yours, with another of your agents.", { agentId });
/** The runtime's steering answer, or "pending": sent, and not read by the agent within Studio's answer window. */
export type NativeTaskSteerResult = SteeringResult | { readonly status: "pending"; readonly turn: null; readonly reason: string };
export type NativeTaskState = "starting" | "idle" | "running" | "cancel-requested" | "releasing" | "released" | "failed" | "verifying" | "closed";
export interface NativeTaskActor { readonly thisComputer?: true; readonly plan?: import("./nativePlanChat.js").PersonalPlan; readonly principalId: string; readonly agentId: string;
  readonly pageChat?: true; readonly demo: boolean;
  /** Only for the list of a person's chats and the search in it: their chats with every agent. Each one opens under its own agent. */
  readonly everyAgent?: true }
export interface NativeTaskStart {
  readonly detached?: true;
  readonly clientRequestId: string;
  readonly agentId: string;
  readonly provider: NativeTaskProvider;
  readonly model?: string;
  readonly tools: "none" | "workspace" | "web";
  readonly toolsDigest?: string;
  readonly toolNames?: readonly string[];
  /** Tool programs by name, such as "user:notes" (src/mcp/chatServers.ts). Only the page may name them. */
  readonly mcp?: readonly string[];
  readonly validation?: NativeTaskValidationSelection;
  /** How the AI works for this one message (src/studio/chatWay.ts). */
  readonly way?: NativeTaskWay;
  /** Beside "plan": the person had chosen to be asked before every step, so the work after the plan asks again. */
  readonly wayBefore?: "ask-all";
  /** A person lets small changes run without a question from the first message on (src/studio/chatSmallChanges.ts). */
  readonly smallChanges?: true;
  /** The name of the copy of the folder that the chat works in (src/studio/chatCopyFolder.ts). */
  readonly folderCopy?: string;
  readonly prompt: string;
  readonly maxSteps?: number;
  readonly maxTokens?: number;
  /** The signed set-up this chat starts with (src/studio/chatSetup.ts). Its values come from the signed file. */
  readonly setup?: { readonly name: string; readonly fingerprint: string };
  /** Choices for this chat by the name of the setting (docs/SETTINGS.md). They win over the ones the person keeps. */
  readonly settings?: Readonly<Record<string, SettingValue>>;
  /** The faster way of this AI, for this one chat, at a higher price (src/llm/fastRules.ts). */
  readonly fast?: true;
}
/** Original bytes only. Filenames, URLs, paths and caller-supplied commitments are not authority. */
export type NativeTaskInputPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "application/pdf"; readonly data: string }
  | { readonly type: "audio"; readonly mimeType: "audio/wav"; readonly data: string };
export interface NativeTaskStructuredInput {
  readonly format: "amc-image-input@2" | "amc-audio-input@1";
  readonly parts: readonly NativeTaskInputPart[];
}
export type NativeTaskPrompt =
  | { readonly prompt: string; readonly input?: never }
  | { readonly prompt?: never; readonly input: NativeTaskStructuredInput };
/** Keep the historical text-only NativeTaskStart type available to existing callers. */
export type NativeTaskStartRequest = Omit<NativeTaskStart, "prompt"> & NativeTaskPrompt;
/** `byItself`: the open page sent the message without a press, such as one that waited until the AI was free or a question that comes again.
 * A chat that its person paused refuses it. */
export type NativeTaskTurn = NativeTaskPrompt & { readonly clientRequestId: string; readonly expectedRevision: number; readonly way?: NativeTaskWay; readonly wayBefore?: "ask-all"; readonly byItself?: true };
export interface NativeTaskInputCapabilities {
  readonly formats: readonly ("text" | NativeTaskStructuredInput["format"])[];
  readonly imageMimeTypes: readonly string[]; readonly audioMimeTypes: readonly string[];
  readonly maxParts: number; readonly maxImages: number; readonly maxAudios: number;
  /** As the files stand on the disk. `maxFileBytes`: one picture. `maxImagesBytes`: all pictures and PDFs of one message, and so the most for one PDF. */
  readonly maxAudioFileBytes: number; readonly maxImagesBytes: number;
  readonly maxTextBytes: number; readonly maxFileBytes: number; readonly maxSerializedPartsBytes: number; readonly maxPromptFrameBytes: number;
  readonly modelSupport: "not-probed";
}
export interface NativeTaskValidationSelection { readonly configSha256: string; readonly checkIds: readonly string[] }
export interface NativeTaskValidationConfiguration {
  readonly ready: boolean; readonly configSha256: string | null;
  readonly checks: readonly { readonly id: string; readonly title: string; readonly requiredTool: "fs.read" | "bash" }[]; readonly message: string;
}
export interface NativeTaskValidationOutput {
  readonly checkId: string; readonly outputEventId: string; readonly payloadSha256: string;
  readonly status: "available" | "unavailable" | "pruned"; readonly text: string | null;
  readonly truncated: boolean; readonly redacted: boolean; readonly bytes: number | null;
}
export interface NativeTaskLimits {
  readonly maxMessages: number; readonly maxActive: number; readonly maxTokens: number;
  /** `maxSteps` is the most that a request may name, `steps` what a chat of the page has when nobody chose. */
  readonly maxSteps: number; readonly steps: number;
  readonly turnTimeoutMs: number; readonly idleTimeoutMs: number; readonly lifetimeMs: number;
  readonly maxEvents: number; readonly maxEventBytes: number; readonly maxPromptBytes: number;
}
export interface NativeTaskToolScope {
  readonly ready: boolean; readonly digest: string | null; readonly approvalRequired: true;
  readonly tools: readonly { readonly name: string; readonly actionClass: string;
    readonly paths: readonly string[]; readonly deniedPaths: readonly string[]; readonly hosts: readonly string[]; readonly binaries: readonly string[];
    /** Only for `folder_read`: the folders outside this one that are open for this agent. */
    readonly folders?: readonly string[];
    readonly nativeSandbox: { readonly kind: "linux-bwrap" | "os-native"; readonly writableDirectories: readonly string[];
      readonly egress?: { readonly allowHosts: readonly string[] }; readonly readDeny?: readonly string[]; readonly hiddenNames?: readonly string[]; readonly maxProcesses?: number } | null }[];
  readonly message: string;
  /** The ways that a message here may have (src/studio/chatWay.ts), and whether the AI may ask the person questions in a new chat. */
  readonly ways?: readonly NativeTaskWay[]; readonly questions?: true;
  /** Whether this person can let small changes run without a question before the AI asks, or why not (src/studio/chatSmallChanges.ts). */
  readonly smallChanges?: true; readonly noSmallChanges?: string;
  /** Every tool that a new chat of the page has here. A chat with fewer tools names the ones that it keeps (`toolNames`). */
  readonly chatTools?: readonly string[];
  /** The finished Setup of this agent names the tools of its chats (src/a4/planTools.ts). `tools` above stays the list of the folder, for the next plan. */
  readonly planned?: { readonly tools: readonly string[]; readonly message: string };
}
export interface NativeTaskConfiguration {
  readonly detachedAvailable?: boolean;
  readonly start?: import("./chatStart.js").ChatStart;
  /** How questions leave this computer when it names a proxy or a certificate. Without a user name or a password. */
  readonly proxy?: { readonly through: string | null; readonly words: string };
  readonly schemaVersion: "2026-09-08"; readonly agentId: string; readonly demo: boolean;
  readonly providers: readonly { readonly id: NativeTaskProvider; readonly local: boolean;
    /** `fixed`: the provider pins its own model (stub). `required`: the operator names an accessible model, local servers included. */
    readonly model: "fixed" | "required";
    readonly web?: import("./nativeWeb.js").WebOption;
    readonly plan?: true; readonly tools?: false; readonly models?: readonly { id: string; name: string }[];
    readonly input?: NativeTaskInputCapabilities;
    readonly credential: { readonly ref: string; readonly configured: boolean; readonly source: "env" | "file" | null;
      /** Why this agent cannot use the key that an owner gave it alone. */
      readonly problem?: string } | null;
    /** The host that an owner of this workspace named for this AI. Absent: the usual one. */
    readonly address?: string }[];
  readonly scope: NativeTaskToolScope; readonly limits: NativeTaskLimits;
  readonly validation: NativeTaskValidationConfiguration;
  readonly boundary: string;
}
export interface NativeTaskApproval {
  readonly approvalRequestId: string; readonly requestDigestSha256: string; readonly toolName: string;
  readonly actionClass: string; readonly riskTier: string; readonly status: string;
  readonly required: number; readonly received: number; readonly expiresTs: number;
  /** Who may decide, from the signed request (policy roles such as APPROVER, OWNER). */
  readonly rolesAllowed: readonly string[];
  /** The name of the helper that asks, when it is not the AI of the chat itself. Words of an AI. */
  readonly helper?: string;
}
export interface NativeTaskEvent {
  readonly web?: import("../llm/web/webEvidence.js").WebRecord;
  /** Raw source sequence when NativeTaskPoll.page is present; legacy projected-update position otherwise. */
  readonly cursor: number; readonly kind: "user" | "assistant" | "tool" | "tool-update" | "plan";
  readonly recordId?: string;
  /** Who wrote this answer, and when. A copied answer keeps the AI that wrote it. Absent when the record does not say. */
  readonly provider?: string; readonly model?: string; readonly at?: number;
  /** The model that the provider says it answered with; null when it gave no name, absent when the record does not say. */
  readonly answered?: string | null;
  readonly text: string; readonly toolCallId?: string; readonly status?: string;
  /** The file that this step names, as a path from the workspace. */
  readonly file?: string;
  /** Name alone, for a successful read in a folder still open to this agent. */
  readonly readFolder?: string;
  /** On the result of a step that AMC did not let run: who stopped it, from the signed record. */
  readonly refused?: RefusedStep;
  /** On the result of a step that ran without a question, on a yes for the whole chat. */
  readonly allowed?: AllowedStep;
  /** On the result of a command that ended with another number than 0, when AMC knows what that means. The status stays "failed". */
  readonly ended?: import("../tools/commandEnd.js").CommandEnd;
  /** On the result of a failed command: names in it that have a value where AMC runs, while commands do not get it. Never the value. */
  readonly missed?: readonly string[];
  /** The message of the person that begins here, counted from 1. The fork route takes this number as `upTo`. */
  readonly message?: number;
  /** The skill that the person started with this message. `alone`: only its name was typed, and `text` is its description. */
  readonly skill?: import("../skills/skillEvidence.js").StartedSkill;
  /** Metadata derived from authenticated original payload bytes, not a draft or an upload receipt. */
  readonly attachment?: { readonly type: "image" | "audio"; readonly mimeType: string; readonly byteLength: number; readonly sha256: string };
  /** Output comes from the native authenticated committed-row projector; full verification is separate. */
  readonly evidence: "committed";
}
export type NativeTaskUsage = AcpSessionUpdatePage["state"]["usage"] & {
  readonly apiCost?: ReturnType<typeof import("../budgets/nativeCostProjection.js").singleRequestPrice>;
};
export interface NativeTaskPlan {
  readonly kind: "todo" | "plan"; readonly revision: number; readonly recordSha256: string; readonly text: string;
  readonly evidence: "committed"; readonly scope: "current-record";
}
export interface NativeTaskHistory {
  /** A writer moved the head during this read. Retry only the read, never the submission. */
  readonly retryable?: boolean;
  /** The record is whole, and it is longer than AMC can open. */
  readonly tooLong?: true;
  /** More than half of what AMC can open. It can still go on in a copy. */
  readonly long?: true;
  /** "not-read" only in a row of the list: open the chat to have its record checked. */
  readonly status: "not-started" | "authenticated" | "unavailable" | "not-read";
  readonly backend: "sqlite" | "jsonl" | "postgres" | null;
  readonly headEventHash: string | null;
  readonly eventCount: number;
  /** Metadata authentication is not a full run-verification or payload-access grant. */
  readonly message: string;
}
export interface NativeTaskView {
  readonly leftOut?: number;
  /** Signed instructions of the agent were there and AMC could not use them, so the program of this chat started without them. */
  readonly rulesOut?: true;
  /** While an answer is being written: since when AMC waits for the AI, or when it asks again. */
  readonly waiting?: import("./nativeTaskWaiting.js").NativeTaskWaiting;
  /** Every host that got a question of this chat, from its signed record. Absent before the first question and for made-up answers. */
  readonly hosts?: readonly string[];
  readonly failure?: import("../llm/aiFailures.js").AiFailure;
  readonly queue?: import("./taskQueueStore.js").QueueView;
  readonly trial?: TrialBinding;
  /** An approved local example whose reservation has no session. Cancellation prevents the later session handoff. */
  readonly pendingExampleStart?: true;
  /** Release can retire a provisional permission without starting a model session. */
  readonly pendingLeaseRetirement?: true;
  readonly taskId: string; readonly sessionId: string | null; readonly agentId: string;
  /** The name that its person gave, or the first words of the first message (src/studio/nativeTaskNames.ts). */
  readonly title: string;
  /** Only there when the person gave the name. */
  readonly named?: true;
  readonly revision: number; readonly clientRequestId: string; readonly lastClientRequestId: string;
  readonly provider: NativeTaskProvider; readonly model: string | null; readonly tools: "none" | "workspace" | "web";
  readonly toolsDigest: string | null;
  readonly toolNames?: readonly string[];
  /** The copy of the folder that the chat works in; absent, it works in the folder itself. */
  readonly folderCopy?: string;
  /** A person took that copy away, so the chat does not go on. */
  readonly copyGone?: true;
  /** The tool programs the chat began with. `out`: it did not start this time, and the chat goes on without it. */
  readonly mcp?: readonly (import("../mcp/chatMcpRecord.js").ChatMcp[number] & { readonly out?: true })[];
  readonly completion?: import("../agent/taskCompletion.js").TaskCompletion & { readonly check?: { readonly status: import("../agent/turnVerification.js").TurnCheckRow["status"];
    readonly reason: string | null; readonly testsChanged?: true } };
  readonly validationSelection: NativeTaskValidationSelection | null;
  readonly validation: NativeValidationResult;
  readonly validationOutputs: readonly NativeTaskValidationOutput[];
  /** Latest authenticated standing lists, separate from historical transcript and approvals. */
  readonly plans?: readonly NativeTaskPlan[];
  /** The way of the last message, and what its answer handed to the person (src/studio/handedOver.ts). A row of the list only has the kind. */
  readonly way?: NativeTaskWay; readonly wayBefore?: "ask-all"; readonly handed?: import("./handedOver.js").HandedOver | Pick<import("./handedOver.js").HandedOver, "kind">;
  /** Which changed files the plan of this chat had named (src/studio/keptToPlan.ts). */
  readonly kept?: import("./keptToPlan.js").KeptView;
  readonly usage?: NativeTaskUsage;
  /** How full the memory of the AI is, in tokens, and where a short form took the place of an older part. */
  readonly memory?: import("../session/memoryParts.js").ChatMemory;
  readonly maxSteps: number; readonly maxTokens: number;
  /** The name of the set-up the chat started with. */
  readonly setup?: string;
  /** The set-up asks before every step (untrusted), or only reads and plans. Left out: it asks as every chat does. */
  readonly asking?: "untrusted" | "plan";
  /** The settings the chat started with, except for plain defaults. */
  readonly settings?: Readonly<Record<string, SettingValue>>;
  readonly fast?: true;
  readonly state: NativeTaskState; readonly createdAt: number; readonly updatedAt: number;
  readonly archived: boolean;
  /** The chat that this one comes from, and the chat that goes on in place of this one. */
  readonly forkedFrom?: string; readonly continuedBy?: string;
  /** Only the words of the chat in `forkedFrom` went along. Its steps and pictures stayed there. */
  readonly stepsStayed?: true;
  /** Without a question another AI answered this message, because this one did not. The settings of the person allowed it. */
  readonly tookOver?: { readonly provider: NativeTaskProvider; readonly message: number };
  /** The numbers of the messages that went out without a press. */
  readonly wentByItself?: readonly number[];
  /** Its person paused this chat, and nothing goes into it by itself until they go on. A chat that AMC let rest does not have it (src/studio/nativeTaskPause.ts). */
  readonly pausedByPerson?: true;
  readonly turnEndReason: string | null; readonly error: string | null;
  /** The limit that the last answer reached. */
  readonly stop?: NativeTaskStop;
  /** A limit that is nearly used up, after an answer that ended while this AMC runs. */
  readonly near?: import("./nativeTaskNear.js").NativeTaskNear;
  /** What did not end cleanly when the program behind the chat was stopped, each in a sentence: the writer of its record, the program itself,
   *  or its temporary permission. `error` holds these words too, as long as nothing else is written there. */
  readonly cleanup?: readonly string[];
  /** "anchored-prefix" (P0-14): anchored, but over a verified prefix; never the same state as "externally-anchored". */
  /** Only present when every check except the recorder key admission succeeded at this exact head. */
  readonly verificationReason?: "MONITOR_PIN_REQUIRED";
  readonly verification: "not-verified" | "workspace-key-consistency" | "externally-anchored" | "anchored-prefix" | "failed";
  /** What an anchored verdict covers; null unless verification is "externally-anchored" or "anchored-prefix" (P0-14). */
  readonly verificationScope: { readonly scope: "complete-ledger" | "verified-prefix"; readonly unfinalizedSessions: readonly string[] } | null;
  readonly approvals: readonly NativeTaskApproval[]; readonly approvalError: string | null;
  readonly nextCursor: number; readonly firstCursor: number; readonly droppedEvents: number;
  readonly canResume: boolean;
  readonly resumeBlockedReason: string | null;
  /** When Studio stops this task's runtime at the end of its lifetime (withdrawing a pending approval), or null without one. */
  readonly runtimeStopsAt: number | null;
  /** This successful resume isolated unrelated lifecycle failures. */
  readonly orphanSessions?: SessionResumeNotice;
  readonly workspaceWarning?: string;
  /** Read-only eligibility, not an ownership grant or a completed recovery. */
  readonly recovery?: { readonly eligible: boolean; readonly state: "ready" | "interrupted" | "blocked"; readonly message: string } | null;
  readonly history: NativeTaskHistory;
  /** The four execution phases (P2-13); null before a session exists and while no start was refused. */
  readonly execution: ExecutionStatus | null;
  /** The signed delegation chain this process's runtime lease binds (P2-25); null when its lease is v1 or none was minted. */
  readonly delegation: DelegationChainView | null;
}
/** `before`: the newest parts that stand before this position of the usual reading, for a page that shows a long chat. */
interface NativeTaskPageOptions { readonly cursor?: string; readonly limit?: number; readonly before?: number }
type NativeTaskPage = Omit<AcpSessionUpdatePage, "updates">;
export interface NativeTaskPoll {
  readonly task: NativeTaskView; readonly events: readonly NativeTaskEvent[]; readonly truncated: boolean;
  readonly page?: NativeTaskPage;
}
/** Without `words` the new chat only names the old one, keeps its AI and takes no other field. */
type NativeTaskFork = z.infer<typeof nativeTaskForkSchema>;
/** Where each AI company's key is, never the key; for an agent, the key that counts for it. `closed` says why the store does not open; `configured` is null where that hides the answer.
 * `exposed` is there when other people can read the store. */
export interface NativeTaskKeys {
  readonly closed: { readonly words: string; readonly exposed?: Error } | null;
  readonly keys: readonly { readonly id: typeof STUDIO_KEY_PROVIDERS[number]; readonly ref: string; readonly configured: boolean | null; readonly source: "env" | "file" | null; readonly address?: string;
    /** The password program that AMC asks for this key. AMC keeps none then. */
    readonly asks?: string;
    /** Why the key that one agent has for itself is missing or does not count any more. */
    readonly problem?: string }[];
}

export interface NativeTaskService {
  endPlanChats?(principalId: string): Promise<void>;
  assertDraftCapacity?(): void;
  stopDraftPair?(parentId: string): Promise<void>;
  trialManifest?(actor: NativeTaskActor, taskId: string, sessionId: string, projectId: string):
    Promise<ReturnType<typeof import("./nativeTrialManifest.js").signedTrial>>;
  triggerWorkflow?(id: string, token: string): Promise<string>;
  /** The next question of a signed plan now instead of at its time (src/studio/scheduleDesk.ts). Answers with the chat. */
  startPlan?(id: string, configDigest: string): Promise<string>;
  /** Studio's opt-in from its operator environment at start, as the child records it (--unsafe-unconfined-shell); absent means none (P0-06). */
  readonly shellOptIn?: "cli-flag" | null;
  configuration(actor: NativeTaskActor): Promise<NativeTaskConfiguration>;
  /** The AI of a new chat in the browser, with what this workspace adds to its settings. */
  chatAi?(ai: ChatAi): ChatAi;
  /** The key store Studio's own chats read. Throws while it is locked; the caller closes it. */
  openKeyStore(): LocalCredentialsService;
  removeChatKey?(name: string, check: (current: string | null) => void): Promise<void>;
  describeKeys(agentId?: string): Promise<NativeTaskKeys>;
  list(actor: NativeTaskActor, includeArchived?: boolean): readonly NativeTaskView[];
  start(actor: NativeTaskActor, input: NativeTaskStartRequest, trial?: TrialLaunch): Promise<NativeTaskView>;
  poll(actor: NativeTaskActor, taskId: string, cursor?: number | NativeTaskPageOptions): NativeTaskPoll;
  /** The words of an answer while it is written, for one open page (src/studio/nativeTaskLive.ts). */
  live(actor: NativeTaskActor, taskId: string, reader: LiveReader): LiveStream;
  /** Names a chat, or with an empty name goes back to its first words. It is no message: `revision` stays. */
  title(actor: NativeTaskActor, taskId: string, input: unknown): NativeTaskView;
  turn(actor: NativeTaskActor, taskId: string, input: NativeTaskTurn): Promise<NativeTaskView>;
  steer(actor: NativeTaskActor, taskId: string, input: { readonly expectedRevision: number; readonly text: string }): Promise<NativeTaskSteerResult>;
  /** Ends one helper of the running answer. The router looks up first that this chat has it. */
  /** The commands that run on in the background of an open chat; `stop` ends one of them. Nothing of a chat that is
   *  not open runs. Then this is what became of them when it came to rest, or null. `gaveWay`: they ran until another chat needed the place. */
  background(actor: NativeTaskActor, taskId: string, stop?: string): Promise<{ readonly commands: readonly BackgroundCommand[]; readonly stopped: boolean; readonly gaveWay?: readonly string[] } | null>;
  stopHelper(actor: NativeTaskActor, taskId: string, expectedRevision: number, helperId: string): Promise<"stopped" | "finished">;
  cancel(actor: NativeTaskActor, taskId: string, expectedRevision: number): NativeTaskView;
  /** `pause`: its person lets the chat rest, and the record keeps that. `rest`, or no word: AMC does, and it leaves no mark. */
  release(actor: NativeTaskActor, taskId: string, expectedRevision: number, intent?: "pause" | "rest" | "end-permission"): Promise<NativeTaskView>;
  /** Puts the answer to `message`, a short form, in the place of the older part of the AI's memory. */
  goPast(actor: NativeTaskActor, taskId: string, input: { readonly expectedRevision: number; readonly how: "more" | "none" }): Promise<NativeTaskView>;
  shorten(actor: NativeTaskActor, taskId: string, input: { readonly expectedRevision: number; readonly message: number }): Promise<NativeTaskView>;
  /** `byItself`: nobody pressed for it, so a chat that its person paused stays paused. */
  resume(actor: NativeTaskActor, taskId: string, expectedRevision: number, byItself?: true): Promise<NativeTaskView>;
  verify(actor: NativeTaskActor, taskId: string, expectedRevision: number): Promise<NativeTaskView>;
  /** fork (P2-13): the child task's own request ID, and the parent's current revision. */
  fork(actor: NativeTaskActor, taskId: string, input: NativeTaskFork): Promise<NativeTaskView>;
  /** A chat of the terminal goes on in a new chat. `chat` finds it in the person's own list, `admit` checks who may use this AI. */
  fromTerminal(actor: NativeTaskActor, sessionId: string, clientRequestId: string, checks: { readonly chat: () => Pick<import("../session/chatRows.js").ChatRow, "ai" | "state">;
    readonly admit: (ai: Pick<NativeTaskView, "provider" | "tools">) => void }): Promise<NativeTaskView>;
  archive(actor: NativeTaskActor, taskId: string, expectedRevision: number): NativeTaskView;
  close(): Promise<void>;
}

export interface NativeTaskServiceOptions {
  readonly workspace: string; readonly onApproval?: ApprovalNotice;
  /** Operator configuration only. Never populated from HTTP input. */
  readonly validationConfig?: string; readonly credentialsHome?: string; readonly credentialsFile?: string;
  readonly environment?: NodeJS.ProcessEnv;
}
