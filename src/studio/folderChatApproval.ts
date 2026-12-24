import type { AMCNativeClientOptions } from "../sdk/nativeAgentClient.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import type { NativeTaskActor } from "./nativeTaskTypes.js";
import { loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { ordinaryWorkspace } from "./regulatedWorkspace.js";

const byActionAllowed = (workspace: string): boolean => loadVerifiedApprovalPolicy(workspace).policy !== null && ordinaryWorkspace(workspace);

/** Only the page route supplies this actor marker. A reviewed build also calls start, with no marker. */
export function folderChatMode(workspace: string, actor: Pick<NativeTaskActor, "pageChat" | "demo">): Pick<NativeTaskDescriptor, "approvalMode"> {
  return actor.pageChat && !actor.demo && byActionAllowed(workspace) ? { approvalMode: "default" } : {};
}

export function taskApprovalOptions(workspace: string, task: NativeTaskDescriptor):
  Pick<AMCNativeClientOptions, "approvalMode" | "approveTools" | "approveRisk"> {
  if (task.tools !== "workspace") return {};
  // "Only plan" is stricter than every rule of the workspace, so it counts everywhere.
  if (task.approvalMode === "plan" || task.approvalMode && byActionAllowed(workspace)) return { approvalMode: task.approvalMode };
  return { approveTools: "WRITE_HIGH", approveRisk: "high" };
}
