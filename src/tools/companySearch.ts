/**
 * Web search by Claude or OpenAI for every AI that uses tools: an owner chooses the company on the page Connections, and its
 * saved key pays (docs/STUDIO.md). That alone opens nothing: the signed tool rules must name the same company for
 * `web_search`, and each search is a step of the agent, with the rules, the question and the record of every step. The
 * search tool checks the address, writes its row and counts before a word goes out. This file looks up the key for each
 * search and hands it to nobody. What the company writes in a refusal is never passed on: it can repeat the request.
 */
import { evaluateBudgetStatus } from "../budgets/budgets.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { keyStoreWords } from "../credentials/credentialsVault.js";
import type { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { AI_COMPANIES, companyKeyName } from "../llm/aiCompanies.js";
import { assertRulesHere, notAllowed } from "../llm/companyKeys.js";
import { askCompany, BrokenKeyError } from "../llm/companyRequest.js";
import { readSearch, SEARCH_AT_MOST_USD, searchQuestion, searchWay, type SearchAnswer } from "../llm/web/searchQuestion.js";
import { agentKeyName, hostOf, ownPlace, readAis, searchCompany, searchPlace, type SearchCompany } from "../llm/workspaceAis.js";
import { assertManagedDirectModel } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { noWayOut } from "../net/networkFailure.js";
import { personOfChat } from "../sandbox/commitName.js";
import { assertMonthHas } from "../studio/personMonth.js";
import { ordinaryWorkspace } from "../studio/regulatedWorkspace.js";
import { connectFailureCode } from "../utils/connectFailure.js";
import { readBoundedResponseText } from "../utils/readBoundedResponseText.js";
import { NativeToolRefusal } from "./builtin/nativeToolBreadth/originPolicy.js";
import type { WebSearchProvider, WebSearchProviderRequest } from "./builtin/webSearchTool.js";
import { closedSites, openAddress, SERVICE_CHANGED } from "./searchRules.js";

/** Opens the key store of the program that runs the agent. Each search opens it anew, so a key that was saved or taken away counts at once. */
export type KeyStore = () => Pick<LocalCredentialsService, "resolve" | "locked">;
const WAIT_MS = 60_000, NOTHING = "Nothing was sent.";
const no = (words: string): NativeToolRefusal => new NativeToolRefusal("web_search", words);
const makerOf = (company: SearchCompany): string => AI_COMPANIES.find(({ id }) => id === company)!.name;

/** The company that searches for the agents here, or null: a server does, or nothing. */
export function chosenCompany(workspace: string): SearchCompany | null {
  try { return searchCompany(readAis(workspace).file.ais.search.service); } catch { return null; }
}

/** Why this company searches for no agent here, whatever the tool rules say, or null. Throws `AisUnreadable`. */
export function companyProblem(workspace: string, company: SearchCompany): string | null {
  const { name, model, path } = searchWay(company);
  if (!ordinaryWorkspace(workspace)) return `This is a regulated project, and its rules do not name a search by ${name}.`;
  const own = ownPlace(workspace, company);
  if (own !== null) return `Questions for ${name} go to ${hostOf(own)} in this workspace, and AMC cannot search there yet.`;
  try { assertRulesHere(workspace, name); assertManagedDirectModel(loadManagedState(), { providerId: company, model, url: `${searchPlace(company)}${path}` }); }
  catch (error) { return notAllowed(error, name)?.words ?? (error as Error).message; }
  return null;
}

/** Throws where a rule, a limit or the key says no. Nothing was sent then. */
function assertMaySearch(workspace: string, agentId: string, company: SearchCompany): void {
  const problem = companyProblem(workspace, company), { name } = searchWay(company);
  if (problem !== null) throw no(problem);
  const limits = evaluateBudgetStatus(workspace, agentId);
  if (!limits.budgetConfigValid) throw no(`AMC cannot check the limits of this folder. Type amc budgets verify in the terminal. ${NOTHING}`);
  if (limits.nativeAdmissionPolicy.costLimit !== "disabled") throw no(`The limits here count dollars, and AMC cannot count a search by ${name} toward them yet. ${NOTHING}`);
  if (!limits.ok) throw no(`The limits of this folder are reached for now. ${NOTHING}`);
  try { assertMonthHas(workspace, personOfChat(workspace), company, SEARCH_AT_MOST_USD); } catch (error) { throw no((error as Error).message); }
}

/** The key that counts for this agent: its own one, and never the usual one in its place. */
function keyFor(workspace: string, agentId: string, company: SearchCompany, keys: KeyStore): string {
  let own: string | null, key: string | null, locked: string | undefined;
  try { own = agentKeyName(workspace, company, agentId); } catch (error) { throw no((error as Error).message); }
  try { const store = keys(); key = store.resolve(credentialRef(own ?? companyKeyName(company))); locked = store.locked?.words; } catch (error) { throw no(keyStoreWords(error)); }
  if (key === null) throw no(locked ?? (own === null ? `No key from ${makerOf(company)} is saved here. An owner pastes one on the page Connections. ${NOTHING}`
    : `The key ${own} of this agent is not saved. An owner saves it in the terminal: amc credentials set ${own}`));
  if (!/^[!-~]+$/.test(key)) throw no(new BrokenKeyError().message);
  return key;
}

/** What an answer without results means for the person. */
function refusalOf(company: SearchCompany, status: number, says: string): string {
  const { name } = searchWay(company), maker = makerOf(company);
  if (status === 401) return `${maker} did not accept the key for this search. An owner looks at it on the page Connections.`;
  if (/insufficient_quota|billing|credit balance/i.test(says)) return `The ${maker} account has no money left for a search. Add some there, then try again.`;
  if (status === 400 && /web.?search/i.test(says)) return `${maker} did not allow a search for this account. Its administrator can switch web search on there.`;
  if (status === 403) return `${maker} does not let this key search. Look at it in the ${maker} account.`;
  if (status === 404) return `${maker} no longer offers the AI that AMC searches with. A newer AMC may know another one.`;
  if (status === 429) return `${maker} has too many requests from this account right now. Wait a minute, then try again.`;
  return `${name} could not search just now (its answer was ${status}). Try again in a few minutes.`;
}

interface Asked { readonly status: number; readonly body: string; readonly usd: number | null; readonly found: SearchAnswer | null; /** In words, when nothing came back. */ readonly problem: string | null }

async function send(workspace: string, company: SearchCompany, url: string, question: { readonly headers: Readonly<Record<string, string>>; readonly body: string }, key: string,
  maxBytes: number, stopped: AbortSignal | undefined): Promise<Asked> {
  const { name } = searchWay(company), maker = makerOf(company), limit = AbortSignal.timeout(WAIT_MS);
  try {
    const response = await askCompany(workspace, company, url, { method: "POST", signal: stopped ? AbortSignal.any([stopped, limit]) : limit, ...question });
    const { status, ok } = response, body = await readBoundedResponseText(response, maxBytes, { missing: "", overflow: "" });
    // A company takes nothing for a question that it refused.
    if (!ok) return { status, body, usd: 0, found: null, problem: refusalOf(company, status, body) };
    const found = readSearch(company, body, key);
    return { status, body, usd: found?.usd ?? null, found, problem: found === null ? `${name} answered in a form that AMC does not know. ${maker} may still charge for the search.` : null };
  } catch (error) {
    if (stopped?.aborted) throw new Error(`Somebody stopped this search. ${maker} may still charge for it.`);
    const rule = notAllowed(error, name)?.words ?? noWayOut(error), never = rule !== null || connectFailureCode(error) !== undefined;
    // The error's own text stays out: a network error can quote the request.
    return { status: 0, body: "", usd: never ? 0 : null, found: null, problem: rule ?? `No answer came from ${maker}. Check the internet connection. ${never ? NOTHING : `${maker} may still charge for the search.`}` };
  }
}

async function search(workspace: string, agentId: string, company: SearchCompany, keys: KeyStore, { query, limit, ask, signal }: WebSearchProviderRequest): Promise<readonly SearchAnswer["pages"][number][]> {
  const { name, path } = searchWay(company), url = `${searchPlace(company)}${path}`;
  // Work can go on for hours, so each search reads the signed file again.
  const { service, results } = readAis(workspace).file.ais.search, most = Math.min(limit, results);
  if (searchCompany(service) !== company) throw no(SERVICE_CHANGED);
  if (ask === undefined) throw no("only a step of an agent can search with a key.");
  assertMaySearch(workspace, agentId, company);
  const key = keyFor(workspace, agentId, company, keys);
  const { found, problem } = await ask(url, SEARCH_AT_MOST_USD, maxBytes => send(workspace, company, url, searchQuestion(company, key, query, most, closedSites(workspace)), key, maxBytes, signal));
  if (problem !== null || found === null) throw new Error(problem ?? "");
  if (found.why === "refused") throw new Error(`${name} does not search for these words because of its rules.`);
  if (found.why !== null) throw new Error(`${name} could not search for these words just now. Try again, or use other words.`);
  const closed = closedSites(workspace);
  return found.pages.flatMap(one => { const open = openAddress(one.url, closed); return open === null ? [] : [{ ...one, url: open }]; }).slice(0, most);
}

/** The search of the chosen company for one program that runs an agent, or undefined: an owner chose none. */
export function companySearch(workspace: string, agentId: string, keys: KeyStore): WebSearchProvider | undefined {
  const company = chosenCompany(workspace);
  return company === null ? undefined : { id: company, origin: searchPlace(company), search: request => search(workspace, agentId, company, keys, request) };
}
