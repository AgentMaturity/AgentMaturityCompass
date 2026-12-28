import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, normalize, parse, resolve, sep } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { regulatedLeaseProfile } from "../leases/regulatedProfile.js";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { listContainedDir, readContainedOrNull } from "../utils/containedFs.js";
import { writeFileAtomic } from "../utils/fs.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { inside, outsideHookWorkspace, resolveHookProgram } from "./nativeCommandHookArgv.js";
import { hooksStatePlace, loadNativeCommandHooks, NativeCommandHookError, type NativeCommandHookLoad } from "./nativeCommandHookConfig.js";
import { usualFolders } from "./readyHooks.js";

/**
 * The hooks that a person keeps for every folder (docs/NATIVE_HOOKS.md). They stand in `<AMC home>/hooks` in the same
 * shape as the hooks of a folder (`.amc/hooks.json` with `.amc/hooks/` beside it), so the same code reads, trusts and
 * writes them. They run after the organisation's hooks and before the folder's own ones, and like all hooks they can
 * watch, refuse or ask for a person, and allow nothing. A folder brings none of them along and switches none of them off.
 */
export const personHooksRoot = (): string => join(resolveAmcHome(), "hooks");
const onDisk = (path: string): string => { try { return realpathSync.native(path); } catch { return resolve(path); } };
/** By the names that the disk gives both, so the same place counts under every spelling of it. */
export const isPersonHooks = (root: string): boolean => onDisk(root) === onDisk(personHooksRoot());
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

const holds = (folder: string, name: string): boolean => lstatSync(join(folder, name), { throwIfNoEntry: false }) !== undefined;
/** Every folder above this path, the nearest first. */
const above = (path: string): readonly string[] => { const folder = dirname(path); return folder === path ? [] : [folder, ...above(folder)]; };

/** The home folder, as it is written and as the disk names it. */
const homes = (): readonly string[] => { const home = resolve(homedir()); try { return [home, realpathSync.native(home)]; } catch { return [home]; } };
/**
 * What AMC keeps in `.amc` of the home folder by itself, also when no workspace is there: its store of checkpoints and
 * the folder beside it that takes them when the store is full (`controlCheckpointRoot` and
 * `prepareCheckpointWriteDirectory` in lifecycle/controlCheckpointStorage.ts), and the notes about a crash of an AMC that
 * was started in the home folder (`writeFatalDiagnostic` in runtime/fatalDiagnostic.ts).
 */
const OWN_IN_HOME: readonly string[] = ["control-checkpoints", "control-checkpoints.shards", "diagnostics"];
/** `.amc` has to be a folder itself, and AMC has to be able to look into it. */
const onlyOwn = (folder: string): boolean => { try { return listContainedDir(folder, ".amc").every(name => OWN_IN_HOME.includes(name)); } catch { return false; } };
/**
 * A workspace of AMC is a folder that holds `.amc`. The home folder is none while its `.amc` holds nothing but what AMC
 * keeps there by itself. Any other name in it makes the home folder a workspace, and so does a `.amc` that is a link or
 * that AMC cannot look into.
 */
const isWorkspace = (folder: string): boolean => holds(folder, ".amc") && !(homes().includes(folder) && onlyOwn(folder));

/** Where a manager of tools keeps programs in the home folder, and no project does: the checkouts of nvm, pyenv, rbenv and asdf, and the stores of uv, mise and pipx. */
const TOOL_STORES: readonly string[] = [".nvm", ".pyenv", ".rbenv", ".asdf", join(".local", "pipx"), ...["uv", "mise", "pipx"].map(name => join(".local", "share", name))];
/** The folders of tools: all of /opt/homebrew and /usr/local, and below the home folder, by both of its names, the usual ones for programs and the stores. */
const toolFolders = (): readonly string[] => ["/opt/homebrew", "/usr/local", ...homes().flatMap(home => [...usualFolders(home), ...TOOL_STORES.map(name => join(home, name))])];
/**
 * A folder that holds `.git` and is no project for this path: the path stands in a folder of tools, and the folder with
 * `.git` is that folder or lies around it. So it is with Homebrew, with nvm, and with a home folder that a person keeps in
 * Git. The path is the one that the disk gives. So a link excuses nothing at the place that it leads to: a program that a
 * link leads into a project stays refused.
 */
const noProject = (folder: string, path: string): boolean => toolFolders().some(tools => inside(folder, tools) && inside(tools, path));

/** The folder around this path where an AI can work, in words for a sentence, or null: a workspace of AMC, or a project. */
function whereAnAiWorks(path: string): string | null {
  for (const folder of above(path)) {
    if (isWorkspace(folder)) return `${cleanLabel(folder)}, a folder that holds .amc`;
    if (holds(folder, ".git") && !noProject(folder, path)) return `${cleanLabel(folder)}, a project (it holds .git)`;
  }
  return null;
}

/**
 * The way from a name to its program: every link that the name leads through, at the place where the link itself stands
 * (a folder on the way can be a link too), and last the path without any link. A link counts where it stands, because
 * whoever can write there can lead it somewhere else.
 */
function wayOf(path: string): readonly string[] {
  const names = (rest: string): string[] => rest.split(sep).filter(Boolean);
  const links: string[] = [], todo = names(path.slice(parse(path).root.length));
  let at = parse(path).root;
  for (let name = todo.shift(); name !== undefined; name = todo.shift()) {
    if (name === ".") continue;
    const next = name === ".." ? dirname(at) : join(at, name);
    if (name === ".." || !lstatSync(next).isSymbolicLink()) { at = next; continue; }
    if (links.push(next) > 40) throw new Error("too many links");
    const leads = readlinkSync(next), root = isAbsolute(leads) ? parse(leads).root : "";
    if (root !== "") at = root;
    todo.unshift(...names(leads.slice(root.length)));
  }
  return [...links, at];
}

const unknown = (called: string): string => `${called} is not there, or AMC cannot find out where it stands.`;
/**
 * The place that a whole path leads to, when a hook for all folders can take it, or the sentence why it cannot.
 * `folder`: the path is a folder of PATH. It serves when a program in it would.
 */
function placeOf(workspace: string, path: string, called: string, folder = false): { readonly real: string } | string {
  try {
    if (!isAbsolute(path) || normalize(path) !== path) return unknown(called); // only a whole path without `.` and `..` says where
    const real = outsideHookWorkspace(workspace, path), way = wayOf(path);
    const here = (): string => isPersonHooks(workspace) ? "the folder with your hooks for all folders" : "the folder where the AI works"; // the first when AMC reads the file
    if (real === null) return `${called} stands in ${here()}, so an AI could change it.`;
    if (way.some(step => outsideHookWorkspace(workspace, dirname(step)) === null)) return `${called} is reached through ${here()}, so an AI could change it.`;
    if (realpathSync.native(way.at(-1)!) !== real) return unknown(called); // the way changed while AMC looked
    // Each link where it stands itself, then the place by the name that the disk gives it.
    for (const [index, step] of [...way.slice(0, -1), folder ? join(real, "program") : real].entries()) {
      const where = whereAnAiWorks(step);
      if (where !== null) return `${called} ${index === way.length - 1 ? "stands in" : "is reached through"} ${where}, so an AI that works there could change it.`;
    }
    return { real };
  } catch { return unknown(called); }
}

/**
 * The folders of PATH that a hook for all folders gets, by the names that the disk gives them: the ones where no AI works,
 * with every link on the way to them. A folder whose name holds the sign between two folders of PATH would be read as two,
 * so it is left out.
 */
const pathForAllFolders = (workspace: string): string => (process.env.PATH ?? "").split(delimiter).flatMap(folder => {
  const place = placeOf(workspace, folder, "", true);
  return typeof place === "string" || place.real.includes(delimiter) ? [] : [place.real];
}).join(delimiter);

/**
 * What a hook for all folders starts in this folder for the first word of its command, and the PATH that it gets. Or one
 * sentence, for the person and for the AI that is refused, why it starts nothing. Such a hook runs in every folder with
 * the rights of the person, so its program has to stand where no AI works: outside the folder of the chat, outside every
 * workspace of AMC, and outside every project, which is a folder that holds `.git`. The same counts for every link on the
 * way to the program, at the place where the link itself stands. A whole path is asked as it is. A bare word such as `sh`
 * leads to the first program of that name in the folders of AMC's PATH that stands like that. The copies before it are
 * passed over, and none after it is asked. The hook gets the folders of PATH that stand like that as its own PATH.
 *
 * This is the one lookup for such a hook: hookForm.ts asks it when a hook is made, and nativeCommandHooks.ts asks it
 * before every start and starts the program that it names. So it also counts for a hooks file that a person wrote by
 * hand. Whoever reads or writes the file asks it through `assertHookProgram`, and hookDesk.ts asks it for the page Hooks.
 * A place that AMC cannot find out is refused too, and so is a program that AMC cannot start on its own.
 */
export function startForAllFolders(workspace: string, word: string): { readonly program: string; readonly path: string } | string {
  const called = `The program ${cleanLabel(basename(word))}`, file = process.platform === "win32" && !word.toLowerCase().endsWith(".exe") ? `${word}.exe` : word;
  const copies = isAbsolute(word) ? [word] : (process.env.PATH ?? "").split(delimiter).filter(isAbsolute).map(folder => join(folder, file)).filter(copy => existsSync(copy));
  let first: string | undefined;
  for (const copy of copies) {
    const place = placeOf(workspace, copy, called);
    if (typeof place === "string") { first ??= place; continue; }
    // The place that AMC looked at is the place that starts.
    try { return resolveHookProgram(copy, workspace) === place.real ? { program: place.real, path: pathForAllFolders(workspace) } : unknown(called); }
    catch { return `${called} in ${cleanLabel(dirname(copy))} is no program that AMC can start on its own.`; }
  }
  // No copy stands like that: the sentence is about the first one.
  return first ?? `AMC found no ${cleanLabel(word)} in the folders of its PATH.`;
}

/**
 * For whoever reads or writes a hooks file: throws when AMC finds no program that it can start for the first word of a
 * command. For a hook for all folders the lookup above answers, and the error is its sentence, with the program and the
 * place. A program that AMC could start, but that stands where an AI works, does not throw here. The file stays in use, so
 * the page Hooks shows every hook with its switch. AMC refuses that one hook at each start, and its card says why.
 */
export function assertHookProgram(root: string, word: string): void {
  const start = isPersonHooks(root) ? startForAllFolders(root, word) : undefined;
  if (typeof start === "object") return;
  try { resolveHookProgram(word, root); } catch (error) { throw start === undefined ? error : new NativeCommandHookError("HOOKS_NO_PROGRAM", start); }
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

/**
 * The one way these hooks are loaded to run in a folder. The reasons are for a person and for the AI that is refused. A chat
 * on the page knows by their first words that they are about these hooks (byHook in console/assets/chat/workFacts.js).
 */
export function loadPersonHooks(workspace: string): NativeCommandHookLoad {
  const load = loadNativeCommandHooks(personHooksRoot());
  if (load.status === "absent" || personHooksOffHere(workspace) || personHooksLeftOut(workspace) !== null) return { status: "absent", path: load.path };
  if (load.status === "untrusted") return { ...load, reason: "your hooks for all folders changed, or nobody looked at them yet. A person has to look at them on the page Hooks" };
  return load.status === "invalid" ? { ...load, reason: `AMC cannot use your hooks for all folders (${load.missing === true ? "their file is gone" : load.reason.replace(/\.$/, "")}). A person has to look at them on the page Hooks` } : load;
}

/** The hooks that stand in the way here, whether they run or wait, in words; null without any. Work that no hook can see is not started beside them. */
export const hooksStandHere = (workspace: string): string | null => loadNativeCommandHooks(workspace).status !== "absent" ? `${workspace}/.amc/hooks.json is present`
  : loadPersonHooks(workspace).status !== "absent" ? "your hooks for all folders are on in this folder" : null;
