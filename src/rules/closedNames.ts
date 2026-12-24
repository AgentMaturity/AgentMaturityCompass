/**
 * Files that stay closed by their name: one list for all file tools, and for commands when an owner wants it. The names
 * stand in `deny.paths` of each file tool, where every AMC checks them, and once more for the fence of commands.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import type YAML from "yaml";
import { FENCE_HIDES_NAMES } from "../sandbox/fenceFields.js";
import { PROTECTED_DENY_GLOBS, SECRET_PATHS } from "../toolhub/closedPaths.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { ListRefusal, type ListEdit } from "./listChange.js";
import { redacted } from "./ruleControls.js";
import { byName, closedName, closesFiles } from "./ruleWords.js";

const LONGEST = 128;
const paths = (tool: ToolDefinition): readonly string[] => tool.deny?.paths ?? [];
const rows = (list: ToolsConfig): readonly ToolDefinition[] => list.tools.allowedTools.filter(closesFiles);
const isName = (glob: string): boolean => closedName(glob) !== glob && !PROTECTED_DENY_GLOBS.includes(glob);
const usual = (glob: string): boolean => SECRET_PATHS.includes(glob);

/** Every pattern that closes files for one of the file tools, without the places that AMC closes in any case. */
const closedIn = (list: ToolsConfig): string[] => [...new Set(rows(list).flatMap(paths))].filter((glob) => !PROTECTED_DENY_GLOBS.includes(glob));
/** The names that a new line has to have: those of the file tools here, or else AMC's usual ones. */
export const namesOfToday = (list: ToolsConfig): string[] =>
  rows(list).length > 0 ? closedIn(list).filter(isName) : [...byName(list).get("bash")?.nativeSandbox?.hiddenNames ?? SECRET_PATHS];
/** A file tool that comes back closes what the others close today, besides what it closed itself. */
export const withNamesOfToday = (tool: ToolDefinition, list: ToolsConfig): ToolDefinition => !closesFiles(tool) || rows(list).length === 0 ? tool
  : { ...tool, deny: { ...tool.deny, paths: [...new Set([...paths(tool), ...closedIn(list)])] } };

/** Whether a command can open none of the files that are closed for the file tools. */
export function commandsKeepNames(list: ToolsConfig): boolean {
  const fence = byName(list).get("bash")?.nativeSandbox, hidden = fence?.hiddenNames;
  return FENCE_HIDES_NAMES && hidden !== undefined && fence?.remote === undefined && [...SECRET_PATHS, ...closedIn(list)].every((glob) => hidden.includes(glob));
}

export interface ClosedNames {
  /** AMC's usual names that every file tool closes, and how many are open in one of them. */
  readonly usual: readonly string[];
  readonly open: number;
  /** Names that an owner added, in the words of the page. */
  readonly own: readonly string[];
  /** Patterns that somebody wrote by hand. Commands cannot keep to them. */
  readonly byHand: readonly string[];
  /** One file tool closes something that another one leaves open. */
  readonly differ: boolean;
  /** "off": no command runs in the fence. "cannot": the fence cannot close names here. */
  readonly commands: "off" | "cannot" | "open" | "closed";
}

/** Null: no file tool is on, so there is nothing to close. */
export function closedNames(list: ToolsConfig): ClosedNames | null {
  const tools = rows(list), all = closedIn(list), fence = byName(list).get("bash")?.nativeSandbox;
  if (tools.length === 0) return null;
  const everywhere = (glob: string): boolean => tools.every((tool) => paths(tool).includes(glob)), own = all.filter((glob) => isName(glob) && !usual(glob));
  return { usual: SECRET_PATHS.filter(everywhere).map(closedName), open: SECRET_PATHS.filter((glob) => !everywhere(glob)).length,
    // A name stands there for a file and for a folder. Only "keys/" is a folder and nothing else.
    own: [...new Set(own.map(closedName).map((name) => name.endsWith("/") && own.includes(`**/${name.slice(0, -1)}`) ? name.slice(0, -1) : name))],
    byHand: all.filter((glob) => !isName(glob)), differ: all.some((glob) => !usual(glob) && !everywhere(glob)),
    commands: fence === undefined ? "off" : fence.hiddenNames !== undefined && FENCE_HIDES_NAMES && fence.remote === undefined ? "closed" : FENCE_HIDES_NAMES && fence.remote === undefined ? "open" : "cannot" };
}

/** What a person wrote, as the list holds it. A refusal never repeats it, because it may hold a key. */
function globsFor(workspace: string, text: string): string[] {
  const refuse = (message: string): never => { throw new ListRefusal("NOT_POSSIBLE", message); };
  const written = text.trim();
  if (written === "") refuse("Write a name first, for example customers.csv.");
  if (written.length > LONGEST) refuse("Shorten the name.");
  if (/^[*./?\\\s]+$/.test(written)) refuse("This would close the whole folder.");
  if (/^[~/]|^[A-Za-z]:|\\|(?:^|\/)\.\.(?:\/|$)/.test(written)) refuse("Name a file or a folder in this workspace.");
  if (redacted(written) !== written) refuse("This looks like a key or a password. AMC does not write it into a rule.");
  const folder = /\/(?:\*\*)?$/.test(written), name = written.replace(/^(?:\*\*\/|\.\/)+/, "").replace(/\/(?:\*\*)?$/, "");
  // Three stars are enough for a name, and AMC can still compare it fast.
  if (/\*\*|[?[\]{}!\p{Cc}]/u.test(name) || name.split("*").length > 4 || name.split("/").some((part) => part === "" || part === ".")) refuse("Write a name with letters, numbers and a star, for example *.sqlite.");
  if (/^[*.]+$/.test(name)) refuse("This would close the whole folder.");
  return [...(folder || isFolder(workspace, name) ? [] : [`**/${name}`]), `**/${name}/**`];
}
function isFolder(workspace: string, name: string): boolean { try { return statSync(join(workspace, name)).isDirectory(); } catch { return false; } }

/** A list in the opened file. Entries that stay keep their remarks. */
function writeList(document: YAML.Document.Parsed, at: readonly (string | number)[], old: readonly string[] | undefined, next: readonly string[]): void {
  if (old === undefined) return document.setIn(at, document.createNode([...next]));
  for (let index = old.length - 1; index >= 0; index -= 1) if (!next.includes(old[index]!)) document.deleteIn([...at, index]);
  for (const glob of next) if (!old.includes(glob)) document.addIn(at, glob);
}

/** The same change in every file tool, and for commands where they keep to these names already. */
function rewrite(document: YAML.Document.Parsed, now: ToolsConfig, next: (globs: readonly string[]) => readonly string[], commands: (hidden: readonly string[] | undefined) => readonly string[] | undefined): ToolsConfig {
  let hides = false;
  const allowedTools = now.tools.allowedTools.map((tool, index): ToolDefinition => {
    const at = ["tools", "allowedTools", index], old = tool.deny?.paths, fence = tool.name === "bash" ? tool.nativeSandbox : undefined;
    if (closesFiles(tool)) {
      const globs = [...new Set(next(old ?? []))];
      if (globs.length === old?.length && globs.every((glob) => old.includes(glob))) return tool;
      writeList(document, [...at, "deny", "paths"], old, globs);
      return { ...tool, deny: { ...tool.deny, paths: globs } };
    }
    if (fence === undefined) return tool;
    const { hiddenNames: was, ...others } = fence, hidden = commands(was);
    hides ||= hidden !== undefined;
    if (hidden === undefined) { if (was !== undefined) document.deleteIn([...at, "nativeSandbox", "hiddenNames"]); return was === undefined ? tool : { ...tool, nativeSandbox: others }; }
    writeList(document, [...at, "nativeSandbox", "hiddenNames"], was, hidden);
    return { ...tool, nativeSandbox: { ...others, hiddenNames: [...hidden] } };
  });
  const version = hides ? 4 : now.tools.version;
  if (version !== now.tools.version) document.setIn(["tools", "version"], version);
  return { tools: { ...now.tools, version, allowedTools } };
}

/** `name`: close one more, or open it again. `all`: close the usual names, or give every file tool what one of them closes. `commands`: whether commands keep to the same names. */
export type ClosedChange = { readonly name: string; readonly on: boolean } | { readonly all: "usual" | "same" } | { readonly commands: boolean };
export const editClosedNames = (workspace: string, change: ClosedChange): ListEdit => (document, now) => {
  const refuse = (message: string): never => { throw new ListRefusal("NOT_POSSIBLE", message); }, view = closedNames(now);
  if (view === null) return refuse("No tool for files is on here, so there is nothing to close.");
  if ("commands" in change) {
    if (view.commands === "off") refuse("Commands are off in this folder. Let agents run commands first.");
    if (view.commands === "cannot" && change.commands) refuse("The fence cannot close files for commands here.");
    return rewrite(document, now, (globs) => globs, () => change.commands ? [...new Set([...SECRET_PATHS, ...namesOfToday(now)])] : undefined);
  }
  const more = "all" in change ? change.all === "usual" ? SECRET_PATHS : closedIn(now) : change.on ? globsFor(workspace, change.name)
    : change.name.endsWith("/") ? [`**/${change.name}**`] : [`**/${change.name}`, `**/${change.name}/**`]; // the words of the page, as closedNames wrote them
  const with_ = (globs: readonly string[]): string[] => [...new Set([...globs, ...more])];
  if ("all" in change || change.on) return rewrite(document, now, with_, (hidden) => hidden && with_(hidden).filter(isName));
  if ([...PROTECTED_DENY_GLOBS, ...SECRET_PATHS].some((glob) => more.includes(glob))) refuse("AMC keeps these closed.");
  const without = (globs: readonly string[]): string[] => globs.filter((glob) => !more.includes(glob));
  return rewrite(document, now, without, (hidden) => hidden && without(hidden));
};
