import { mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { regulatedLeaseProfile } from "../leases/regulatedProfile.js";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { writeFileAtomic } from "../utils/fs.js";
import { hooksStatePlace, loadNativeCommandHooks, type NativeCommandHookLoad } from "./nativeCommandHookConfig.js";

/**
 * The hooks that a person keeps for every folder (docs/NATIVE_HOOKS.md). They stand in `<AMC home>/hooks` in the same
 * shape as the hooks of a folder (`.amc/hooks.json` with `.amc/hooks/` beside it), so the same code reads, trusts and
 * writes them. They run after the organisation's hooks and before the folder's own ones, and like all hooks they can
 * watch, refuse or ask for a person, and allow nothing. A folder brings none of them along and switches none of them off.
 */
export const personHooksRoot = (): string => join(resolveAmcHome(), "hooks");
export const isPersonHooks = (root: string): boolean => resolve(root) === resolve(personHooksRoot());
/** For a plan that writes there. The folder is the person's alone. */
export function openPersonHooks(): string {
  const root = personHooksRoot();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return root;
}

/** Why none of them run in this folder, whatever the person wants, or null. */
export function personHooksLeftOut(workspace: string): string | null {
  if (managedExtensionRefusal(loadManagedState(), "workspaceCommandHooks") !== null) return "Your organisation switched hooks of people off, so these do not run.";
  const { regulated, verified } = regulatedLeaseProfile(workspace); // rules that nobody can check leave a guard where it is
  return regulated && verified ? "This project is regulated. Only its own hooks run here." : null;
}

/** One word of the person for one folder, in AMC's own folder. Without it, or when nobody can read it, they run. */
const place = (workspace: string): string => hooksStatePlace(workspace, "without-mine");
export function personHooksOffHere(workspace: string): boolean {
  try {
    const path = place(workspace), bytes = readContainedOrNull(resolve(path, ".."), basename(path), 1_024);
    return bytes !== null && (JSON.parse(bytes.toString("utf8")) as { off?: unknown } | null)?.off === true;
  } catch { return false; }
}
export const switchPersonHooksHere = (workspace: string, off: boolean): void => writeFileAtomic(place(workspace), `${JSON.stringify({ off })}\n`, 0o600);

/** The one way these hooks are loaded to run in a folder. The reasons are for a person and for the AI that is refused. */
export function loadPersonHooks(workspace: string): NativeCommandHookLoad {
  const load = loadNativeCommandHooks(personHooksRoot());
  if (load.status === "absent" || personHooksOffHere(workspace) || personHooksLeftOut(workspace) !== null) return { status: "absent", path: load.path };
  if (load.status === "untrusted") return { ...load, reason: "your hooks for all folders changed, or nobody looked at them yet. A person has to look at them on the page Hooks" };
  return load.status === "invalid" ? { ...load, reason: `AMC cannot use your hooks for all folders (${load.missing === true ? "their file is gone" : load.reason}). A person has to look at them on the page Hooks` } : load;
}

/** The hooks that stand in the way here, whether they run or wait, in words; null without any. Work that no hook can see is not started beside them. */
export const hooksStandHere = (workspace: string): string | null => loadNativeCommandHooks(workspace).status !== "absent" ? `${workspace}/.amc/hooks.json is present`
  : loadPersonHooks(workspace).status !== "absent" ? "your hooks for all folders are on in this folder" : null;
