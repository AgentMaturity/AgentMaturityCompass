import type { PlannedInstruction, PlannedSwitch } from "../prompt/context/folderInstructionEdit.js";
import { writeStudioAuditEventAsync } from "./studioAudit.js";

export interface Who { readonly by: "page" | "terminal"; readonly user?: string; readonly username?: string }

/** The signed row first, then the change: no change without a row, and a row of its own when the change did not work out. */
async function recorded(workspace: string, [changed, failed]: readonly [string, string], payload: Record<string, unknown>, run: () => void): Promise<void> {
  const record = (auditType: string): Promise<unknown> => writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM", payload });
  await record(changed);
  try { run(); } catch (error) { await record(failed); throw error; }
}

export async function saveInstruction(workspace: string, plan: PlannedInstruction, who: Who): Promise<void> {
  if (plan.before !== plan.after) await recorded(workspace, ["INSTRUCTION_FILE_CHANGED", "INSTRUCTION_FILE_NOT_CHANGED"], { ...who, file: plan.name, beforeSha256: plan.before, afterSha256: plan.after }, plan.run);
}

export async function saveSwitch(workspace: string, plan: PlannedSwitch, who: Who): Promise<void> {
  if (plan.changes) await recorded(workspace, ["INSTRUCTION_FILE_SWITCHED", "INSTRUCTION_FILE_NOT_SWITCHED"], { ...who, file: plan.name, counts: plan.counts, ...(plan.sha256 !== undefined && { sha256: plan.sha256 }) }, plan.run);
}
