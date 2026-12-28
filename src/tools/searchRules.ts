/** What counts for every search of an agent, whoever finds the pages: a server (webSearchService.ts) or an AI company (companySearch.ts). */
import { canonicalHost } from "../enforce/egressAllowlist.js";
import { readAis } from "../llm/workspaceAis.js";
import { siteAbove, siteName } from "../utils/siteName.js";

export const SERVICE_CHANGED = "an owner changed the search service of this workspace. Start again to search.";

/** The sites that an owner closed, as they are now. Throws `AisUnreadable`. */
export const closedSites = (workspace: string): readonly string[] => readAis(workspace).file.ais.search.never.map(site => siteName(site) ?? site);

/** The address of a result as AMC reads it, or null: no web page, or on a site that an owner closed. */
export function openAddress(url: string, closed: readonly string[]): string | null {
  if (!URL.canParse(url)) return null;
  const { protocol, hostname, href } = new URL(url);
  return /^https?:$/.test(protocol) && siteAbove(canonicalHost(hostname), closed) === undefined ? href : null;
}
