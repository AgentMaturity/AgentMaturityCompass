/** The moment when an AI needs a command in a folder without commands, or a web page of a site that is closed: `ask_user` takes that too, and a person decides. */
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import type { Need } from "../tools/builtin/askUserTool.js";

function signedList(workspace: string): ToolsConfig | null {
  try {
    const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
    return signatureValid ? config : null;
  } catch { return null; }
}

/** Whether the signed list of this folder has no line for commands. In doubt it says no, and the AI cannot ask for one. */
export function commandsOff(workspace: string): boolean {
  const list = signedList(workspace);
  return list !== null && !list.tools.allowedTools.some(({ name }) => name === "bash");
}

/** What an AI may name here instead of a question. The folder is one outside this one, for reading (./openFolders.ts). In a copy of the folder no command runs and no other folder opens (src/tools/chatCopy.ts). */
export const needsHere = (workspace: string, folderCopy?: string): readonly Need[] => folderCopy !== undefined ? ["page"] : [...(commandsOff(workspace) ? ["command"] as const : []), "page", "folder"];

/** Why nobody can switch commands on here, for the AI, or null. */
async function commandsStay(workspace: string): Promise<string | null> {
  const [{ commandsRefusal }, { planFixesList }] = await Promise.all([import("./commandsOn.js"), import("./listChange.js")]);
  return commandsRefusal(workspace) ?? (planFixesList(workspace) ? "A signed plan fixes the tools of this folder." : null);
}

/** Whether the signed list lets agents open pages of this site. */
const siteOpen = (list: ToolsConfig | null, site: string): boolean => list?.tools.allowedTools.find(({ name }) => name === "web_fetch")?.allow?.hostAllowlist?.includes(site) === true;

/** Why nobody can open this page here, for the AI, or null. */
async function pageStays(workspace: string, page: string, hasTool: boolean): Promise<string | null> {
  const [{ siteName }, { planFixesList, ListRefusal }, { networkToolRefused }] = await Promise.all([import("./siteRules.js"), import("./listChange.js"), import("../residency/checkEgress.js")]);
  let site: string;
  try { const url = new URL(page); if (url.username !== "" || url.password !== "") return "Leave the name and the password out of the address."; site = siteName(url.origin); }
  catch (error) { return error instanceof ListRefusal ? error.message : "AMC opens only a whole address that begins with https://."; }
  const list = signedList(workspace);
  // The folder has pages and this chat does not: a plan or a set-up can have kept them from it, so a copy may not get them either.
  if (!hasTool && list?.tools.allowedTools.some(({ name }) => name === "web_fetch") === true) return "This chat began without web pages. The person can start a new chat for them.";
  if (siteOpen(list, site)) return "This site is open already. Call web_fetch with this address.";
  if (networkToolRefused(workspace, page)) return "The rules about where data may go do not allow this site.";
  return planFixesList(workspace) ? "A signed plan fixes the tools of this folder." : null;
}

/** Why the thing that the AI needs stays closed, or null. `hasTool`: this chat has web_fetch. */
export const staysClosed = async (workspace: string, { command, page }: { readonly command?: string; readonly page?: string }, hasTool: boolean): Promise<string | null> =>
  command !== undefined ? await commandsStay(workspace) : page !== undefined ? await pageStays(workspace, page, hasTool) : null;
