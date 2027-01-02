import type { AMCNativeClientOptions } from "../sdk/nativeAgentClient.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import type { NativeTaskActor } from "./nativeTaskTypes.js";
import { loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { ordinaryWorkspace } from "./regulatedWorkspace.js";

/** Whether the signed rules of this workspace let an AI read files without a yes for each step. */
export const byActionAllowed = (workspace: string): boolean => loadVerifiedApprovalPolicy(workspace).policy !== null && ordinaryWorkspace(workspace);

/** Only the page route supplies this actor marker. A reviewed build also calls start, with no marker. */
export function folderChatMode(workspace: string, actor: Pick<NativeTaskActor, "pageChat" | "demo">): Pick<NativeTaskDescriptor, "approvalMode"> {
  return actor.pageChat && !actor.demo && byActionAllowed(workspace) ? { approvalMode: "default" } : {};
}

/** A plan by the clock that reads the folder: nobody is asked, and whatever is more than reading is refused at once. */
export const planMode = { approvalMode: "refuse" } as const satisfies Pick<NativeTaskDescriptor, "approvalMode">;

export function taskApprovalOptions(workspace: string, task: NativeTaskDescriptor):
  Pick<AMCNativeClientOptions, "approvalMode" | "approveTools" | "approveRisk"> {
  if (task.tools !== "workspace") return {};
  // "Only plan" is stricter than every rule of the workspace, so it counts everywhere.
  if (task.approvalMode === "plan" || task.approvalMode && byActionAllowed(workspace)) return { approvalMode: task.approvalMode };
  return { approveTools: "WRITE_HIGH", approveRisk: "high" };
}
