import type { AcpStdioInit } from "./acpStdioMain.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { agentMarker } from "../vault/operatorContext.js";

/** The task ID comes exclusively from takeNativeTaskSteeringId's Studio launch pipe.
 * A fork or resume can open while idle. Only a signed pending turn may send. */
export function personTask(init: AcpStdioInit, sessionId?: string): boolean {
  if (!init.steeringTaskId || !/^[a-f0-9]{64}$/.test(init.steeringTaskId) || init.sdkSteering === "denied" || agentMarker() !== null
      || !init.initiator?.startsWith("LOCAL_USER:") || !init.model || init.trialReview !== undefined || init.detachedTask
      || init.credentialsMode !== "operator-only" || init.maxRetries !== "0" || init.tools !== "none" || init.baseUrl !== undefined
      || init.cacheRetention !== undefined || init.mcp?.length || init.mcpConfig || init.webSearchSearxng || init.askUser
      || init.unconfinedShell || init.compaction || init.validationConfig || init.validate?.length) return false;
  try {
    const task = new NativeTaskDescriptors(init.workspace).read(init.steeringTaskId);
    return !!task && !task.trial && !task.demo && !task.detached && !task.closed && !task.archivedAt && !task.validation
      && task.agentId === init.agentId && task.tools === "none" && task.principalId === "session:" + init.initiator
      && task.provider === init.providerId && task.model === init.model
      && (sessionId === undefined || (task.sessionId === sessionId && task.pendingTurn));
  } catch { return false; }
}

export function personTransport(init: AcpStdioInit, sessionId: string, send: HttpTransport): HttpTransport {
  return async request => {
    if (!personTask(init, sessionId)) throw new Error("This chat is no longer waiting for an answer.");
    return send(request);
  };
}
