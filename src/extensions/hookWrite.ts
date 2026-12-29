import { statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { hooksComponent } from "../harness/harnessWorkspace.js";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { houseChanged } from "../org/houseEvents.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { ensureContainedDir, readContainedOrNull, renameContained, writeContained } from "../utils/containedFs.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { readHooks, type HooksState } from "./hookDesk.js";
import { asSteps, changed, NOT_NOW, refuse, refuseHookDecisions, type HookStep } from "./hookSteps.js";
import { trustedHooksNow } from "./hookSwitch.js";
import { readHookTexts } from "./hookTexts.js";
import { assertHookProgram, isPersonHooks } from "./personHooks.js";
import { commandHookTrustMark, hooksStatePlace, hooksTreeReferences, loadNativeCommandHooks, NATIVE_COMMAND_HOOK_LIMITS, NATIVE_COMMAND_HOOKS_DIR, NATIVE_COMMAND_HOOKS_REL,
  NativeCommandHookError, parseNativeCommandHooks, trustNativeCommandHooks, untrustNativeCommandHooks, type NativeCommandHookEvent, type NativeCommandHookReference } from "./nativeCommandHookConfig.js";

/**
 * Writes new hooks into a folder, whoever thought of them: the form (hookForm.ts) or another program (hookImport.ts). The
 * scripts come first, then the file, then exactly this version is trusted. When one of these steps fails, the folder holds
 * a version that nobody trusts, so AMC refuses there instead of letting anything through.
 */
export interface NewFiles {
  readonly groups: readonly { readonly event: NativeCommandHookEvent; readonly group: Record<string, unknown> }[];
  /** `path` comes from `free`. */
  readonly scripts: readonly { readonly path: string; readonly text: string }[];
}
export interface HookWrites {
  readonly writes: readonly { readonly path: string; readonly text: string }[];
  /** Files that stand there already. The trust covers them too. */
  readonly beside: readonly { readonly path: string; readonly text: string | null }[];
  readonly allOff: boolean;
  readonly mark: string;
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
  readonly run: () => void;
}

const BEFORE: Readonly<Partial<Record<HooksState, string>>> = { ...NOT_NOW, none: undefined, works: undefined, off: undefined, waiting: "Look at the hooks that wait first.", changed: "Look at the changed file first." };
/** Why nobody can add a hook here now, or null. */
export function newHookRefusal(workspace: string): string | null {
  const { state } = readHooks(workspace);
  if (isPersonHooks(workspace)) return BEFORE[state] ?? (managedExtensionRefusal(loadManagedState(), "workspaceCommandHooks") === null ? null : NOT_NOW["turned-off"]!);
  // No hooks yet: the page has not said then that this folder would run none.
  const { status } = hooksComponent(workspace, admitFolderContent(workspace).loaded, loadManagedState());
  return BEFORE[state] ?? (status === "folder-not-trusted" ? NOT_NOW["folder-not-trusted"]! : status === "turned-off-by-floor" ? NOT_NOW["turned-off"]! : null);
}

const OWN = `${NATIVE_COMMAND_HOOKS_DIR}/`;
/** In the order in which AMC walks the folder: name by name, not the whole path at once. */
function inOrder(a: NativeCommandHookReference, b: NativeCommandHookReference): number {
  const one = a.rel.split("/"), other = b.rel.split("/"), at = one.findIndex((name, index) => name !== other[index]);
  return at < 0 ? 0 : one[at]! < (other[at] ?? "") ? -1 : 1;
}
type HooksFile = { hooks: Record<string, unknown[] | undefined> } & Record<string, unknown>;

/** Reads only; `run` writes. `build` gets a way to find a free name for a file, such as `check.sh` and then `check-2.sh`. */
export function planHookFiles(workspace: string, build: (free: (name: string, ending: string) => string) => NewFiles): HookWrites {
  const root = resolve(workspace), before = readContainedOrNull(root, NATIVE_COMMAND_HOOKS_REL, NATIVE_COMMAND_HOOK_LIMITS.fileBytes), tree = asSteps(() => hooksTreeReferences(root));
  const taken = new Set(tree.map(({ rel }) => rel.slice(OWN.length).split("/")[0]!.toLowerCase()));
  const { groups, scripts } = build((name, ending) => {
    for (let number = 1; ; number++) {
      const file = `${name}${number === 1 ? "" : `-${number}`}${ending}`;
      if (!taken.has(file.toLowerCase())) { taken.add(file.toLowerCase()); return OWN + file; }
    }
  });
  const now = before === null ? { hooks: {} } : JSON.parse(before.toString("utf8")) as HooksFile;
  const hooks = groups.reduce<HooksFile["hooks"]>((all, { event, group }) => ({ ...all, [event]: [...all[event] ?? [], group] }), now.hooks), text = `${JSON.stringify({ ...now, hooks }, null, 2)}\n`;
  try {
    for (const { argv } of parseNativeCommandHooks(text)) assertHookProgram(root, argv[0]!);
  } catch (error) {
    if (error instanceof NativeCommandHookError) throw refuse("HOOKS_FORM", /more than/.test(error.message) ? `A folder can hold ${NATIVE_COMMAND_HOOK_LIMITS.handlers} hooks at most.` : error.message);
    throw refuse("HOOKS_FORM", "AMC did not find a program on this computer that a hook needs, such as sh, node or python3.");
  }
  if (Buffer.byteLength(text) > NATIVE_COMMAND_HOOK_LIMITS.fileBytes) throw refuse("HOOKS_FORM", "The file with the hooks would get too long.");
  const references = [...tree, ...scripts.map(one => ({ rel: one.path, sha256: sha256Hex(one.text) }))].sort(inOrder), sha256 = sha256Hex(text), mark = commandHookTrustMark(sha256, references);
  return { writes: [...scripts, { path: NATIVE_COMMAND_HOOKS_REL, text }], beside: (readHookTexts(root, tree) ?? []).map(one => ({ path: one.path, text: one.text })), allOff: now.allOff === true, mark,
    files: [{ path: NATIVE_COMMAND_HOOKS_REL, sha256 }, ...references.map(one => ({ path: one.rel, sha256: one.sha256 }))],
    run: () => {
      const again = loadNativeCommandHooks(root), then = again.status === "absent" ? again.paused?.sha256 : again.status === "trusted" ? again.sha256 : null;
      if (then !== (before === null ? undefined : sha256Hex(before))) throw changed();
      for (const one of scripts) writeContained(root, one.path, one.text, 0o644, "create");
      writeContained(root, NATIVE_COMMAND_HOOKS_REL, text, before === null ? 0o644 : statSync(join(root, NATIVE_COMMAND_HOOKS_REL)).mode & 0o777, before === null ? "create" : "replace");
      asSteps(() => trustNativeCommandHooks(root, mark));
      houseChanged(workspace, "HOOKS_CHANGED");
    } };
}

/**
 * How to take the last import back. It stands beside the trust in AMC's own folder, not in the folder of the project, and
 * counts only while the version that the import made is the trusted one.
 */
interface Import { readonly after: string; readonly before: string | null; readonly files: readonly string[]; readonly hooks: number; readonly at: number }
export function keepImport(workspace: string, before: string | null, { mark, writes }: HookWrites, hooks: number): void {
  const kept: Import = { after: mark, before, files: writes.map(one => one.path).filter(path => path !== NATIVE_COMMAND_HOOKS_REL), hooks, at: Date.now() };
  writeFileAtomic(hooksStatePlace(workspace, "import"), JSON.stringify(kept), 0o600);
}
export function lastImport(workspace: string): Import | null {
  try {
    const place = hooksStatePlace(workspace, "import"), bytes = readContainedOrNull(resolve(place, ".."), basename(place), 1_048_576);
    const kept = bytes === null ? null : JSON.parse(bytes.toString("utf8")) as Import;
    return kept !== null && kept.after === trustedHooksNow(workspace)?.mark ? kept : null;
  } catch { return null; } // without it nothing can be taken back, and nothing else changes
}

/** Sets the copied files aside and brings the hooks file from before back. Nothing is deleted. `root`: this folder, or the person's own place for all folders. */
export function planImportUndo(workspace: string, root = resolve(workspace)): HookStep<void> {
  refuseHookDecisions(workspace);
  const last = lastImport(root);
  if (last === null) throw refuse("HOOKS_NOT_NOW", "There is nothing to take back, or somebody changed the hooks since.");
  const left = hooksTreeReferences(root).filter(({ rel }) => !last.files.includes(rel)), mark = last.before === null ? null : commandHookTrustMark(sha256Hex(last.before), left);
  return { row: { auditType: "HOOKS_IMPORT_UNDONE", payload: { before: last.after, after: mark, hooks: last.hooks, files: last.files } }, run: () => {
    if (trustedHooksNow(root)?.mark !== last.after) throw changed();
    const aside = `.amc/hooks-aside/${new Date().toISOString().replace(/[-:.]/g, "")}`;
    ensureContainedDir(root, aside);
    if (last.before === null) renameContained(root, NATIVE_COMMAND_HOOKS_REL, `${aside}/hooks.json`);
    else writeContained(root, NATIVE_COMMAND_HOOKS_REL, last.before, statSync(join(root, NATIVE_COMMAND_HOOKS_REL)).mode & 0o777);
    for (const rel of last.files) renameContained(root, rel, `${aside}/${basename(rel)}`);
    asSteps(() => { if (mark === null) untrustNativeCommandHooks(root); else trustNativeCommandHooks(root, mark); });
    houseChanged(workspace, "HOOKS_CHANGED");
  } };
}
