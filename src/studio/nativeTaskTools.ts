/** The tools of the signed list that a chat in the browser can have now, and whether a chat still stands on that list. */
import { eligibleStudioTools } from "../agent/nativeToolSelection.js";
import { selectSupportedNativeTools } from "../agent/nativeToolCapabilities.js";
import { nativeShellReadiness } from "../sandbox/nativeShellGate.js";
import type { ChatAi } from "../settings/chatSettings.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { searchState } from "../tools/webSearchService.js";
import { withSetupWords } from "./chatSetup.js";
import { helpersRefusal } from "./helpersOfChat.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";
import { assertNativeTaskValidationPin } from "./nativeTaskValidation.js";

export function nativeTaskTools(workspace: string, { shellOptIn, validationConfig, turnTimeoutMs }:
  { readonly shellOptIn: "cli-flag" | undefined; readonly validationConfig: string | undefined; readonly turnTimeoutMs: number }) {
  function offeredTools(snapshot: ReturnType<typeof loadVerifiedToolsConfigSnapshot>, shell = nativeShellReadiness(workspace, shellOptIn)) {
    return eligibleStudioTools(selectSupportedNativeTools(snapshot), shell.decision, searchState(workspace).problem === "");
  }
  /** A search service that came later does not turn an older chat into one with a fixed list of tools. The AI, with what this workspace adds to the settings of such a chat. */
  const chatAi = (ai: ChatAi, chat: Parameters<typeof helpersRefusal>[1]): ChatAi => ai.tools !== "workspace" ? ai : { ...ai, answerMinutes: Math.floor(turnTimeoutMs / 60_000),
    noHelpers: helpersRefusal(workspace, chat, offeredTools(loadVerifiedToolsConfigSnapshot(workspace)).map(tool => tool.name)
    .filter(name => name !== "web_search" || !chat.toolNames || chat.toolNames.includes(name))) };
  function toolsNow(): Pick<NativeTaskDescriptor, "toolsDigest" | "toolNames"> {
    const snapshot = loadVerifiedToolsConfigSnapshot(workspace), names = snapshot.signatureValid ? offeredTools(snapshot).map(tool => tool.name).sort() : [];
    if (!names.length) throw new NativeTaskServiceError("TOOLS_NOT_READY", 409, "No tools are available. Start this chat without tools.");
    return { toolsDigest: snapshot.digestSha256, toolNames: names };
  }
  function assertToolPin(d: NativeTaskDescriptor): void {
    withSetupWords(workspace, d, null); // refuses when its set-up is not the signed one any more
    const needed = assertNativeTaskValidationPin(validationConfig, d.validation);
    if (d.tools === "workspace") {
      const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
      const names = d.toolNames;
      const available = new Set(names || needed ? offeredTools(snapshot).map(tool => tool.name) : []);
      if (!snapshot.signatureValid || snapshot.digestSha256 !== d.toolsDigest || names?.some(name => !available.has(name)) ||
          needed?.some(name => !available.has(name) || (names && !names.includes(name)))) throw new NativeTaskServiceError("SCOPE_CHANGED", 409, "The tools have changed. Check them and start a new chat.");
    }
  }
  return { offeredTools, chatAi, toolsNow, assertToolPin };
}
