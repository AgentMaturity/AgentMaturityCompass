/**
 * A chat that works in a copy of the folder. src/toolhub/folderCopy.ts makes the copies, and src/tools/chatCopy.ts keeps the
 * tools of the chat inside. Here stands which chat can work like that. It is said before anything is written down or started,
 * and again before each message, because a person can take the copy away in between.
 */
import { NATIVE_TASK_COPY_ENV } from "../acp/acpRuntimeContracts.js";
import { readAgentRules } from "../governor/agentRules.js";
import { lifecycleView } from "../lifecycle/governanceLifecycle.js";
import { worksInCopy } from "../tools/chatCopy.js";
import { copyStands } from "../toolhub/folderCopy.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";
import { ordinaryWorkspace } from "./regulatedWorkspace.js";

/** Why no chat of this agent works in a copy of this folder, or null. */
export function whyNotInCopy(workspace: string, agentId: string): string | null {
  const own = readAgentRules(workspace, agentId);
  if (!ordinaryWorkspace(workspace)) return "This folder has strict rules, so every chat works in the folder itself.";
  if (lifecycleView(workspace, agentId).boundManifest !== null) return "Somebody approved this agent with exactly its tools, and a chat in a copy has fewer of them.";
  if (own.state === "refused") return own.reason;
  return own.state === "signed" && own.rules.folder !== null ? "This agent may use files in one folder only, so it cannot work in a copy." : null;
}

/** Why this chat cannot work in this copy, before anything is written down or started. */
export function assertFolderCopy(workspace: string, chat: Pick<NativeTaskDescriptor, "agentId" | "tools"> & { readonly folderCopy?: string | undefined; readonly detached?: true | undefined;
  readonly validation?: unknown; readonly mcp?: unknown }, example = false): void {
  if (chat.folderCopy === undefined) return;
  const refuse = (message: string): never => { throw new NativeTaskServiceError("COPY_REFUSED", 409, message); };
  if (chat.tools !== "workspace" || example) refuse("A copy needs a folder. Choose one at the message box.");
  if (chat.detached) refuse("Work in the background goes on in the folder itself, not in a copy.");
  if (chat.mcp) refuse("A chat in a copy uses no tool programs. Start it without them.");
  if (chat.validation) refuse("The checks of this chat run in the folder itself and not in a copy. Start it without them.");
  const why = whyNotInCopy(workspace, chat.agentId);
  if (why !== null) refuse(why);
  if (!copyStands(workspace, chat.folderCopy)) refuse("The copy that this chat works in is gone. Start a new chat.");
}

/** What the page reads about the copy of a chat. A person can take the copy away, and then the chat does not go on. */
export const copyView = (workspace: string, folderCopy: string | undefined): { readonly folderCopy?: string; readonly copyGone?: true } =>
  folderCopy === undefined ? {} : { folderCopy, ...(copyStands(workspace, folderCopy) ? {} : { copyGone: true }) };

/** The tools that a new chat pins: in a copy only those that stay inside it. */
export function namesInCopy(folderCopy: string | undefined, names: string[]): string[] {
  const inside = folderCopy === undefined ? names : names.filter(worksInCopy);
  if (names.length > 0 && inside.length === 0) throw new NativeTaskServiceError("COPY_REFUSED", 409, "None of these tools works in a copy. Choose others, or work in the folder itself.");
  return inside;
}

/** What the program is told. It takes this out of its environment before anything runs (src/acp/acpCli.ts). */
export const copyEnvironment = (folderCopy: string | undefined): NodeJS.ProcessEnv => folderCopy === undefined ? {} : { [NATIVE_TASK_COPY_ENV]: folderCopy };
