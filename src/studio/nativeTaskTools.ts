/** Which tools the owner's signed list offers a chat of the page, and whether a chat still has the ones it started with. */
import { selectSupportedNativeTools } from "../agent/nativeToolCapabilities.js";
import { eligibleStudioTools } from "../agent/nativeToolSelection.js";
import { assertChatServers } from "../mcp/chatServers.js";
import { nativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";
import { assertNativeTaskValidationPin } from "./nativeTaskValidation.js";

interface TaskTools {
  readonly workspace: string;
  readonly amcHome: string | undefined;
  readonly unconfinedShell: boolean;
  readonly validationConfig: Parameters<typeof assertNativeTaskValidationPin>[0];
}

export function nativeTaskTools({ workspace, amcHome, unconfinedShell, validationConfig }: TaskTools) {
  const shellOptIn = unconfinedShell ? "cli-flag" as const : undefined;
  function offeredTools(snapshot: ReturnType<typeof loadVerifiedToolsConfigSnapshot>, shell = nativeShellReadiness(workspace, shellOptIn)) {
    return eligibleStudioTools(selectSupportedNativeTools(snapshot), shell.decision);
  }
  function toolsNow(): Pick<NativeTaskDescriptor, "toolsDigest" | "toolNames"> {
    const snapshot = loadVerifiedToolsConfigSnapshot(workspace), names = snapshot.signatureValid ? offeredTools(snapshot).map(tool => tool.name).sort() : [];
    if (!names.length) throw new NativeTaskServiceError("TOOLS_NOT_READY", 409, "No tools are available. Start this chat without tools.");
    return { toolsDigest: snapshot.digestSha256, toolNames: names };
  }
  function assertToolPin(d: NativeTaskDescriptor): void {
    const needed = assertNativeTaskValidationPin(validationConfig, d.validation);
    if (d.mcp) assertChatServers(workspace, d.mcp, amcHome); // first, because a new yes signs the list of tools again too
    if (d.tools === "workspace") {
      const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
      const names = d.toolNames;
      const available = new Set(names || needed ? offeredTools(snapshot).map(tool => tool.name) : []);
      if (!snapshot.signatureValid || snapshot.digestSha256 !== d.toolsDigest || names?.some(name => !available.has(name)) ||
          needed?.some(name => !available.has(name) || (names && !names.includes(name)))) throw new NativeTaskServiceError("SCOPE_CHANGED", 409, "The tools have changed. Check them and start a new chat.");
    }
  }
  return { shellOptIn, offeredTools, toolsNow, assertToolPin };
}
