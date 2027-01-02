/**
 * Whether an agent works with its own instruction alone, so that a person's wishes about the answers stay out of it.
 * The signed record of a chat and the start of its program both ask here, so they always say the same.
 */
import { existsSync } from "node:fs";
import { lifecycleView } from "../lifecycle/governanceLifecycle.js";
import { agentContextPluginPath } from "./agentContextPluginFile.js";
import { promptLatestPackPath } from "./promptPolicyStore.js";

/** The agent of every ordinary chat. AMC writes its general instruction by itself, so that one is nobody's own. */
const ORDINARY = "default";

export function keepsOwnInstruction(workspace: string, { agentId, trial, detached }: { readonly agentId: string; readonly trial?: unknown; readonly detached?: boolean | undefined }): boolean {
  // The words of an example and of work in the background are fixed.
  if (trial !== undefined || detached === true) return true;
  if (existsSync(agentContextPluginPath(workspace, agentId)) || agentId !== ORDINARY && existsSync(promptLatestPackPath(workspace, agentId))) return true;
  // Another instruction would be another version than the approved one. When AMC cannot tell, nothing is added.
  try { return lifecycleView(workspace, agentId).boundManifest !== null; } catch { return true; }
}
