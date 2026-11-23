import { resolve } from "node:path";
import { folderAlreadyInitialised, noteFolderInitialisedWithoutConsent, recordPersonFolderConsent } from "./security/workspaceTrust.js";
import { captureMatureWorkspaceInitialization } from "./workspaceMatureInitialization.js";
import { initWorkspace, type InitWorkspaceOptions } from "./workspace.js";
import { keysetDeclared } from "./keys/keyset.js";
import { captureWorkspaceColdOrgPrerequisites } from "./workspaceColdOrgPrerequisites.js";

/** Selected mature workspaces retain original inputs through cold/core/late signing stages.
 * Fresh, unsigned and unsupported tails keep their existing workspace spelling and entry recipe.
 */
export async function initWorkspaceAsync(input: InitWorkspaceOptions = {}, consent: { readonly recordConsent?: boolean } = {}): Promise<ReturnType<typeof initWorkspace>> {
  const options = structuredClone(input), workspace = options.workspacePath ?? process.cwd();
  options.workspacePath = workspace;
  const matureWorkspace = resolve(workspace), initialisedBefore = folderAlreadyInitialised(workspace);
  const mature = captureMatureWorkspaceInitialization(matureWorkspace, { ...options, workspacePath: matureWorkspace });
  const initialized = mature !== null ? await mature.initialize()
    : keysetDeclared(workspace) ? await captureWorkspaceColdOrgPrerequisites(workspace, options.agentId).initializeWorkspace(options) : initWorkspace(options);
  // HP-19: initWorkspace notes a folder it initialised as unconsented; the mature branch does not pass through it, so it
  // is noted here when this call initialised it. Only the `amc init` handlers add a person's record on top.
  if (mature !== null && !initialisedBefore) noteFolderInitialisedWithoutConsent(workspace);
  if (consent.recordConsent === true) recordPersonFolderConsent(workspace);
  return initialized;
}
