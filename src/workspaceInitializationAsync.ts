import { resolve } from "node:path";
import { settleInitialisedFolder } from "./security/workspaceTrust.js";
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
  const matureWorkspace = resolve(workspace);
  const mature = captureMatureWorkspaceInitialization(matureWorkspace, { ...options, workspacePath: matureWorkspace });
  const initialized = mature !== null ? await mature.initialize()
    : keysetDeclared(workspace) ? await captureWorkspaceColdOrgPrerequisites(workspace, options.agentId).initializeWorkspace(options) : initWorkspace(options);
  // HP-19: only the `amc init` handlers ask for this, and only a person at a terminal records it. Studio, bootstrap,
  // quickstart, the setup wizard and `amc up` initialise folders without trusting their files.
  settleInitialisedFolder(workspace, consent.recordConsent === true);
  return initialized;
}
