import { resolve } from "node:path";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { loadNativeCommandHooks, type NativeCommandHookLoad } from "./nativeCommandHookConfig.js";

/**
 * The one way a folder's hooks.json is loaded TO RUN (HP-19, HP-22, HP-28): a folder this machine has not trusted, or
 * an organisation floor with `extensions.workspaceCommandHooks` false (or refused), contributes no command hook for any
 * event, so the file reads as absent. Code that only lists or reports the file (folder trust prompt, `hooks inspect`,
 * the foreign-delegation refusal) may read it directly; nothing that runs a handler may.
 */
export function loadRunnableCommandHooks(workspace: string): NativeCommandHookLoad {
  // Checked before the file is read, so an untrusted folder's hooks file is not even parsed for running.
  if (!admitFolderContent(workspace).loaded || managedExtensionRefusal(loadManagedState(), "workspaceCommandHooks") !== null) {
    return { status: "absent", path: resolve(workspace, ".amc", "hooks.json") };
  }
  return loadNativeCommandHooks(workspace);
}
