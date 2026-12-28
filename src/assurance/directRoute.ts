/**
 * Address and key for a test that asks an AI company without the gateway. The settings of an agent (`.amc/agents/<id>/`)
 * name both, and a folder can bring that file along. So a key goes only where it belongs: the usual key of a company to that
 * company, the key of an own address there, and the key of one agent to the address it was signed for
 * (src/llm/workspaceAis.ts). Any other key counts only out of a file that is signed, in a folder that this computer trusts.
 */
import { type AgentConfig, verifyAgentConfigSignature } from "../fleet/registry.js";
import { AI_COMPANIES, companyKeyName } from "../llm/aiCompanies.js";
import { AgentKeyRefused, agentKeyName, agentKeys, ownAddresses, ownPlace, usualBase } from "../llm/workspaceAis.js";
import { workspaceTrustVerdict } from "../security/workspaceTrust.js";

/** Fleet templates that AMC's own list of companies calls something else. */
export const COMPANY_OF_TEMPLATE: Readonly<Record<string, string>> = { xai_grok: "xai" };
/** Companies that answer at a second address of their own. */
const SECOND_ADDRESS: Readonly<Record<string, string>> = { xai: "https://api.x.ai", together: "https://api.together.xyz" };

export interface DirectRoute {
  readonly baseUrl: string;
  /** Undefined: these settings name none. */
  readonly keyName: string | undefined;
  /** For the guard before each request. Undefined where the person who started the test typed the address. */
  readonly company: string | undefined;
}

const originOf = (address: string): string | null => (URL.canParse(address) ? new URL(address).origin : null);
const NOTHING = "Nothing was sent.";

/** @param typed the address in AMC_AGENT_BASE_URL. Throws in words when the key may not go where the test would go. */
export function directRoute(workspace: string, agent: Pick<AgentConfig, "id" | "provider">, typed: string | undefined): DirectRoute {
  const { id: agentId, provider } = agent, company = COMPANY_OF_TEMPLATE[provider.templateId] ?? provider.templateId;
  const own = typed ? null : ownPlace(workspace, company), baseUrl = typed || (own?.baseUrl ?? provider.baseUrl), to = originOf(baseUrl);
  const route = (keyName: string | undefined): DirectRoute => ({ baseUrl, keyName, company: typed ? undefined : company });
  const mine = agentKeys(workspace).find(one => one.agentId === agentId && one.provider === company);
  if (mine !== undefined) {
    const keyName = agentKeyName(workspace, company, agentId, baseUrl);
    if (keyName === null) throw new AgentKeyRefused(`The agent ${agentId} uses only the key ${mine.keyName} for this company, and that key goes only to ${mine.baseUrl}. This test would go to ${baseUrl}. ${NOTHING}`);
    return route(keyName);
  }
  if (own !== null) return route(own.keyName ?? undefined);
  const named = "env" in provider.auth && typeof provider.auth.env === "string" ? provider.auth.env : undefined;
  if (named === undefined) return route(undefined);
  const claimed = [...ownAddresses(workspace).map(one => ({ keyName: one.keyName, baseUrl: one.address })), ...agentKeys(workspace)].find(one => one.keyName === named);
  if (claimed !== undefined) throw new AgentKeyRefused(`The key ${named} belongs to ${claimed.baseUrl} alone, and the settings of the agent ${agentId} name it for ${baseUrl}. ${NOTHING}`);
  if (typed) return route(named); // whoever started the test chose this address for this run
  const holder = AI_COMPANIES.find(one => companyKeyName(one.id) === named);
  if (holder !== undefined) {
    if (to !== null && (to === originOf(usualBase(holder.id)!) || to === SECOND_ADDRESS[holder.id])) return route(named);
    throw new AgentKeyRefused(`The key ${named} goes only to ${holder.name}, and the settings of the agent ${agentId} name the address ${baseUrl}. ${NOTHING} If this is a server of your firm, an owner names it with a key of its own: amc models address`);
  }
  if (!verifyAgentConfigSignature(workspace, agentId).valid || workspaceTrustVerdict(workspace).state !== "trusted")
    throw new AgentKeyRefused(`The settings of the agent ${agentId} would send the key ${named} to ${baseUrl}. AMC does that only when the file is signed and this computer trusts the folder. ${NOTHING} Look at the file, then type: amc trust workspace`);
  return route(named);
}
