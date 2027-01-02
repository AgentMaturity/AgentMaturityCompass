/**
 * How often and on which sites the web search of one chat looks (docs/STUDIO.md). A person chooses for the chat, and the
 * signed record of the chat holds it. An owner's highest number and closed sites stand in `.amc/ais.yaml` and always count,
 * so a program takes them anew at every start and an old chat goes on with the stricter ones.
 *
 * The companies take one list for each request: the only sites, or the closed ones. They search every name below a site too.
 */
import type { SettingValue } from "../../settings/settingTypes.js";
import { siteAbove, siteName } from "../../utils/siteName.js";
import { AisRefused, readAis } from "../workspaceAis.js";
import { SEARCH_LIMIT, webRulesSchema, type WebRules } from "./webLimits.js";

const names = (value: SettingValue | undefined): string[] => (Array.isArray(value) ? value as readonly string[] : []).map(typed => {
  const name = siteName(typed);
  if (name === null) throw new AisRefused("Write only the name of the site, like example.org.");
  return name;
});

/** Null: the usual search, with nothing to say about it. Throws in words, also when the signed file does not check out. */
export function webRulesFor(workspace: string, chosen: Readonly<Record<string, SettingValue>> = {}): WebRules | null {
  const { most, never } = readAis(workspace).file.ais.search, wanted = chosen["web.searches"];
  const searches = Math.min(typeof wanted === "number" ? wanted : SEARCH_LIMIT, most), byOwner = names(never);
  const closed = [...new Set([...byOwner, ...names(chosen["web.never-sites"])])], asked = names(chosen["web.only-sites"]);
  const only = [...new Set(asked)].filter(site => siteAbove(site, closed) === undefined);
  if (asked.length > 0 && only.length === 0)
    throw new AisRefused("Every site on your list is closed, by the workspace or by your own list, so nothing can be searched.");
  // "Only example.org" would reach a closed site below it, and one request cannot say both.
  const below = closed.find(site => siteAbove(site, only) !== undefined);
  if (below !== undefined)
    throw new AisRefused(`${byOwner.includes(below) ? "The workspace closes" : "You closed"} ${below}, and a search on ${siteAbove(below, only)} would reach it. Name the exact sites you want, like www.${siteAbove(below, only)}.`);
  if (searches === SEARCH_LIMIT && closed.length === 0 && only.length === 0) return null;
  return webRulesSchema.parse({ searches, ...(only.length > 0 ? { only } : closed.length > 0 ? { never: closed } : {}) });
}
