import type { ChildProcess, StdioOptions } from "node:child_process";
import { NATIVE_SDK_LAUNCH_ENV, NATIVE_TASK_LEASE_FD, NATIVE_TASK_LEASE_FD_ENV,
  NATIVE_TASK_STEERING_FD, NATIVE_TASK_STEERING_FD_ENV } from "../acp/acpRuntimeContracts.js";
import type { PersonWait } from "../acp/acpRuntimeContracts.js";
import { runtimeChildEnv } from "../utils/providerKeys.js";
import { agentMarker } from "../vault/operatorContext.js";
import type { AMCNativeClientOptions } from "./nativeAgentClient.js";
import { AMCNativeInputError, AMCNativeProtocolError } from "./nativeAgentErrors.js";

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

/** The check Studio bound to these options, or undefined for every other SDK caller. */
export const studioPersonWaitCheck = (options: AMCNativeClientOptions): PersonWaitCheck | undefined => studioPersonWaitChecks.get(options);

/** Internal Studio launcher binding. Public SDK option properties cannot populate it. */
export function bindStudioSteeringLaunch(options: AMCNativeClientOptions, taskId: string): AMCNativeClientOptions {
  studioSteeringTasks.set(options, taskId);
  return options;
}

export function nativeSdkLaunch(options: AMCNativeClientOptions): {
  readonly env: NodeJS.ProcessEnv;
  readonly stdio: StdioOptions;
  readonly mcpArgs: readonly string[];
  handoff(child: ChildProcess, fail: (error: Error) => void): void;
} {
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
  return { env, stdio, mcpArgs: mcpConfigArgv(options.mcpConfig, options.mcpConfigSha256), handoff: (child, fail) => {
    if (lease !== undefined) send(child, NATIVE_TASK_LEASE_FD, lease, "native agent lease pipe failed", fail);
    if (taskId !== undefined) send(child, NATIVE_TASK_STEERING_FD, taskId, "native task steering pipe failed", fail);
  } };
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
