/**
 * A chat that works in a copy of the folder (src/toolhub/folderCopy.ts makes it). The chat keeps the vault, the rules and
 * the record of the folder. Its files are those of the copy, and it names them from the top of the copy. AMC writes the
 * place of the copy before each path, before anything judges the call: so the question, the guards, the tool and the record
 * see one and the same path. This file holds that step and the guard. The guard can only refuse.
 */
import { existsSync } from "node:fs";
import { isAbsolute, join, posix, relative } from "node:path";
import { WITHOUT_FILES } from "../governor/agentReach.js";
import { copyPlace, isCopyName } from "../toolhub/copyPlaces.js";
import { argumentStrings, checkedArgumentStrings, PATH_ARGUMENTS } from "../toolhub/toolArgumentRoles.js";
import type { ContextPlugin } from "../prompt/context/contextTypes.js";
import { copyOfRows } from "../session/chatCopyRow.js";
import type { EvidenceEvent } from "../types.js";
import { insideWorkspace, insideWorkspaceNoLinks } from "./builtin/workspacePath.js";
import type { ArgumentCoercion, ToolGuard } from "./toolTypes.js";

/** These look through a folder. Without a path they mean all of it. */
const SEARCHES: ReadonlySet<string> = new Set(["ls", "glob", "grep"]);
/** Each names every file it opens in `path`. A patch is not here: it names its files inside its own text. */
const FILE_TOOLS: ReadonlySet<string> = new Set(["fs.read", "fs.write", "fs.edit", ...SEARCHES]);
/**
 * Whether a chat in a copy may use this tool: one of these six, or one that opens no file (src/governor/agentReach.ts).
 * Commands, jobs, helpers, Git, other agents, tool programs, skills and other folders stay out, because each of them leads
 * to files that are not in the copy. So does the search for tools: nothing is left that it could find. A new tool stays out
 * until somebody looked at it and put it on one of the two lists.
 */
export const worksInCopy = (toolName: string): boolean => FILE_TOOLS.has(toolName) || (toolName !== "tool_search" && WITHOUT_FILES.has(toolName));
/** All of them, for the list of tools that the AI gets. */
export const copyTools = (): ReadonlySet<string> => new Set([...FILE_TOOLS, ...WITHOUT_FILES].filter(worksInCopy));

/** How a record names this step. No path stands there: a record of it also goes where the call itself does not. */
const placed = (name: string): ArgumentCoercion => ({ field: "path", from: "folder", to: `copy ${name}` });
/** The name of the copy in a record of what AMC did with the arguments of a call. */
export function copyNamed(coercions: readonly unknown[]): string | undefined {
  const named = coercions.map((one) => {
    const { field, from, to } = Object(one) as Record<string, unknown>;
    return field === "path" && from === "folder" && typeof to === "string" && to.startsWith("copy ") ? to.slice(5) : "";
  });
  return named.find(isCopyName);
}

/** The arguments as they count in this copy, or null when they already do. A path that names the copy itself stays: answers of tools name files like that. */
export function inCopy(name: string, toolName: string, args: Readonly<Record<string, unknown>>): { readonly arguments: Record<string, unknown>; readonly coercions: readonly ArgumentCoercion[] } | null {
  const path = args.path ?? (SEARCHES.has(toolName) ? "." : undefined), top = copyPlace(name);
  // Something else than words is refused by the form of the tool, and a whole path by the guard where it leads out.
  if (!FILE_TOOLS.has(toolName) || typeof path !== "string" || isAbsolute(path) || path === top || path.startsWith(`${top}/`)) return null;
  return { arguments: { ...args, path: posix.join(top, path) }, coercions: [placed(name)] };
}

/** Why a chat in this copy does not make this call, or null. A path is followed to where it really leads. */
export function copyRefusal(workspace: string, name: string, toolName: string, args: Readonly<Record<string, unknown>>): string | null {
  if (!worksInCopy(toolName)) return `This chat works in a copy of the folder, and ${toolName} is not one of its tools.`;
  if (!FILE_TOOLS.has(toolName)) return null;
  const named = checkedArgumentStrings(args, PATH_ARGUMENTS);
  if (!Array.isArray(named) || argumentStrings(args, ["path"]).length === 0) return "This chat works in a copy of the folder. Name a path in it.";
  try {
    const top = insideWorkspaceNoLinks(workspace, copyPlace(name)).full;
    if (!existsSync(join(top, ".git"))) return "The copy that this chat worked in is gone. Start a new chat.";
    for (const path of named) insideWorkspace(workspace, path, top);
    return null;
  } catch { return "This chat works in a copy of the folder and opens no file outside of it. Name files from the top of the project, for example README.md."; }
}

/**
 * Where a listing or a search looks: `folder` is the top it starts to count from. In a chat that works in a copy this is the
 * top of the copy. So names, patterns, what Git leaves out and what the signed list allows all begin there.
 */
export function lookIn(workspace: string, path: string, copy: string | undefined): { readonly folder: string; readonly full: string; readonly rel: string } {
  if (copy === undefined) return { folder: workspace, ...insideWorkspace(workspace, path) };
  const folder = insideWorkspaceNoLinks(workspace, copyPlace(copy)).full, { full } = insideWorkspace(workspace, path, folder);
  return { folder, full, rel: relative(folder, full) };
}

/** For every chat. `rows`: the signed record of the chat, which is read once. It says in which copy the chat works, if in any. */
export function copyGuard(workspace: string, folderCopy: string | undefined, rows: () => readonly EvidenceEvent[]): ToolGuard {
  let recorded: { readonly name: string | undefined } | undefined;
  return (execution) => {
    recorded ??= { name: copyOfRows(rows()) };
    if (recorded.name !== folderCopy) return "This chat works in a copy of the folder, and the program that opened it does not know that copy. Open the chat in AMC again.";
    return folderCopy === undefined ? undefined : copyRefusal(workspace, folderCopy, execution.name, execution.arguments) ?? undefined;
  };
}

const COPY_CONTEXT = "context:folder-copy";
/** What the AI is told. The name of this part also stands in the pinned set-up of a chat in the terminal, so a run that leaves it out cannot go on with the chat. */
export const copyContext = (folderCopy: string | undefined): ContextPlugin[] => folderCopy === undefined ? [] : [{ name: COPY_CONTEXT, order: 95, collect: async () =>
  `You work in a copy of the project folder, named ${folderCopy}, on the Git branch amc/${folderCopy}. It began from the last commit, and the person takes your result over later. `
  + `Name files from the top of the project, for example README.md. AMC puts them into the copy. A result may name the whole place, ${copyPlace(folderCopy)}/README.md. That is the same file, and the person knows it as README.md. `
  + "You can read, write, list and search files there. You cannot run commands in this chat, so say what still has to be run or tested." }];
