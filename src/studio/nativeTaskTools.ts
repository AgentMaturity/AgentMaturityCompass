/** Which tools the owner's signed list offers a chat of the page, and whether a chat still has the ones it started with. */
import { selectSupportedNativeTools } from "../agent/nativeToolCapabilities.js";
import { eligibleStudioTools } from "../agent/nativeToolSelection.js";
import { assertChatServers } from "../mcp/chatServers.js";
import { nativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { keepsOwnInstruction } from "../prompt/ownInstruction.js";
import type { ChatAi } from "../settings/chatSettings.js";
import { listFits } from "../toolhub/listFits.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { searchState } from "../tools/webSearchService.js";
import { chatTimes } from "./chatTimes.js";
import { withSetupWords } from "./chatSetup.js";
import { namesForNewChat, namesInPlan, noTools, pinnable } from "./chatToolNames.js";
import { helpersRefusal } from "./helpersOfChat.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError, type NativeTaskActor } from "./nativeTaskTypes.js";
import { assertNativeTaskValidationPin } from "./nativeTaskValidation.js";

/** What is known of the chat when its settings are read. */
export type ChatOfAi = Parameters<typeof helpersRefusal>[1] & { readonly trial?: unknown };

interface TaskTools {
  readonly workspace: string;
  readonly amcHome: string | undefined;
  readonly unconfinedShell: boolean;
  readonly validationConfig: Parameters<typeof assertNativeTaskValidationPin>[0];
}

export function nativeTaskTools({ workspace, amcHome, unconfinedShell, validationConfig }: TaskTools) {
  const shellOptIn = unconfinedShell ? "cli-flag" as const : undefined;
  function offeredTools(snapshot: ReturnType<typeof loadVerifiedToolsConfigSnapshot>, shell = nativeShellReadiness(workspace, shellOptIn)) {
    return eligibleStudioTools(selectSupportedNativeTools(snapshot), shell.decision, searchState(workspace).problem === "");
  }
  /** The AI, with what this workspace adds to the settings of such a chat. Without an agent AMC cannot say whether it keeps an instruction of its own.
   *  A search service that came later does not turn an older chat into one with a fixed list of tools. */
  const chatAi = (ai: ChatAi, chat: ChatOfAi): ChatAi => ({ ...ai, workspace,
    ...(ai.agentId === undefined ? {} : { ownInstruction: keepsOwnInstruction(workspace, { ...chat, agentId: ai.agentId }) }),
    ...(ai.tools !== "workspace" ? {} : { answerMinutes: Math.floor(chatTimes(workspace).turnTimeoutMs / 60_000),
      noHelpers: helpersRefusal(workspace, chat, offeredTools(loadVerifiedToolsConfigSnapshot(workspace)).map(tool => tool.name)
        .filter(name => name !== "web_search" || !chat.toolNames || chat.toolNames.includes(name))) }) });
  function toolsNow(actor: NativeTaskActor): Pick<NativeTaskDescriptor, "toolsDigest" | "toolNames"> {
    const snapshot = loadVerifiedToolsConfigSnapshot(workspace), offered = snapshot.signatureValid ? offeredTools(snapshot).map(tool => tool.name) : [];
    const names = offered.length ? namesForNewChat(workspace, { ...actor, pageChat: true }, offered, selectSupportedNativeTools(snapshot), false) : [];
    if (!names.length) throw new NativeTaskServiceError("TOOLS_NOT_READY", 409, noTools(workspace, actor.agentId));
    return { toolsDigest: snapshot.digestSha256, toolNames: names };
  }
  function assertToolPin(d: NativeTaskDescriptor): void {
    withSetupWords(workspace, d, null); // refuses when its set-up is not the signed one any more
    const needed = assertNativeTaskValidationPin(validationConfig, d.validation);
    if (d.mcp) assertChatServers(workspace, d.mcp, amcHome); // first, because a new yes signs the list of tools again too
    if (d.tools === "workspace") {
      const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
      const names = d.toolNames;
      const available = names || needed ? new Set(namesInPlan(workspace, d.agentId, [...pinnable(offeredTools(snapshot), selectSupportedNativeTools(snapshot))])) : new Set<string>();
      if (d.toolsDigest === null || !listFits(workspace, d.toolsDigest, snapshot) || names?.some(name => !available.has(name)) ||
          needed?.some(name => !available.has(name) || (names && !names.includes(name)))) throw new NativeTaskServiceError("SCOPE_CHANGED", 409, "The tools have changed. Check them and start a new chat.");
    }
  }
  return { shellOptIn, offeredTools, chatAi, toolsNow, assertToolPin };
}
