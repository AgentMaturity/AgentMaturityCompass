import { webRulesFor } from "../llm/web/webRequestRules.js";
import { WEB_ENCODER, type WebRules } from "../llm/web/webLimits.js";
import { webCompany, webRefusal } from "../studio/nativeWeb.js";
import type { AcpStdioInit } from "./acpStdioMain.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { answersOf, type Answers } from "../settings/chat/answers.js";
import { agentMarker } from "../vault/operatorContext.js";

/** The task ID comes exclusively from takeNativeTaskSteeringId's Studio launch pipe.
 * A fork or resume can open while idle. Only a signed pending turn may send. */
export function personTask(init: AcpStdioInit, sessionId?: string): boolean {
  const web = init.tools === "web" && webCompany(init.providerId) !== null;
  if (!init.steeringTaskId || !/^[a-f0-9]{64}$/.test(init.steeringTaskId) || init.sdkSteering === "denied" || agentMarker() !== null
      || !(init.initiator?.startsWith("LOCAL_USER:") || (web && init.initiator?.startsWith("WORKSPACE_ROUTER:"))) || !init.model || init.trialReview !== undefined || init.detachedTask
      || init.credentialsMode !== "operator-only" || init.maxRetries !== "0" || (!web && init.tools !== "none") || init.baseUrl !== undefined
      || init.cacheRetention !== undefined || init.mcp?.length || init.mcpConfig || init.webSearchSearxng || init.askUser
      || init.unconfinedShell || init.compaction || init.validationConfig || init.validate?.length) return false;
  try {
    const task = new NativeTaskDescriptors(init.workspace).read(init.steeringTaskId);
    return !!task && !task.trial && !task.demo && !task.detached && !task.closed && !task.archivedAt && !task.validation
      && task.agentId === init.agentId && task.tools === init.tools && task.principalId === "session:" + init.initiator
      && task.provider === init.providerId && task.model === init.model
      && (sessionId === undefined || (task.sessionId === sessionId && task.pendingTurn));
  } catch { return false; }
}

/** What the signed record of a chat says about its answers. Null outside a chat of AMC: there nobody chose anything. */
export function chatAnswers(init: Pick<AcpStdioInit, "workspace" | "steeringTaskId" | "trialReview">): (Answers & { readonly fast: boolean }) | null {
  if (!init.steeringTaskId || init.trialReview !== undefined) return null;
  try {
    const task = new NativeTaskDescriptors(init.workspace).read(init.steeringTaskId);
    return task && !task.trial ? { ...answersOf(task.settings ?? {}), fast: task.fast === true } : null;
  } catch { return null; } // Without a record that verifies the chat itself does not start.
}

/** How the program of a web chat asks: what the signed record of the chat says, and what an owner allows now. Throws in words. */
export function webAsking(init: AcpStdioInit): { readonly rules: WebRules | null; readonly encoderVersion: number; readonly version: number } {
  const task = new NativeTaskDescriptors(init.workspace).read(init.steeringTaskId!), rules = webRulesFor(init.workspace, task?.settings);
  const claude = init.providerId === "anthropic", encoder = WEB_ENCODER[claude ? "anthropic" : "openai"], usual = claude ? 7 : 6;
  return rules === null ? { rules, encoderVersion: encoder.usual, version: usual } : { rules, encoderVersion: encoder.withRules, version: usual + 1 };
}

export function personTransport(init: AcpStdioInit, sessionId: string, send: HttpTransport): HttpTransport {
  return async request => {
    const refused = init.tools === "web" ? webRefusal(init.workspace, init.agentId) : null;
    if (refused) throw new Error(refused);
    if (!personTask(init, sessionId)) throw new Error("This chat is no longer waiting for an answer.");
    return send(request);
  };
}
