import { z } from "zod";
import type { NativeShellDecision } from "../sandbox/nativeShellGate.js";
import type { VerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { listFits } from "../toolhub/listFits.js";
import { selectSupportedNativeTools } from "./nativeToolCapabilities.js";

/** An omitted list keeps the legacy signed scope. A supplied list can only take tools away. */
export const recordedToolNamesSchema = z.array(z.string().min(1).max(128).regex(/^[a-z][a-z0-9_.-]*$/)).min(1).max(64)
  .refine(names => names.length === new Set(names).size, "Choose each tool only once.");

/** Dependencies only narrow a selection. AMC never adds a command or delegates on someone's behalf. */
function companion(name: string): string | undefined {
  if (name === "job_start") return "bash";
  if (name === "acp_delegate_permission") return "acp_delegate";
  return undefined;
}

function includesCompanion(name: string, names: readonly string[]): boolean {
  const required = companion(name);
  return !required || names.includes(required);
}

export const toolNamesSchema = recordedToolNamesSchema.refine(names => names.every(name => includesCompanion(name, names)),
  "Starting a job requires bash. Reviewing another agent's requests requires acp_delegate. Select both tools or remove the dependent action.");

/** The Studio task service does not compose CLI-only answerers, goals, terminals or plan mode.
 * `search`: the workspace has a search service that the signed rules allow. A signed declaration cannot supply a missing implementation. Older A4 observations use the same filter. */
export function studioToolAvailable(name: string, shell: NativeShellDecision["kind"], search = false): boolean {
  if (name === "bash") return shell !== "refused";
  if (name.startsWith("job_")) return shell === "confined";
  if (name === "web_search") return search;
  return !name.startsWith("terminal_") && !["ask_user", "get_goal", "plan_exit"].includes(name);
}

export function eligibleStudioTools<T extends { name: string }>(tools: readonly T[], shell: NativeShellDecision["kind"], search = false): T[] {
  const offered = tools.filter(tool => studioToolAvailable(tool.name, shell, search));
  const names = offered.map(tool => tool.name);
  return offered.filter(tool => includesCompanion(tool.name, names));
}

export function matchesToolSelection(workspace: string, snapshot: VerifiedToolsConfigSnapshot, digest: string | undefined, names: readonly string[]): boolean {
  if (!digest || !listFits(workspace, digest, snapshot)) return false;
  const available = new Set(selectSupportedNativeTools(snapshot).map(tool => tool.name));
  return names.length > 0 && names.every(name => available.has(name));
}
