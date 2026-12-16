import { z } from "zod";
import type { NativeShellDecision } from "../sandbox/nativeShellGate.js";
import type { VerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { selectSupportedNativeTools } from "./nativeToolCapabilities.js";

/** An omitted list keeps the legacy signed scope. A supplied list can only take tools away. */
export const toolNamesSchema = z.array(z.string().min(1).max(128).regex(/^[a-z][a-z0-9_.-]*$/)).min(1).max(64)
  .refine(names => names.length === new Set(names).size, "Choose each tool only once.");

/** The Studio task service does not compose CLI-only answerers, search servers, goals, terminals or plan mode.
 * A signed declaration cannot supply a missing implementation. Older A4 observations use the same filter. */
export function studioToolAvailable(name: string, shell: NativeShellDecision["kind"]): boolean {
  if (name === "bash") return shell !== "refused";
  if (name.startsWith("job_")) return shell === "confined";
  return !name.startsWith("terminal_") && !["ask_user", "web_search", "get_goal", "plan_exit"].includes(name);
}

export function matchesToolSelection(snapshot: VerifiedToolsConfigSnapshot, digest: string | undefined, names: readonly string[]): boolean {
  if (!digest || !snapshot.signatureValid || snapshot.digestSha256 !== digest) return false;
  const available = new Set(selectSupportedNativeTools(snapshot).map(tool => tool.name));
  return names.length > 0 && names.every(name => available.has(name));
}
