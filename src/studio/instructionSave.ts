import type { PlannedInstruction } from "../prompt/context/folderInstructionEdit.js";
import { writeStudioAuditEventAsync } from "./studioAudit.js";

/** The signed row first, then the file: no change without a row, and a row of its own when the change did not work out. */
export async function saveInstruction(workspace: string, plan: PlannedInstruction, who: { readonly by: "page" | "terminal"; readonly user?: string; readonly username?: string }): Promise<void> {
  if (plan.before === plan.after) return;
  const record = (auditType: string): Promise<unknown> => writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM",
    payload: { ...who, file: plan.name, beforeSha256: plan.before, afterSha256: plan.after } });
  await record("INSTRUCTION_FILE_CHANGED");
  try { plan.run(); } catch (error) { await record("INSTRUCTION_FILE_NOT_CHANGED"); throw error; }
}
