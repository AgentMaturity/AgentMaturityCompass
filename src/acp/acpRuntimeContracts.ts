import type { AgentSession } from "../agent/agentSession.js";
import type { BackgroundCommand } from "../agent/nativeBackground.js";
import { MAX_WIRE_LINE_BYTES } from "../wire/ndjsonFraming.js";
import { NATIVE_ORDERED_INPUT_FORMAT } from "../attachments/nativeOrderedInput.js";
import { NATIVE_AUDIO_INPUT_FORMAT } from "../attachments/nativeAudioInput.js";
import { ACP_MAX_SESSION_ROWS, ACP_MAX_TURN_UPDATE_BYTES } from "./acpCommittedUpdates.js";
import { ACP_ERROR, AcpFailure } from "./acpErrors.js";
import { acpSupportsImageInput, type AcpPromptBlock, type AcpPromptRoute } from "./acpPromptInput.js";
import { ACP_NATIVE_AUDIO_CONTRACT, acpSupportsAudioInput } from "./acpAudioInput.js";
import { validClientRequestId } from "../session/loopEventMeta.js";
import { EXECUTION_API_VERSION } from "../execution/executionContract.js";
import { NATIVE_MCP_STATUS_FORMAT } from "../mcp/nativeMcpStatus.js";
import type { SteeringOwner } from "../agent/steering.js";
import type { ForkWords } from "../session/forkWords.js";

/** Shared wire contract for SDKs. None of these declarations is a cold-verifier verdict. */
export const ACP_RUNTIME_META_KEY = "dev.agentmaturity.amc";
export const ACP_RUNTIME_FORMAT = "amc-acp-runtime@1";
export const ACP_MAX_UPDATE_PARAMS_BYTES = 900_000;
/** SH-UI-04 opt-ins for clients that identify themselves as AMC SDKs; generic ACP clients get these without negotiation. */
export const ACP_THOUGHT_UPDATES_CONTRACT = "amc-thought-updates-v1";
export const ACP_AVAILABLE_COMMANDS_CONTRACT = "amc-available-commands-v1";
/** One `AvailableCommand` as the vendored schema shapes it: a workspace skill, offered as `/name`. */
export interface AcpAvailableCommand { readonly name: string; readonly description: string; readonly input: { readonly hint: string } | null }
/**
 * A spawning composer (Studio native tasks, P1-67) hands `amc acp` the lease it minted for that process over an inherited
 * pipe on fd NATIVE_TASK_LEASE_FD, and names that fd in this variable; the token itself never enters the environment.
 */
export const NATIVE_TASK_LEASE_FD_ENV = "AMC_NATIVE_TASK_LEASE_FD";
export const NATIVE_TASK_LEASE_FD = 3;
export const NATIVE_TASK_STEERING_FD_ENV = "AMC_NATIVE_TASK_STEERING_FD";
export const NATIVE_TASK_STEERING_FD = 4;
/** SDK launch annotation only. The private ACP connection is the credential. */
export const NATIVE_SDK_LAUNCH_ENV = "AMC_NATIVE_SDK_LAUNCH";
/** The Studio principal a native task belongs to (P1-78), recorded as the initiator of the approvals its runtime raises. */
export const NATIVE_TASK_INITIATOR_ENV = "AMC_NATIVE_TASK_INITIATOR";
/** The system prompt Studio composed for a native task's agent (P2-37, src/studio/nativeTaskContext.ts); read and unset at startup. */
export const NATIVE_TASK_SYSTEM_PROMPT_ENV = "AMC_NATIVE_TASK_SYSTEM_PROMPT";
/** Only a Studio-spawned, tool-free trial may request the literal reviewed context. */
export const NATIVE_TRIAL_REVIEW_ENV = "AMC_NATIVE_TRIAL_REVIEW_SHA256";
/** A private chat (src/studio/nativeTaskPrivate.ts) gives its AI no lines about the person. */
export const NATIVE_PRIVATE_CHAT_ENV = "AMC_NATIVE_PRIVATE_CHAT";
export const NATIVE_DETACHED_TASK_ENV = "AMC_NATIVE_DETACHED_TASK_ID";
/** How this program of a Studio chat works (src/studio/chatWay.ts). Read and unset at startup. */
export const NATIVE_TASK_WAY_ENV = "AMC_NATIVE_TASK_WAY";
/** The copy of the folder that this program of a Studio chat works in (src/studio/chatCopyFolder.ts). Read and unset at startup. */
export const NATIVE_TASK_COPY_ENV = "AMC_NATIVE_TASK_COPY";
/** plan: its answers only read and may end with a plan. read: they only read. ask-all: every step waits for a yes, reading too. */
export const NATIVE_TASK_WAYS = ["plan", "read", "ask-all"] as const;
export type NativeTaskWay = (typeof NATIVE_TASK_WAYS)[number];
export const ACP_RUNTIME_LIMITS = Object.freeze({
  inputFrameBytes: MAX_WIRE_LINE_BYTES,
  updateParamsBytes: ACP_MAX_UPDATE_PARAMS_BYTES,
  turnUpdateBytes: ACP_MAX_TURN_UPDATE_BYTES,
  historyRows: ACP_MAX_SESSION_ROWS
});

/** A fork factory must inherit authenticated model context, not just mint a lineage pointer.
 * The server authenticates the returned child's signed parent head before exposing its ID.
 * Factories must clean up partial construction on rejection, just like the native new/load seams.
 */
/** The gate's `onRaised` event, bound by the launcher to the session that raised it (SH-UI-04). */
export type AcpApprovalRaisedHook = (sessionId: string, event: { readonly approvalId: string; readonly approvalRequestId: string; readonly toolCallId: string }) => void;

export interface AcpForkSessionParams {
  readonly parentSessionId: string;
  readonly workspace: string;
  readonly agentId: string;
  readonly signal: AbortSignal;
  /** Wire as the child's approval gate `onRaised`; the server turns it into `session/request_permission` when negotiated. */
  readonly approvalRaised?: AcpApprovalRaisedHook;
  /** The child's own lease (P1-79), minted before the factory runs; compose the child with it (`AgentSessionInit.leaseToken`). */
  readonly leaseToken?: string;
  /** The child starts with the words of the parent, as text that every AI can read (src/session/forkWords.ts). */
  readonly words?: ForkWords;
}
export type AcpForkSessionFactory = (params: AcpForkSessionParams) => AgentSession | Promise<AgentSession>;
/** `_amc/session/fork` (P2-13): the CLI's --fork-from. The child's signed open row names the verified parent's final row;
 * it starts with no inherited model context, so it is never advertised as the standard context-inheriting `session/fork`.
 * With `words: {upTo?}` in the AMC `_meta`, advertised as `forkWords`, it starts with the parent's words as plain text. */
const ACP_LINEAGE_FORK = "verified-parent-reference";
export const ACP_FORK_WORDS = "amc-fork-words-v1";

/**
 * `_amc/session/person_wait` (amc-person-wait-v1), runtime to client, sent only to a client that opted in with
 * `personWaits: { format, heartbeatMs }`: the turn waits on a person (a signed approval request), repeated every
 * `heartbeatMs` while it does, then `wait: null`. A client stops its turn clock for the wait and treats missed notices as
 * a runtime that stopped answering.
 */
export const PERSON_WAIT_METHOD = "_amc/session/person_wait";
export const PERSON_WAIT_FORMAT = "amc-person-wait-v1";
export interface PersonWait { readonly kind: "approval"; readonly approvalRequestId: string; readonly expiresTs: number }

/**
 * A session as the ACP runtime holds it: an {@link AgentSession} that may also say which signed approval request its
 * running turn waits on now (src/acp/acpPersonWait.ts). Internal to the ACP host, so it is not part of the SDK surface.
 */
export type AcpAgentSession = AgentSession & { personWait?(): PersonWait | null;
  /** Ends one helper of a running answer (src/agent/readingHelpers.ts). */
  stopHelper?(helperId: string, by: SteeringOwner): "stopped" | "finished";
  /** The commands that run on in the background, and the end of one for the person (src/agent/nativeBackground.ts). */
  backgroundCommands?(): readonly BackgroundCommand[];
  stopBackgroundCommand?(id: string, by: SteeringOwner): boolean;
  /** Signs the names of the servers that the editor sent and AMC did not start (src/acp/acpClientServers.ts). */
  noteServersLeftOut?(names: readonly string[]): void };

export function nativeAcpCapabilities(options: {
  readonly route?: AcpPromptRoute;
  readonly orderedImageInput?: boolean;
  readonly audioInput?: boolean;
  /** The longest frame this runtime was started to read. */
  readonly inputBytes?: number;
  readonly loadSession: boolean;
  readonly forkSession: boolean;
  /** `--keep-chats`: `session/list` and `session/close` (./acpSessionList.ts). */
  readonly keptChats?: boolean;
  readonly lineageFork?: boolean;
  readonly nativeExecution?: { readonly tools: "none" | "workspace"; readonly signedApprovalGate: boolean;
    readonly reviewedMcpConfigured: boolean; readonly taskValidation?: boolean };
  readonly availableCommands?: boolean;
  readonly permissionRequests?: boolean;
  readonly steerTurn?: boolean;
  readonly personWaits?: boolean;
}) {
  const image = acpSupportsImageInput(options.route);
  const audio = acpSupportsAudioInput(options.route) && options.audioInput === true;
  return Object.freeze({
    loadSession: options.loadSession,
    ...(options.forkSession || options.keptChats ? { sessionCapabilities: Object.freeze({ ...(options.forkSession ? { fork: Object.freeze({}) } : {}),
      ...(options.keptChats ? { list: Object.freeze({}), close: Object.freeze({}) } : {}) }) } : {}),
    promptCapabilities: Object.freeze({ image, audio, embeddedContext: false }),
    _meta: Object.freeze({ [ACP_RUNTIME_META_KEY]: Object.freeze({
      ...(options.nativeExecution ?? {}),
      // The execution contract version each SDK pins (P2-13). Phases ride on prompt results of native compositions only.
      executionApi: EXECUTION_API_VERSION,
      runtimeFormat: ACP_RUNTIME_FORMAT,
      committedUpdates: "live-completed-blocks" as const,
      committedTurn: "amc-committed-turn-v1" as const,
      currentPlanUpdates: "amc-current-plan-v1" as const,
      thoughtUpdates: ACP_THOUGHT_UPDATES_CONTRACT,
      ...(options.availableCommands ? { availableCommands: ACP_AVAILABLE_COMMANDS_CONTRACT } : {}),
      ...(options.permissionRequests ? { permissionRequests: "amc-permission-v1" as const } : {}),
      sessionEventPage: "amc-session-event-page-v1" as const,
      ...(options.nativeExecution ? { clientRequestIds: true, withdrawSubmission: true, mcpStatus: NATIVE_MCP_STATUS_FORMAT } : {}),
      ...(options.steerTurn ? { steerTurn: true, steerPromptId: true } : {}),
      ...(options.personWaits ? { personWaits: PERSON_WAIT_FORMAT } : {}),
      verification: "not-verified" as const,
      cancellation: "prompt-scoped" as const,
      limits: options.inputBytes === undefined ? ACP_RUNTIME_LIMITS : Object.freeze({ ...ACP_RUNTIME_LIMITS, inputFrameBytes: options.inputBytes }),
      ...(options.loadSession ? { releaseSession: true } : {}),
      ...(options.forkSession ? { forkContext: "authenticated-parent-history" as const } : {}),
      ...(options.lineageFork ? { lineageFork: ACP_LINEAGE_FORK, forkWords: ACP_FORK_WORDS } : {}),
      ...(image && options.orderedImageInput === true ? { orderedImageInput: NATIVE_ORDERED_INPUT_FORMAT } : {}),
      ...(audio ? { audioInput: ACP_NATIVE_AUDIO_CONTRACT } : {})
    }) })
  });
}

/** Unknown third-party metadata stays opaque. Our own namespace must never silently
 * downgrade a misspelled or malformed input contract into a flattened legacy prompt.
 */
export function acpPromptInputFormat(meta: unknown): typeof NATIVE_ORDERED_INPUT_FORMAT | typeof NATIVE_AUDIO_INPUT_FORMAT | undefined {
  if (meta === undefined || meta === null) return undefined;
  if (!isRecord(meta)) throw new AcpFailure(ACP_ERROR.invalidParams, "ACP prompt metadata must be an object or null.");
  if (!Object.hasOwn(meta, ACP_RUNTIME_META_KEY)) return undefined;
  const extension = meta[ACP_RUNTIME_META_KEY];
  if (!isRecord(extension) || Object.keys(extension).some(key => key !== "inputFormat" && key !== "clientRequestId")) {
    throw new AcpFailure(ACP_ERROR.invalidParams, "Malformed or unsupported native prompt extension; no downgrade was used.");
  }
  if (Object.hasOwn(extension, "clientRequestId") && !validClientRequestId(extension.clientRequestId)) {
    throw new AcpFailure(ACP_ERROR.invalidParams, "clientRequestId must be 1 through 128 visible ASCII characters.");
  }
  if (!Object.hasOwn(extension, "inputFormat")) return undefined;
  if (extension.inputFormat !== NATIVE_ORDERED_INPUT_FORMAT && extension.inputFormat !== NATIVE_AUDIO_INPUT_FORMAT) {
    throw new AcpFailure(ACP_ERROR.invalidParams, "Unsupported native ordered input format; no downgrade was used.");
  }
  return extension.inputFormat;
}

/** Uses the same strict extension admission as ordered input; unknown metadata stays opaque. */
export function acpPromptClientRequestId(meta: unknown): string | undefined {
  acpPromptInputFormat(meta);
  if (!isRecord(meta) || !isRecord(meta[ACP_RUNTIME_META_KEY])) return undefined;
  return (meta[ACP_RUNTIME_META_KEY] as { clientRequestId?: string }).clientRequestId;
}

/** The vendored schema permits extra properties. Native codecs cannot silently lose
 * substantive content hidden in those properties. Standard metadata remains annotation
 * only here; the stricter audio codec separately refuses unsupported provenance fields.
 */
export function assertAcpPromptFields(blocks: readonly AcpPromptBlock[]): void {
  for (const block of blocks) {
    const allowed = block.type === "text" ? ["type", "text", "annotations", "_meta"]
      : block.type === "image" || block.type === "audio" ? ["type", "data", "mimeType", "uri", "annotations", "_meta"]
        : block.type === "resource_link" ? ["type", "uri", "name", "title", "description", "mimeType", "size", "annotations", "_meta"] : [];
    if (!allowed.length || Object.keys(block).some(key => !allowed.includes(key))) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "Unsupported prompt content or fields cannot be silently discarded.");
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
