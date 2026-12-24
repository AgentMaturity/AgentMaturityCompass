import { beforeServiceUpdate } from "./setup/updateNotice.js";
import { readdirSync } from "node:fs";
import { acquireWorkspaceSetup } from "./lifecycle/restoreLock.js";
import { resolve } from "node:path";
import { folderAlreadyInitialised, noteFolderInitialisedWithoutConsent } from "./security/workspaceTrust.js";

/** A person's setup command trusts the folder: at a terminal, asking first when it has its own files (src/security/folderTrustPrompt.ts). */
export async function askFolderTrust(workspace: string, startedEmpty: boolean, noQuestion = false): Promise<boolean> {
  const [{ recordPersonFolderTrust }, { terminalAdoptionIo }] = await Promise.all([import("./security/folderTrustPrompt.js"), import("./setup/codingAdoption.js")]);
  return recordPersonFolderTrust(workspace, { line: terminalAdoptionIo.line, log: terminalAdoptionIo.log, noQuestion }, startedEmpty);
}

/** Absent or no entry at all (dotfiles count): taken before a setup command writes anything (src/security/folderTrustPrompt.ts). */
export function folderStartedEmpty(workspace: string): boolean {
  try { return readdirSync(workspace).length === 0; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
}
import { captureMatureWorkspaceInitialization } from "./workspaceMatureInitialization.js";
import { initWorkspace, startsWithWorkingRules, type InitWorkspaceOptions } from "./workspace.js";
import { keysetDeclared } from "./keys/keyset.js";
import { captureWorkspaceColdOrgPrerequisites } from "./workspaceColdOrgPrerequisites.js";

/** Selected mature workspaces retain original inputs through cold/core/late signing stages.
 * Fresh, unsigned and unsupported tails keep their existing workspace spelling and entry recipe.
 */
export async function initWorkspaceAsync(input: InitWorkspaceOptions = {}, consent: { readonly recordConsent?: boolean; readonly noQuestion?: boolean } = {}): Promise<ReturnType<typeof initWorkspace>> {
  // Every caller of this function makes a workspace for a person, so a new one starts with rules under which a yes works.
  const options: InitWorkspaceOptions = { startingRules: true, ...structuredClone(input) }, workspace = options.workspacePath ?? process.cwd();
  options.workspacePath = workspace;
  const matureWorkspace = resolve(workspace), startedEmpty = folderStartedEmpty(workspace);
  beforeServiceUpdate(workspace, false);
  const release = acquireWorkspaceSetup(workspace);
  let initialized: ReturnType<typeof initWorkspace>;
  try {
    // HP-19: noted before any branch writes keys or signatures (the mature and cold-org branches sign before or without
    // the sync initialiser); a folder already initialised is left as it is.
    if (!folderAlreadyInitialised(workspace)) noteFolderInitialisedWithoutConsent(workspace);
    const mature = captureMatureWorkspaceInitialization(matureWorkspace, { ...options, workspacePath: matureWorkspace });
    initialized = mature !== null ? await mature.initialize()
      : keysetDeclared(workspace) ? await captureWorkspaceColdOrgPrerequisites(workspace, options.agentId, startsWithWorkingRules(workspace, options)).initializeWorkspace(options) : initWorkspace(options);
  } finally { release(); }
  // Only the `amc init` handlers add a person's record on top, asking first when the folder has its own files.
  if (consent.recordConsent === true) await askFolderTrust(workspace, startedEmpty, consent.noQuestion === true);
  return initialized;
}
