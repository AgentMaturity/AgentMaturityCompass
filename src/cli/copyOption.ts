/**
 * `--copy <name>`: the chat works in a copy of the folder (src/toolhub/folderCopy.ts), so it changes no file of the folder
 * itself. A chat that goes on, and a new one that begins with its words, stays where its signed record says. That record is
 * read here, so a run that leaves `--copy` out goes on in the copy all the same.
 */
import { copyOfRows } from "../session/chatCopyRow.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import { escapeTerminalControls } from "../tools/builtin/askUserTool.js";
import { copyStands } from "../toolhub/folderCopy.js";

export const IN_COPY = "This chat works in a copy of the folder. Take its changes over first with /worktree take, then do this in a chat of the folder itself.";
export const COPY_GONE = "The copy that this chat worked in is gone. Start a new chat.";
export const COPY_HELP = "work in this copy of the folder and run no commands; /worktree in amc chat makes one";

/** The copy that the chat with this id works in. Without a record that AMC can read, the tools of the chat refuse later (src/tools/chatCopy.ts). */
export function copyOfChat(workspace: string, sessionId: string): string | undefined {
  try { return copyOfRows(readNativeSessionEvents(workspace, sessionId)); } catch { return undefined; }
}

/** Where a chat that goes on works, when that is a copy. Throws when somebody took the copy away. */
export function copyToGoOnIn(workspace: string, sessionId: string): string | undefined {
  const name = copyOfChat(workspace, sessionId);
  if (name !== undefined && !copyStands(workspace, name)) throw new Error(COPY_GONE);
  return name;
}

/** Refuses a step that works in the folder itself, for a chat in a copy. */
export function assertNotInCopy(workspace: string, sessionId: string | null): void {
  if (sessionId !== null && copyOfChat(workspace, sessionId) !== undefined) throw new Error(IN_COPY);
}

/** The copy that this run works in, if in any, or the sentence why it cannot. `from`: the chat that goes on, or the one that a new chat begins from. */
export function copyForRun(workspace: string, asked: string | undefined, run: {
  readonly from: string | undefined; readonly toolMode: string; /** Helpers, checks and programs, which would work in the folder itself. */ readonly beside: boolean;
}): { readonly name?: string } | { readonly refused: string } {
  const recorded = run.from === undefined ? undefined : copyOfChat(workspace, run.from), name = asked ?? recorded;
  if (run.from !== undefined && name !== recorded) return { refused: recorded === undefined
    ? "This chat works in the folder itself. Start a new chat for work in a copy." : escapeTerminalControls(`This chat works in "${recorded}", a copy of this folder. Leave --copy out.`) };
  if (name === undefined || (asked === undefined && run.toolMode !== "workspace")) return {};
  if (run.toolMode !== "workspace") return { refused: "--copy is for a chat that works with files; add --tools workspace." };
  if (run.beside) return { refused: "A chat in a copy works only there. Leave out --delegate, --goal-rounds, --workflow-plan, --mcp-config, --validate and --tool-mode code." };
  if (copyStands(workspace, name)) return { name };
  return { refused: recorded === undefined ? escapeTerminalControls(`This folder has no copy with the name "${name}".`) : COPY_GONE };
}
