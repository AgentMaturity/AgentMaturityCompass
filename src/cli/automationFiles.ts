import { existsSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { FILE_NAMES } from "../setup/nativeChatFiles.js";
import { attachAllowedFiles, type AttachedPrompt } from "../setup/nativeChatInput.js";
import { AskRefusal } from "./ask/askWords.js";

/** What Git and the attachment checks call a file after a move. A trailing slash asks for the names inside a folder. */
export function fileAsTyped(typedIn: string, workspace: string, name: string): string {
  if (!name || /^[\\/]{2}/.test(name)) return name;
  const path = relative(workspace, resolve(typedIn, name)).split(sep).join("/") || ".";
  return (path === "-" ? "./-" : path) + (name.endsWith("/") ? "/" : "");
}

/** Only the attachment reader needs the names from the new folder. The person's question stays as written. */
export async function attachAsTyped(typedIn: string, workspace: string, text: string, named: readonly string[] | undefined, agentId: string): Promise<AttachedPrompt> {
  if (typedIn === workspace) return attachAllowedFiles(workspace, workspace, text, named, undefined, agentId);
  const file = (name: string): string => fileAsTyped(typedIn, workspace, name);
  const mentions = [...text.matchAll(FILE_NAMES)].map(match => {
    const name = match[1] ?? match[2]!.replace(/[.,;:!?)]+$/, "");
    if (!name || (!/[./:\\]/.test(name) && !existsSync(resolve(typedIn, name)))) return "";
    const path = file(name);
    // A quote or a new line in a folder name must never introduce a second attachment.
    if (/["\n]/.test(path)) throw new AskRefusal("This name does not fit after @. Name the file with --file instead.");
    return `@"${path}"`;
  }).join(" ");
  const attached = await attachAllowedFiles(workspace, workspace, mentions, named?.map(file), undefined, agentId);
  return { ...attached, prompt: text + attached.prompt.slice(mentions.length) };
}
