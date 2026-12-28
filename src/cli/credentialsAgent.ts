/** `amc credentials agent`: a key that only one agent uses, so that its bill can be told apart (src/llm/workspaceAis.ts). The page of the agent changes the same signed file. */
import type { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { agentExists, normalizeAgentId } from "../fleet/paths.js";
import { AI_COMPANIES, type AiCompany, type AiCompanyId, companyKeyName } from "../llm/aiCompanies.js";
import { keepAgentKey } from "../llm/companyKeys.js";
import { agentKeyId, agentKeys, type AgentKey, hostOf, ownPlace, proposedAgentKey } from "../llm/workspaceAis.js";
import { companyNamed } from "../setup/nativeFirstUseGuide.js";
import { aiName, mainAi } from "../you/aboutYouCompanies.js";
import { changeAis } from "./modelsAddress.js";

const SETTING = "ai.agent-keys";
/** A command that fits this folder as it stands: AMC refuses an agent that it does not know. */
const nameIt = (workspace: string, agentId: string, company: AiCompanyId): string =>
  `Name one: amc credentials agent ${agentId} ${company} ${proposedAgentKey(company, agentId, ownPlace(workspace, company) !== null)}`;

/** By AMC's name for the company, by its own name or by the name of its AI: "claude" is Anthropic. */
function companyMeant(written: string): AiCompany | undefined {
  const id = companyNamed(written);
  return id === null ? undefined : AI_COMPANIES.find(company => company.id === mainAi(id));
}

/** The key that the chats here take for the company that a person names, and the line that says so. Null: no AI company has this name. */
export function keyOfCompany(workspace: string, written: string): { readonly name: string; readonly says: string } | null {
  const company = companyMeant(written);
  if (company === undefined) return null;
  // An own address on this computer takes no key, so the usual one is meant there.
  const own = ownPlace(workspace, company.id), name = own?.keyName ?? companyKeyName(company.id);
  return { name, says: `${company.name}${own?.keyName == null ? "" : ` at ${hostOf(own)}`}: ${name}` };
}

/** Which agents have this key for themselves, for whoever takes it out. */
export function agentsWith(workspace: string, keyName: string): string | null {
  let mine: readonly AgentKey[];
  try { mine = agentKeys(workspace).filter(one => one.keyName === keyName); } catch { return null; } // the chat says what is wrong with the file
  return mine.length === 0 ? null : mine.map(({ agentId, provider }) => `${agentId} (${aiName(provider)})`).join(", ");
}

const line = (key: AgentKey, store: LocalCredentialsService): string =>
  `${key.agentId}  ${aiName(key.provider)}  ${key.keyName}  ${store.describe(credentialRef(key.keyName)).configured ? "saved" : `not saved. Save it: amc credentials set ${key.keyName}`}`;

export interface AgentKeyOptions { readonly remove?: boolean; readonly yes?: boolean }

export async function agentKeyAction(workspace: string, store: LocalCredentialsService, agent: string | undefined, written: string | undefined, keyName: string | undefined, options: AgentKeyOptions): Promise<string[]> {
  const all = agentKeys(workspace), agentId = agent === undefined ? undefined : normalizeAgentId(agent);
  // The line of an agent that is gone can still be looked at and taken away.
  if (agentId !== undefined && !agentExists(workspace, agentId) && (keyName !== undefined || !all.some(one => one.agentId === agentId))) throw new Error(`AMC does not know an agent ${agentId} here. See them: amc agent list`);
  if (written === undefined) {
    if (options.remove) throw new Error("Name the agent and the company too, for example: amc credentials agent shop anthropic --remove");
    const shown = all.filter(one => agentId === undefined || one.agentId === agentId);
    return shown.length === 0 ? [`${agentId === undefined ? "Every agent uses" : `The agent ${agentId} uses`} the usual key of each AI company.`, nameIt(workspace, agentId ?? "default", "anthropic")] : shown.map(one => line(one, store));
  }
  const company = companyMeant(written);
  if (company === undefined) throw new Error(`AMC does not know the company "${written}". It knows: ${AI_COMPANIES.map(({ id }) => id).join(", ")}.`);
  const id = agentKeyId(agentId!, company.id), now = all.find(one => one.agentId === agentId && one.provider === company.id);
  if (options.remove) {
    if (now === undefined) return [`The agent ${agentId} uses the usual key for ${company.name} already.`];
    if (!options.yes) throw new Error(`The agent ${agentId} then uses the usual key for ${company.name} again, and the owner of that key pays. To do it, add --yes.`);
    await changeAis(workspace, SETTING, id, null);
    return [`The agent ${agentId} uses the usual key for ${company.name} again. The key ${now.keyName} is still saved. Take it out: amc credentials unset ${now.keyName}`];
  }
  if (keyName === undefined) return now === undefined ? [`The agent ${agentId} uses the usual key for ${company.name}.`, nameIt(workspace, agentId!, company.id)] : [line(now, store)];
  if (!options.yes) throw new Error(`The agent ${agentId} then asks ${company.name} only with the key ${keyName}, and never with the usual one. AMC tests the key first. To do it, add --yes.`);
  const { reason, line: signed } = await keepAgentKey(store, workspace, company.id, keyName, null, false);
  await changeAis(workspace, SETTING, id, signed);
  const place = ownPlace(workspace, company.id);
  return [reason, `The agent ${agentId} asks ${company.name} with the key ${keyName} from now on. ${place === null ? `Its cost stands under this key at ${company.name}: ${company.usagePage}` : `Whoever runs ${hostOf(place)} can tell its cost by this key.`}`];
}
