/**
 * The search service of this workspace, for every AI that uses tools (docs/STUDIO.md). An owner names a SearXNG server in
 * the signed file `.amc/ais.yaml`; AMC comes with none. That alone opens nothing: the signed tool rules must name the same
 * site for `web_search`, and each search is a step of the agent, with the rules, the question and the record of every step.
 */
import { canonicalHost } from "../enforce/egressAllowlist.js";
import { readAis, searchOrigin } from "../llm/workspaceAis.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { isEgressRefusal } from "../residency/checkEgress.js";
import { siteAbove, siteName } from "../utils/siteName.js";
import { searxngSearchProvider } from "./builtin/webSearchProviders.js";
import type { WebSearchProvider } from "./builtin/webSearchTool.js";
import { governedGet } from "./builtin/nativeToolBreadth/governedFetch.js";
import { loadOriginPolicy, NativeToolRefusal } from "./builtin/nativeToolBreadth/originPolicy.js";

const TOOL = "web_search", READ = 100;

/** The address of a result as AMC reads it, or null: no web page, or on a site that an owner closed. */
function openAddress(url: string, closed: readonly string[]): string | null {
  if (!URL.canParse(url)) return null;
  const { protocol, hostname, href } = new URL(url);
  return /^https?:$/.test(protocol) && siteAbove(canonicalHost(hostname), closed) === undefined ? href : null;
}

/**
 * The service that an owner named, or null. Throws `AisUnreadable`. Work can go on for hours, so each search reads the
 * signed file again: a service that an owner took away gets no more words, and a site closed since then is left out.
 */
function workspaceSearch(workspace: string): WebSearchProvider | null {
  const { service, results, wait } = readAis(workspace).file.ais.search;
  if (service === "") return null;
  const provider = searxngSearchProvider(searchOrigin(service));
  return { ...provider, most: results, waitMs: wait * 1000, search: async request => {
    if (readAis(workspace).file.ais.search.service !== service) throw new NativeToolRefusal(TOOL, "an owner changed the search service of this workspace. Start again to search.");
    const found = await provider.search({ ...request, limit: READ }), now = readAis(workspace).file.ais.search;
    const closed = now.never.map(site => siteName(site) ?? site);
    return found.flatMap(one => { const url = openAddress(one.url, closed); return url === null ? [] : [{ ...one, url }]; }).slice(0, Math.min(request.limit, now.results));
  } };
}

/** The same for a program that runs an agent. A file that does not check out gives none, and the tool then refuses each call. */
export function searchForAgents(workspace: string): WebSearchProvider | undefined {
  try { return workspaceSearch(workspace) ?? undefined; } catch { return undefined; }
}

export interface SearchState {
  /** The address of the service, "" when nobody named one. */
  readonly address: string;
  /** Why no agent can search with it now, or "". */
  readonly problem: string;
}
export const NO_SERVICE = "No search service is set. An owner names one on the page Connections, under Web search.";
/** Whether the signed tool rules let agents use the service. */
export function searchState(workspace: string): SearchState {
  let address: string;
  try { address = workspaceSearch(workspace)?.origin ?? ""; } catch (error) { return { address: "", problem: error instanceof Error ? error.message : "" }; }
  if (address === "") return { address, problem: NO_SERVICE };
  const { protocol, hostname, port } = new URL(address);
  const where = protocol === "https:" && port === "" ? `An owner adds ${hostname} on the page What an AI may do, under Which sites, as a site to search with (Pro).`
    : `An owner adds ${address} and ${hostname} under web_search in .amc/tools.yaml, and signs it with: amc tools sign`;
  try { if (loadOriginPolicy(workspace, TOOL).origins.has(address)) return { address, problem: "" }; } catch { /* the sentence below says what to do */ }
  return { address, problem: `The signed rules do not let agents search with this service yet. ${where}` };
}

/** One search for the word "AMC", for an owner who wants to know if the service answers. */
export async function testSearch(workspace: string, { agentId, person }: { readonly agentId: string; readonly person: string }): Promise<{ readonly ok: boolean; readonly words: string }> {
  const { address, problem } = searchState(workspace), service = searchForAgents(workspace);
  if (problem !== "" || service === undefined) return { ok: false, words: problem || NO_SERVICE };
  const policy = loadOriginPolicy(workspace, TOOL), { host } = new URL(address);
  if (policy.searchCredential !== undefined) return { ok: false, words: "This service needs a key that only an agent may use, so AMC cannot test it here. Ask an AI to search." };
  try {
    const found = await service.search({ query: "AMC", limit: 1, get: async url => {
      const { status, contentType, body } = await governedGet({ tool: TOOL, url, policy, maxBytes: policy.maxBytes, workspace, agentId, ...(service.waitMs === undefined ? {} : { timeoutMs: service.waitMs }),
        recordEgress: ({ host: asked, port, decision, reason }) => { appendOpsAuditEvent({ workspace, auditType: "SEARCH_TESTED", subjectId: asked, payload: { person, agentId, host: asked, port, decision, reason } }); } });
      return { status, contentType, body: body.toString("utf8") };
    } });
    return { ok: true, words: found.length > 0 ? `${host} answers. AMC can search with it.` : `${host} answers, but it found nothing for “AMC”. Look at the engines that it uses.` };
  } catch (error) { return { ok: false, words: whyNot(error, host) }; }
}

/** What went wrong, in words of AMC. What the service itself wrote is never passed on. */
function whyNot(error: unknown, host: string): string {
  if (error instanceof NativeToolRefusal && error.kind === "inside") return `${host} leads into an own network. Then the signed rules must name its number, like http://10.0.0.12:8080.`;
  if (error instanceof NativeToolRefusal && error.kind === "way") return error.reason;
  if ((error instanceof NativeToolRefusal && error.kind !== "unknown") || isEgressRefusal(error)) return `AMC may not ask ${host}. Look at the rules of this workspace about where data may go.`;
  const said = error instanceof Error ? error.message : "";
  if (/HTTP 403/.test(said)) return `${host} refuses. Many of these servers give no results to programs. Its owner allows it under search.formats: json.`;
  if (/^searxng answered/.test(said)) return `${host} answers, but not like a SearXNG server. Its owner allows it under search.formats: json.`;
  return `AMC could not reach ${host}. Check the address, and whether the server runs.`;
}
