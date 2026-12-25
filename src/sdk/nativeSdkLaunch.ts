import type { ChildProcess, StdioOptions } from "node:child_process";
import { z } from "zod";
import { ACP_FORK_WORDS, ACP_RUNTIME_META_KEY, NATIVE_SDK_LAUNCH_ENV, NATIVE_TASK_LEASE_FD, NATIVE_TASK_LEASE_FD_ENV,
  NATIVE_TASK_STEERING_FD, NATIVE_TASK_STEERING_FD_ENV } from "../acp/acpRuntimeContracts.js";
import { parseRunLimits } from "../agent/runLimits.js";
import type { PersonWait } from "../acp/acpRuntimeContracts.js";
import { admitLiveText, LIVE_TEXT_FORMAT, LIVE_TEXT_METHOD, type LiveTextNotice } from "../acp/acpLiveText.js";
import type { ForkWords } from "../session/forkWords.js";
import { runtimeChildEnv } from "../utils/providerKeys.js";
import { agentMarker } from "../vault/operatorContext.js";
import type { AMCNativeClient, AMCNativeClientOptions } from "./nativeAgentClient.js";
import { AMCNativeInputError, AMCNativeProtocolError, AMCNativeRefusedError } from "./nativeAgentErrors.js";

const studioSteeringTasks = new WeakMap<AMCNativeClientOptions, string>();
type PersonWaitCheck = (sessionId: string, wait: PersonWait) => boolean;
const studioPersonWaitChecks = new WeakMap<AMCNativeClientOptions, PersonWaitCheck>();

/**
 * Internal Studio binding (review M1-1): Studio reads the signed approval store, so its client pauses the turn clock
 * only for a notice `check` confirms. Public SDK option properties cannot populate it.
 */
export function bindStudioPersonWaitCheck(options: AMCNativeClientOptions, check: PersonWaitCheck): AMCNativeClientOptions {
  studioPersonWaitChecks.set(options, check);
  return options;
}

type PersonWaitWatch = (sessionId: string, wait: PersonWait) => void;
const personWaitWatches = new WeakMap<AMCNativeClientOptions, PersonWaitWatch>();
/** Hears each sign that the runtime waits for a person (src/sdk/approvalWatch.ts). It decides nothing about the clock. */
export function bindPersonWaitWatch(options: AMCNativeClientOptions, watch: PersonWaitWatch): AMCNativeClientOptions {
  personWaitWatches.set(options, watch);
  return options;
}

/** The check Studio bound to these options, or undefined for every other SDK caller. A watch hears the sign beside it. */
export function studioPersonWaitCheck(options: AMCNativeClientOptions): PersonWaitCheck | undefined {
  const check = studioPersonWaitChecks.get(options), watch = personWaitWatches.get(options);
  return watch === undefined ? check : (sessionId, wait) => { watch(sessionId, wait); return check?.(sessionId, wait) ?? true; };
}

/** What only Studio sets for its chats. Public SDK option properties cannot populate it. */
export interface StudioTurn {
  /** One answer's own clock. Every other request (a start, a load, a release) keeps the client's `timeoutMs`. */
  readonly turnTimeoutMs?: number;
  readonly cancelOnWorkLimit?: () => void;
  /** Receives the words of an answer while it is written (src/acp/acpLiveText.ts). Without it the client does not ask for them. */
  readonly onLiveText?: (notice: LiveTextNotice) => void;
  /** A fork starts with the words of the old chat (src/session/forkWords.ts), not only with a reference to it. */
  readonly forkWords?: ForkWords;
}
const studioTurns = new WeakMap<AMCNativeClientOptions, StudioTurn>();
export function bindStudioTurn(options: AMCNativeClientOptions, turn: StudioTurn): AMCNativeClientOptions {
  studioTurns.set(options, turn);
  return options;
}
/** What Studio bound to these options; nothing for every other SDK caller. */
export const studioTurn = (options: AMCNativeClientOptions): StudioTurn => studioTurns.get(options) ?? {};
/** What the client asks the runtime for on Studio's behalf at initialize. */
export const studioCapabilities = (turn: StudioTurn): { readonly liveText?: string } => turn.onLiveText === undefined ? {} : { liveText: LIVE_TEXT_FORMAT };
/** What a fork request says about the words. A runtime that does not know them would start an empty chat, so it is not asked. */
export function studioForkWords(turn: StudioTurn, runtime: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  if (turn.forkWords === undefined) return {};
  if (runtime.forkWords !== ACP_FORK_WORDS) throw new AMCNativeRefusedError(-32601, "This installed runtime cannot copy the words of a chat.");
  return { _meta: { [ACP_RUNTIME_META_KEY]: { words: turn.forkWords } } };
}
/** Hands one frame's live words to Studio; false when the frame holds none or Studio did not ask for them. */
export function takeLiveText(turn: StudioTurn, frame: Readonly<Record<string, unknown>>): boolean {
  if (turn.onLiveText === undefined || frame.method !== LIVE_TEXT_METHOD || frame.id !== undefined) return false;
  const notice = admitLiveText(frame.params);
  try { if (notice !== null) turn.onLiveText(notice); } catch { /* what shows an answer cannot end it */ }
  return true;
}

type StudioRequest = (method: string, params: Readonly<Record<string, string>>) => Promise<Readonly<Record<string, unknown>>>;
const studioRequests = new WeakMap<AMCNativeClient, StudioRequest>();
/** What only Studio asks a running chat for. The public client has no method for it. */
export const letStudioAsk = (client: AMCNativeClient, request: StudioRequest): void => { studioRequests.set(client, request); };
/** Ends one helper of the answer that this chat writes now. The answer goes on. */
export async function stopChatHelper(client: AMCNativeClient, sessionId: string, helperId: string): Promise<"stopped" | "finished"> {
  const { status } = await studioRequests.get(client)!("_amc/session/stop-helper", { sessionId, helperId });
  if (status !== "stopped" && status !== "finished") throw new AMCNativeProtocolError("native agent gave no answer about a helper");
  return status;
}

const backgroundCommand = z.object({ id: z.string(), command: z.string(), state: z.enum(["asks", "runs", "ended"]), startedAt: z.number(), endedAt: z.number().nullable(),
  ended: z.enum(["done", "failed", "stopped"]).nullable(), output: z.string(), cut: z.boolean() });
const backgroundAnswer = z.object({ commands: z.array(backgroundCommand), stopped: z.boolean() });
/** The commands that run on in the background of this chat. `stop` ends one of them. */
export async function chatBackground(client: AMCNativeClient, sessionId: string, stop?: string): Promise<z.infer<typeof backgroundAnswer>> {
  const parsed = backgroundAnswer.safeParse(await studioRequests.get(client)!("_amc/session/background", { sessionId, ...(stop !== undefined && { stop }) }));
  if (!parsed.success) throw new AMCNativeProtocolError("native agent gave no answer about its background commands");
  return parsed.data;
}

/** Internal Studio launcher binding. Public SDK option properties cannot populate it. */
export function bindStudioSteeringLaunch(options: AMCNativeClientOptions, taskId: string): AMCNativeClientOptions {
  studioSteeringTasks.set(options, taskId);
  return options;
}

export function nativeSdkLaunch(options: AMCNativeClientOptions): {
  readonly env: NodeJS.ProcessEnv;
  readonly stdio: StdioOptions;
  readonly moreArgs: readonly string[];
  handoff(child: ChildProcess, fail: (error: Error) => void): void;
} {
  if (options.approvalMode !== undefined && (options.approveTools !== undefined || options.approveRisk !== undefined))
    throw new AMCNativeInputError("Choose approvalMode or approveTools with its risk tier.");
  const lease = options.leaseToken, taskId = studioSteeringTasks.get(options);
  if (lease !== undefined && (typeof lease !== "string" || !/^[A-Za-z0-9_.-]{1,8192}$/.test(lease))) throw new AMCNativeInputError("leaseToken must be a lease token");
  if (taskId !== undefined && (typeof taskId !== "string" || !/^[a-f0-9]{64}$/.test(taskId))) throw new AMCNativeInputError("Native task steering requires one exact task identity.");
  const env = { ...runtimeChildEnv(process.env, options.inheritEnv === true), ...options.env,
    [NATIVE_SDK_LAUNCH_ENV]: agentMarker() === null ? "sdk" : "denied",
    [NATIVE_TASK_LEASE_FD_ENV]: lease === undefined ? undefined : String(NATIVE_TASK_LEASE_FD),
    [NATIVE_TASK_STEERING_FD_ENV]: taskId === undefined ? undefined : String(NATIVE_TASK_STEERING_FD) };
  const stdio: StdioOptions = taskId !== undefined ? ["pipe", "pipe", "pipe", lease === undefined ? "ignore" : "pipe", "pipe"]
    : lease !== undefined ? ["pipe", "pipe", "pipe", "pipe"] : "pipe";
  const send = (child: ChildProcess, fd: number, value: string, label: string, fail: (error: Error) => void): void => {
    (child.stdio[fd] as NodeJS.WritableStream).once("error", () => fail(new AMCNativeProtocolError(label))).end(value);
  };
  return { env, stdio, moreArgs: [...mcpConfigArgv(options.mcpConfig, options.mcpConfigSha256), ...stopArgv(options.stop)], handoff: (child, fail) => {
    if (lease !== undefined) send(child, NATIVE_TASK_LEASE_FD, lease, "native agent lease pipe failed", fail);
    if (taskId !== undefined) send(child, NATIVE_TASK_STEERING_FD, taskId, "native task steering pipe failed", fail);
  } };
}

function stopArgv(stop: readonly string[] | undefined): string[] {
  if (stop === undefined) return [];
  const limits = parseRunLimits(stop);
  if (!limits.ok) throw new AMCNativeInputError(limits.reason);
  return limits.conditions.flatMap(condition => ["--stop", condition]);
}

/** Pair each config with its pin before spawn; the runtime still reviews and refuses every one. */
function mcpConfigArgv(configs: string | readonly string[] | undefined, pins: string | readonly string[] | undefined): string[] {
  const list = (value: string | readonly string[] | undefined) => value === undefined ? [] : typeof value === "string" ? [value] : value;
  const paths = list(configs), digests = list(pins);
  if (!Array.isArray(paths) || !Array.isArray(digests) || [...paths, ...digests].some(value => typeof value !== "string" || !value || value.includes("\0"))
    || (configs !== undefined && paths.length === 0) || (pins !== undefined && digests.length !== paths.length)) {
    throw new AMCNativeInputError("Give one non-empty mcpConfig path per server and, when pinning, one mcpConfigSha256 per config in the same order.");
  }
  return paths.flatMap((path, index) => ["--mcp-config", path, ...(digests[index] === undefined ? [] : ["--mcp-config-sha256", digests[index]])]);
}
