/** The tools of the signed list that a chat in the browser can have now, and whether a chat still stands on that list. */
import { eligibleStudioTools } from "../agent/nativeToolSelection.js";
import { selectSupportedNativeTools } from "../agent/nativeToolCapabilities.js";
import { nativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { keepsOwnInstruction } from "../prompt/ownInstruction.js";
import type { ChatAi } from "../settings/chatSettings.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { searchState } from "../tools/webSearchService.js";
import { withSetupWords } from "./chatSetup.js";
import { namesForNewChat, pinnable } from "./chatToolNames.js";
import { helpersRefusal } from "./helpersOfChat.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError, type NativeTaskActor } from "./nativeTaskTypes.js";
import { assertNativeTaskValidationPin } from "./nativeTaskValidation.js";

/** What is known of the chat when its settings are read. Without an agent AMC cannot say whether it keeps an instruction of its own. */
export type ChatOfAi = Parameters<typeof helpersRefusal>[1] & { readonly agentId?: string; readonly trial?: unknown };

export function nativeTaskTools(workspace: string, { shellOptIn, validationConfig, turnTimeoutMs }:
  { readonly shellOptIn: "cli-flag" | undefined; readonly validationConfig: string | undefined; readonly turnTimeoutMs: number }) {
  function offeredTools(snapshot: ReturnType<typeof loadVerifiedToolsConfigSnapshot>, shell = nativeShellReadiness(workspace, shellOptIn)) {
    return eligibleStudioTools(selectSupportedNativeTools(snapshot), shell.decision, searchState(workspace).problem === "");
  }
  /** The AI, with what this workspace adds to the settings of such a chat. A search service that came later does not turn an older chat into one with a fixed list of tools. */
  const chatAi = (ai: ChatAi, chat: ChatOfAi): ChatAi => ({ ...ai,
    ...(chat.agentId === undefined ? {} : { ownInstruction: keepsOwnInstruction(workspace, { ...chat, agentId: chat.agentId }) }),
    ...(ai.tools !== "workspace" ? {} : { answerMinutes: Math.floor(turnTimeoutMs / 60_000),
      noHelpers: helpersRefusal(workspace, chat, offeredTools(loadVerifiedToolsConfigSnapshot(workspace)).map(tool => tool.name)
        .filter(name => name !== "web_search" || !chat.toolNames || chat.toolNames.includes(name))) }) });
  function toolsNow(actor: NativeTaskActor): Pick<NativeTaskDescriptor, "toolsDigest" | "toolNames"> {
    const snapshot = loadVerifiedToolsConfigSnapshot(workspace), offered = snapshot.signatureValid ? offeredTools(snapshot).map(tool => tool.name) : [];
    const names = offered.length ? namesForNewChat(workspace, { ...actor, pageChat: true }, offered, selectSupportedNativeTools(snapshot), false) : [];
    if (!names.length) throw new NativeTaskServiceError("TOOLS_NOT_READY", 409, "No tools are available. Start this chat without tools.");
    return { toolsDigest: snapshot.digestSha256, toolNames: names };
  }
  function assertToolPin(d: NativeTaskDescriptor): void {
    withSetupWords(workspace, d, null); // refuses when its set-up is not the signed one any more
    const needed = assertNativeTaskValidationPin(validationConfig, d.validation);
    if (d.tools === "workspace") {
      const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
      const names = d.toolNames;
      const available = names || needed ? pinnable(offeredTools(snapshot), selectSupportedNativeTools(snapshot)) : new Set<string>();
      if (!snapshot.signatureValid || snapshot.digestSha256 !== d.toolsDigest || names?.some(name => !available.has(name)) ||
          needed?.some(name => !available.has(name) || (names && !names.includes(name)))) throw new NativeTaskServiceError("SCOPE_CHANGED", 409, "The tools have changed. Check them and start a new chat.");
    }
  }
  return { offeredTools, chatAi, toolsNow, assertToolPin };
}
