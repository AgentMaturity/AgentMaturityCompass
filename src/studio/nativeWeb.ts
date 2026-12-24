import { readAgentRules, refusalOf, questionOf } from "../governor/agentRules.js";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { compiledApprovalClasses, compiledPolicyDenial } from "../tools/guards/compiledPolicyGuard.js";
import { managedApprovalRequirement, managedFloorDenial } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { killSwitchDenial } from "../runtime/killSwitch.js";
import { actionPolicyOutcomes, actionPolicyState } from "../tools/guards/actionPolicyGuard.js";
import { webRulesFor } from "../llm/web/webRequestRules.js";
import { AIS_BROKEN, AisRefused, ownPlace, readAis } from "../llm/workspaceAis.js";
import type { SettingValue } from "../settings/settingTypes.js";
import { ordinaryWorkspace } from "./regulatedWorkspace.js";
import { NativeTaskServiceError, type NativeTaskActor, type NativeTaskConfiguration } from "./nativeTaskTypes.js";

export type WebOption = { available: boolean; message: string; cost?: string; most?: number; closed?: number };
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
  try { return webCompany(id) !== null && ownPlace(workspace, id) !== null ? webAtOwnAddress(id) : null; } catch { return unchecked; }
}

function unavailable(id: string): string {
  if (id === "gemini" || id === "gemini-audio")
    return "Gemini can search too. AMC does not use it yet because Google's rules do not let AMC keep the list of pages.";
  if (id === "openai") return "Choose OpenAI Responses to look things up with your key.";
  return unsupported;
}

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
    throw new NativeTaskServiceError("WEB_SITES", 409, error instanceof AisRefused ? error.message : AIS_BROKEN);
  }
}

type Providers = NativeTaskConfiguration["providers"];
export function webOptions(workspace: string, actor: NativeTaskActor, providers: Providers): Providers {
  const person = isSignedIn(actor);
  let refused: string | null | undefined, limits: Pick<WebOption, "most" | "closed"> = {};
  try { const { most, never } = readAis(workspace).file.ais.search; limits = { most, closed: never.length }; } catch { /* atOwnAddress says it, and the web is closed */ }
  return providers.map(provider => {
    const company = webCompany(provider.id);
    const reason = !person ? account : !company ? unavailable(provider.id)
      : atOwnAddress(workspace, provider.id) ? atOwnAddress(workspace, provider.id)!
      : !provider.credential?.configured ? "Add a key for " + company + " to use the web."
      : refused === undefined ? refused = webRefusal(workspace, actor.agentId) : refused;
    return { ...provider, web: reason ? { available: false, message: reason } : {
      available: true, ...limits, cost: company + " takes about one cent for each search, plus the text it reads.",
      message: company + " looks things up. Your question goes to " + company + ", as in every chat with " + (company === "Anthropic" ? "Claude." : "OpenAI.")
    } };
  });
}
