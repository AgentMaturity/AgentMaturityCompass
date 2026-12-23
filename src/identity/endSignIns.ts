import { endChatGPTConnections, type OwnerScope } from "./chatgpt/session.js";
import { endOpenRouterSignIns } from "./openRouterSignIn.js";

/** What signing in to an AI company left open: ended when this owner signs out, or for everybody when Studio stops. */
export function endSignIns(workspace: string, owner?: Pick<OwnerScope, "principalId" | "session">): ReturnType<typeof endChatGPTConnections> {
  endOpenRouterSignIns(workspace, owner);
  return endChatGPTConnections(workspace, owner);
}
