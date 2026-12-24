/**
 * Which web sites agents may open. A site counts with exactly this name over https (originPolicy.ts), and with no name
 * nothing opens. So no list says "never": a site that does not stand here stays closed.
 */
import { isIP } from "node:net";
import { isNonPublicAddress } from "../enforce/egressAllowlist.js";
import { networkToolRefused } from "../residency/checkEgress.js";
import { originForEntry } from "../tools/builtin/nativeToolBreadth/originPolicy.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { ListRefusal, type ListEdit } from "./listChange.js";
import { byName } from "./ruleWords.js";
import { closedByCompany, COMPANY_CLOSED, lineFor, earlierLists } from "./toolSwitch.js";

export const WEB_TOOLS = { pages: "web_fetch", search: "web_search" } as const;
export interface SiteEdit { readonly name: string; readonly on: boolean; readonly for: keyof typeof WEB_TOOLS }
export interface SitesView {
  /** The sites whose pages may be opened. */
  readonly pages: readonly string[];
  /** The services that may be searched. */
  readonly search: readonly string[];
  /** What programs may reach through ToolHub: there a name also opens every name below it. */
  readonly broad: readonly string[];
}

const no = (message: string): ListRefusal => new ListRefusal("NOT_POSSIBLE", message);
const ONLY_NAME = "Write only the name of the site, for example docs.python.org.";
const INSIDE = "AMC does not open addresses inside your own network.";
/** Names that only a house or a company network knows. A public name that leads inside is refused at the call itself. */
const INSIDE_NAME = /(?:^|\.)(?:localhost|localdomain|local|internal|intranet|lan|home|corp|private|home\.arpa)$/;

/** The name as the signed list holds it. No refusal repeats what somebody typed: an address can hold a password. */
export function siteName(text: string): string {
  const typed = text.trim();
  if (typed === "") throw no(ONLY_NAME);
  if (typed.includes("*")) throw no("Write each name by itself. A name opens only this site and no site below it.");
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`); } catch { throw no(ONLY_NAME); }
  if (url.username !== "" || url.password !== "") throw no("Leave out the name and the password in this address.");
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "");
  if (isIP(host) !== 0) throw no(isNonPublicAddress(host) ? INSIDE : "Write the name of the site, not its number.");
  if (INSIDE_NAME.test(host) || (host !== "" && !host.includes("."))) throw no(INSIDE);
  if (/\s/.test(typed) || url.protocol !== "https:" || url.port !== "" || url.pathname !== "/" || url.search !== "" || url.hash !== "" || originForEntry(host) === null) throw no(ONLY_NAME);
  return host;
}

export const editSite = (workspace: string, { name, on, for: use }: SiteEdit): ListEdit => (document, now) => {
  const tool = WEB_TOOLS[use], index = now.tools.allowedTools.findIndex((one) => one.name === tool), here = now.tools.allowedTools[index];
  const list = ["tools", "allowedTools"], entries = here?.allow?.hostAllowlist ?? [], entry = on ? siteName(name) : name.trim();
  const withLine = (line: ToolDefinition | null): ToolsConfig => ({ tools: { ...now.tools, allowedTools: here === undefined ? [...now.tools.allowedTools, line!]
    : now.tools.allowedTools.flatMap((one) => one !== here ? [one] : line === null ? [] : [line]) } });
  if (on === entries.includes(entry)) throw new ListRefusal("NOTHING_TO_CHANGE", on ? "This site is on the list already." : "This site is not on the list.");
  if (on && networkToolRefused(workspace, `https://${entry}/`)) throw no("The rules about where data may go do not allow this site.");
  const next = on ? [...entries, entry] : entries.filter((one) => one !== entry);
  // Without a site this tool can do nothing, so its line goes with the last one.
  if (next.length === 0) { document.deleteIn([...list, index]); return withLine(null); }
  if (here !== undefined) { document.setIn([...list, index, "allow", "hostAllowlist"], next); return withLine({ ...here, allow: { ...here.allow, hostAllowlist: next } }); }
  // It comes back with its last limits, and with this site alone.
  const last = lineFor(tool, now, earlierLists(workspace)), had = typeof last === "string" ? null : last.tool;
  const line: ToolDefinition = { ...had, name: tool, actionClass: "NETWORK_EXTERNAL", allow: { ...had?.allow, hostAllowlist: next } };
  if (last === COMPANY_CLOSED || closedByCompany(line)) throw no(COMPANY_CLOSED);
  document.addIn(list, document.createNode(JSON.parse(JSON.stringify(line))));
  return withLine(line);
};

export function sitesView(list: ToolsConfig): SitesView {
  const of = (name: string): readonly string[] => byName(list).get(name)?.allow?.hostAllowlist ?? [];
  return { pages: of(WEB_TOOLS.pages), search: of(WEB_TOOLS.search), broad: of("http.fetch") };
}
