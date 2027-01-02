import { planTools } from "../a4/planTools.js";
import { readAgentRules, refusalOf, questionOf } from "../governor/agentRules.js";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { compiledApprovalClasses, compiledPolicyDenial } from "../tools/guards/compiledPolicyGuard.js";
import { managedApprovalRequirement, managedFloorDenial } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { killSwitchDenial } from "../runtime/killSwitch.js";
import { actionPolicyOutcomes, actionPolicyState } from "../tools/guards/actionPolicyGuard.js";
import { kindOutcomes, rulesInForce } from "../governor/yesOutcomes.js";
import { NO_SERVICE, searchState } from "../tools/webSearchService.js";
import { searchWay } from "../llm/web/searchQuestion.js";
import { webRulesFor } from "../llm/web/webRequestRules.js";
import { AIS_BROKEN, AisRefused, AisUnreadable, ownPlace, readAis, type SearchCompany } from "../llm/workspaceAis.js";
import type { SettingValue } from "../settings/settingTypes.js";
import { ordinaryWorkspace } from "./regulatedWorkspace.js";
import { NativeTaskServiceError, type NativeTaskActor, type NativeTaskConfiguration } from "./nativeTaskTypes.js";

export type WebOption = { available: boolean; message: string; cost?: string; most?: number; closed?: number;
  /** The search service of the workspace finds the pages, as a step of a chat with this one tool. False or missing: the AI company does. */
  service?: true };
const unchecked = "AMC could not check the rules here, so web search is off.";
const account = "Sign in to an account before using the web.";
const unsupported = "This AI cannot look things up from AMC yet.";

export function webCompany(id: string): "Anthropic" | "OpenAI" | null {
  return id === "anthropic" ? "Anthropic" : id === "openai-responses" ? "OpenAI" : null;
}

/** The search is a service of the company itself. A server of the firm may not have it, and AMC cannot tell. */
export const webAtOwnAddress = (id: string): string =>
  `Questions for ${webCompany(id) ?? "this company"} go to another address in this workspace. AMC does not know if a web search works there, so the web stays off.`;

/** Address and key come from one file. A file that does not check out closes the web too. */
function atOwnAddress(workspace: string, id: string): string | null {
  try { return webCompany(id) !== null && ownPlace(workspace, id) !== null ? webAtOwnAddress(id) : null; } catch (error) { return (error as Error).message; }
}

function unavailable(id: string): string {
  if (id === "gemini" || id === "gemini-audio")
    return "Gemini can search too. AMC does not use it yet because Google's rules do not let AMC keep the list of pages.";
  if (id === "openai") return "Choose OpenAI Responses to look things up with your key.";
  return unsupported;
}

/** A finished Setup that does not name this tool keeps the agent off the web, whatever search an owner adds later. */
const notInPlan = (workspace: string, agentId: string, name: string, what: string): string | null =>
  planTools(workspace, agentId)?.includes(name) === false ? `The Setup of this agent does not name ${what}. Its chats do without it.` : null;

/**
 * Why a chat may not use the web here, or null. The search runs at the AI company: nothing runs on this computer and no
 * file goes along. So in an ordinary workspace a person's own choice in the chat is enough, unless a stop, the
 * organisation or the agent's rules say no. A regulated project waits until its signed rules let network access run.
 */
export function webRefusal(workspace: string, agentId: string, name: "web_search" | "web_fetch" = "web_search"): string | null {
  try {
    const actionClass = "NETWORK_EXTERNAL", what = name === "web_fetch" ? "opening pages" : "web search";
    const own = readAgentRules(workspace, agentId), floor = loadManagedState();
    if (killSwitchDenial(workspace, { kind: "tool", agentId, actionClass })) return "Network access is stopped here. An owner can lift the stop.";
    if (refusalOf(own, actionClass) || questionOf(own, actionClass)) return "The rules of this agent keep it off the web. An owner can change them.";
    if (managedFloorDenial(floor, { name, definition: null, declaredClass: actionClass, requestedMode: "EXECUTE" })
      || managedApprovalRequirement(floor, name, null, actionClass)) return `Your organisation keeps ${what} off.`;
    if (actionPolicyState(workspace) === "untrusted") return unchecked;
    const outside = notInPlan(workspace, agentId, name, what);
    if (outside) return outside;
    if (ordinaryWorkspace(workspace)) return null;
    const plan = loadActiveCompiledPolicy(workspace);
    const planned = plan && (compiledApprovalClasses(plan).has(actionClass) || compiledPolicyDenial(plan, workspace, {
      token: name, callId: name, rootCallId: name, name, agentId, workspace, actionClass,
      requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: {}, parentToken: null
    }));
    return !planned && actionPolicyOutcomes(workspace, agentId, [actionClass])[0]?.outcome === "runs" ? null
      : `${what[0]!.toUpperCase()}${what.slice(1)} is off in this regulated project. An owner has to allow network access in the house rules.`;
  } catch { return unchecked; }
}

export function isSignedIn(actor: NativeTaskActor): boolean {
  return !actor.demo && !actor.thisComputer && /^session:(LOCAL_USER|WORKSPACE_ROUTER):\S+$/.test(actor.principalId);
}

export function requireWeb(workspace: string, actor: NativeTaskActor, request: { tools: string; provider: string; settings?: Readonly<Record<string, SettingValue>> }): void {
  if (request.tools !== "web") return;
  if (!isSignedIn(actor)) throw new NativeTaskServiceError("WEB_BLOCKED", 403, account);
  if (!webCompany(request.provider)) throw new NativeTaskServiceError("WEB_UNAVAILABLE", 400, unavailable(request.provider));
  const refused = atOwnAddress(workspace, request.provider) ?? webRefusal(workspace, actor.agentId);
  if (refused) throw new NativeTaskServiceError("WEB_BLOCKED", 403, refused);
  try { webRulesFor(workspace, request.settings); } catch (error) {
    throw new NativeTaskServiceError("WEB_SITES", 409, error instanceof AisRefused || error instanceof AisUnreadable ? error.message : AIS_BROKEN);
  }
}

type Providers = NativeTaskConfiguration["providers"];
/** The search service of the workspace, a server or an AI company, for an AI that cannot search itself. Each search is a step of the agent, so the signed rules for steps say who has to say yes. */
function throughService(workspace: string, agentId: string, scopeReady = true): WebOption {
  const { address, company, problem } = searchState(workspace), name = company === null ? "" : searchWay(company).name, no = (message: string): WebOption => ({ available: false, message });
  if (problem) return no(problem);
  if (!scopeReady) return no("AMC has no working rules here yet, so no agent can search. An owner sets them up on the page House rules.");
  const refused = webRefusal(workspace, agentId);
  if (refused) return no(refused);
  try {
    const [here] = kindOutcomes(rulesInForce(workspace, agentId), ["NETWORK_EXTERNAL"], "web_search"), needed = here?.peopleNeeded ?? 1;
    // For a company one press on Connections signs everything that is missing (src/rules/pagesOn.ts).
    const press = name && `An owner presses Use ${name} on the page Connections, under Web search.`;
    if (here?.afterYes === "simulated") return no(`A search is only tried out here, also after a yes. ${press || "An owner changes that on the page House rules, under What a yes can do."}`);
    if (here?.afterYes !== "runs") return no(here?.sentence ?? unchecked);
    if (here.outcome !== "runs" && here.peopleHere !== null && here.peopleHere < needed) return no(needed > 1
      ? `Each search needs a yes from ${needed} people, and ${here.peopleHere === 1 ? "only one person" : "nobody"} here may say it. ${press || "An owner who works alone makes the own yes enough on the page What an AI may do."}`
      : "Each search needs a yes, and nobody here may say it. An owner looks at the page House rules.");
    const who = name || `${new URL(address).host}, the search service of this workspace`;
    return { available: true, service: true, message: [`The AI looks things up with ${who}.`, here.outcome === "runs" ? ""
      : needed > 1 ? `Before each search ${needed} people have to say yes.` : "AMC asks before each search.", name && "A search costs about one cent, and the saved key pays."].filter(Boolean).join(" ") };
  } catch { return no(unchecked); }
}

/** The same, and a company searches only while its key is saved. */
export function searchOption(workspace: string, agentId: string, saved: (company: SearchCompany) => boolean, scopeReady?: boolean): WebOption {
  const option = throughService(workspace, agentId, scopeReady), company = option.available ? searchState(workspace).company : null;
  return company === null || saved(company) ? option
    : { available: false, message: `${searchWay(company).name} searches here, and AMC does not find its key. An owner pastes one on the page Connections.` };
}

export function webOptions(workspace: string, actor: NativeTaskActor, providers: Providers, scopeReady = false): Providers {
  const person = isSignedIn(actor);
  let outside: string | null;
  try { outside = notInPlan(workspace, actor.agentId, "web_search", "web search"); } catch { outside = unchecked; }
  if (outside) return providers.map(provider => ({ ...provider, web: { available: false, message: outside } }));
  let refused: string | null | undefined, service: WebOption | undefined, limits: Pick<WebOption, "most" | "closed"> = {};
  try { const { most, never } = readAis(workspace).file.ais.search; limits = { most, closed: never.length }; } catch { /* atOwnAddress says it, and the web is closed */ }
  return providers.map(provider => {
    const company = webCompany(provider.id);
    const missing = company ? atOwnAddress(workspace, provider.id) : unavailable(provider.id);
    // Whoever cannot search itself uses the service of the workspace. Nobody named one: then only the first sentence counts.
    if (person && missing && missing !== unchecked && provider.id !== "stub") {
      service ??= provider.tools === false ? undefined : searchOption(workspace, actor.agentId, company => providers.find(({ id }) => id === company)?.credential?.configured !== false, scopeReady);
      const web = provider.tools === false ? { available: false, message: "This AI cannot search here. Choose another one." } : service!;
      return { ...provider, web: web.message === NO_SERVICE ? { available: false, message: `${missing} ${NO_SERVICE}` } : web };
    }
    const reason = !person ? account : !company ? unavailable(provider.id) : missing ? missing
      : !provider.credential?.configured ? "Add a key for " + company + " to use the web."
      : refused === undefined ? refused = webRefusal(workspace, actor.agentId) : refused;
    return { ...provider, web: reason ? { available: false, message: reason } : {
      available: true, ...limits, cost: company + " takes about one cent for each search, plus the text it reads.",
      message: company + " looks things up. Your question goes to " + company + ", as in every chat with " + (company === "Anthropic" ? "Claude." : "OpenAI.")
    } };
  });
}
