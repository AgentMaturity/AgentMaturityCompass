/** How Studio starts the program of a chat: from the chat's signed record and the operator's setup, never from a request. */
import { NATIVE_DETACHED_TASK_ENV, NATIVE_TASK_INITIATOR_ENV, NATIVE_TASK_SYSTEM_PROMPT_ENV, NATIVE_TRIAL_REVIEW_ENV } from "../acp/acpRuntimeContracts.js";
import type { AMCNativeClientOptions } from "../sdk/nativeAgentClient.js";
import { programOptions } from "../settings/chatSettings.js";
import { taskApprovalOptions } from "./folderChatApproval.js";
import { operatorRef } from "./nativeTaskConnections.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { isPersonOnlyProvider } from "./nativeTaskTypes.js";

/** As in the terminal: when a company names a pause, a chat waits that long, up to a minute. An answer has the time for it. */
const LONGEST_PAUSE_MS = 60_000;

export interface ChatProgram extends Pick<AMCNativeClientOptions, "command" | "leaseToken" | "validationConfig" | "credentialsHome" | "credentialsFile" | "timeoutMs" | "startupSignal"> {
  readonly workspace: string;
  readonly task: NativeTaskDescriptor;
  readonly environment: NodeJS.ProcessEnv;
  /** The agent's own signed instructions, or null for AMC's plain ones. */
  readonly systemPrompt: string | null;
  readonly unconfinedShell: boolean;
}

export function chatProgram({ task: d, environment, systemPrompt, unconfinedShell, validationConfig, leaseToken, ...setup }: ChatProgram): AMCNativeClientOptions {
  const credential = operatorRef(d.provider);
  return {
    ...setup, ...(leaseToken === undefined ? {} : { leaseToken }), env: { ...environment,
      ...(systemPrompt === null ? {} : { [NATIVE_TASK_SYSTEM_PROMPT_ENV]: systemPrompt }),
      ...(d.trial ? { [NATIVE_TRIAL_REVIEW_ENV]: d.trial.reviewDigest } : {}),
      ...(d.detached ? { [NATIVE_DETACHED_TASK_ENV]: d.taskId } : {}),
      // P1-78: the task's Studio principal raises its runtime's approvals (`LOCAL_USER:<id>`, `WORKSPACE_ROUTER:<id>`, or the admin token).
      [NATIVE_TASK_INITIATOR_ENV]: d.principalId.startsWith("session:") ? d.principalId.slice("session:".length) : d.principalId },
    provider: d.provider, ...(d.model === null ? {} : { model: d.model }), agentId: d.agentId, tools: d.tools,
    ...(credential ? { credential } : {}),
    ...taskApprovalOptions(setup.workspace, d),
    retryMaxProviderDelayMs: LONGEST_PAUSE_MS,
    ...programOptions(d.provider, d.settings ?? {}),
    ...(d.tools === "web" || d.trial || d.detached || isPersonOnlyProvider(d.provider) ? { maxRetries: 0 } : unconfinedShell ? { allowUnconfinedShell: true } : {}),
    ...(d.toolsDigest === null ? {} : { expectedToolsDigest: d.toolsDigest }),
    ...(d.toolNames ? { toolNames: d.toolNames } : {}),
    ...(d.validation ? { ...(validationConfig === undefined ? {} : { validationConfig }), validationConfigSha256: d.validation.configSha256, validate: d.validation.checkIds } : {}),
    credentialsMode: "operator-only", maxSteps: d.maxSteps, maxTokens: d.maxTokens
  };
}
