/** How Studio starts the program of a chat: from the chat's signed record and the operator's setup, never from a request. */
import { NATIVE_DETACHED_TASK_ENV, NATIVE_PRIVATE_CHAT_ENV, NATIVE_TASK_INITIATOR_ENV, NATIVE_TASK_SYSTEM_PROMPT_ENV, NATIVE_TRIAL_REVIEW_ENV } from "../acp/acpRuntimeContracts.js";
import { chatServerOptions } from "../mcp/chatServers.js";
import { styleWords } from "../prompt/answerStyles.js";
import { keepsOwnInstruction } from "../prompt/ownInstruction.js";
import type { AMCNativeClientOptions } from "../sdk/nativeAgentClient.js";
import { limitInDollars } from "../budgets/answerRoom.js";
import { MAX_CHAT_LINE_BYTES } from "../wire/ndjsonFraming.js";
import { programOptions } from "../settings/chatSettings.js";
import { copyEnvironment } from "./chatCopyFolder.js";
import { wayEnvironment } from "./chatWay.js";
import { chatAboutYouEnv } from "../you/aboutYouChat.js";
import { OWN_WAY } from "../you/ownWay.js";
import { taskApprovalOptions } from "./folderChatApproval.js";
import { NATIVE_DEFAULT_SYSTEM_PROMPT } from "./nativeTaskContext.js";
import { operatorRef } from "./nativeTaskConnections.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { withMonth } from "./personMonth.js";
import { isPrivate } from "./nativeTaskPrivate.js";
import { isPersonOnlyProvider } from "./nativeTaskTypes.js";

export interface ChatProgram extends Pick<AMCNativeClientOptions, "command" | "leaseToken" | "validationConfig" | "credentialsHome" | "credentialsFile" | "timeoutMs" | "startupSignal"> {
  readonly workspace: string;
  readonly task: NativeTaskDescriptor;
  readonly environment: NodeJS.ProcessEnv;
  /** The agent's own signed instructions, or null for AMC's plain ones. */
  readonly systemPrompt: string | null;
  readonly unconfinedShell: boolean;
  /** What is left of the month of its person (src/studio/personMonth.ts). */
  readonly monthUsd: number | null;
  readonly way?: Parameters<typeof wayEnvironment>[0];
}

/** The instruction of a chat: the agent's own or AMC's general one, and behind the general one the way of answering that the person chose. */
function instructionOf(workspace: string, d: NativeTaskDescriptor, systemPrompt: string | null): string | null {
  const style = styleWords(d.settings?.["chat.style"]);
  return style === null || keepsOwnInstruction(workspace, d) ? systemPrompt : `${systemPrompt ?? NATIVE_DEFAULT_SYSTEM_PROMPT}\n\n${style}`;
}

export function chatProgram({ task: d, environment, systemPrompt, unconfinedShell, monthUsd, validationConfig, leaseToken, way, ...setup }: ChatProgram): AMCNativeClientOptions {
  const credential = operatorRef(setup.workspace, d.provider), servers = d.mcp && chatServerOptions(setup.workspace, d.mcp, setup.credentialsHome),
    { cacheRetention, stop: kept, ...chosen } = programOptions(d.provider, d.settings ?? {}), instruction = instructionOf(setup.workspace, d, systemPrompt), stop = withMonth(kept, monthUsd);
  const once = d.tools === "web" || d.trial !== undefined || d.detached !== undefined || isPersonOnlyProvider(d.provider);
  return {
    ...setup, ...(leaseToken === undefined ? {} : { leaseToken }), env: { ...environment,
      ...(instruction === null ? {} : { [NATIVE_TASK_SYSTEM_PROMPT_ENV]: instruction }),
      ...chatAboutYouEnv(d.settings?.["chat.about-me"] !== false, d.settings?.["chat.style"] === OWN_WAY && !keepsOwnInstruction(setup.workspace, d)),
      ...(d.trial ? { [NATIVE_TRIAL_REVIEW_ENV]: d.trial.reviewDigest } : {}),
      ...(isPrivate(d) ? { [NATIVE_PRIVATE_CHAT_ENV]: "1" } : {}),
      ...(d.detached ? { [NATIVE_DETACHED_TASK_ENV]: d.taskId } : {}), ...wayEnvironment(way), ...copyEnvironment(d.folderCopy),
      ...servers?.env,
      // P1-78: the task's Studio principal raises its runtime's approvals (`LOCAL_USER:<id>`, `WORKSPACE_ROUTER:<id>`, or the admin token).
      [NATIVE_TASK_INITIATOR_ENV]: d.principalId.startsWith("session:") ? d.principalId.slice("session:".length) : d.principalId },
    provider: d.provider, ...(d.model === null ? {} : { model: d.model }), agentId: d.agentId, tools: d.tools,
    ...(credential ? { credential } : {}),
    ...taskApprovalOptions(setup.workspace, d),
    // The usual five tries and the pause of a minute come from here too (src/settings/register/think.ts).
    ...chosen, ...(stop ? { stop } : {}),
    // A reviewed example and work without a person refuse these options.
    ...(d.trial || d.detached ? { contextWindow: undefined, compactThreshold: undefined, keepRecentSteps: undefined, autoCompact: undefined, stop: undefined } : {}),
    // The signed prices do not cover the longer time, and a limit in dollars can be newer than the chat.
    ...(cacheRetention === undefined || once || limitInDollars(setup.workspace, d.agentId) ? {} : { cacheRetention }),
    ...(once ? { maxRetries: 0 } : unconfinedShell ? { allowUnconfinedShell: true } : {}),
    ...(d.toolsDigest === null ? {} : { expectedToolsDigest: d.toolsDigest }),
    ...(d.toolNames ? { toolNames: d.toolNames } : {}), ...servers?.options,
    ...(d.validation ? { ...(validationConfig === undefined ? {} : { validationConfig }), validationConfigSha256: d.validation.configSha256, validate: d.validation.checkIds } : {}),
    credentialsMode: "operator-only", maxSteps: d.maxSteps, maxTokens: d.maxTokens, inputBytes: MAX_CHAT_LINE_BYTES
  };
}
