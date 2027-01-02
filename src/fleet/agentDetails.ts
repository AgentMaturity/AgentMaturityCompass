/**
 * What an owner may change about an agent afterwards: its name for people, and how long its notes last. Both stand in the
 * signed file of the agent. The inner name (`id`) never changes, so every old record still belongs to it.
 */
import YAML from "yaml";
import { captureRawConfigPairForAsync } from "../config/configSignaturePair.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { changedMeanwhile, StepRefusal } from "../studio/localOwner.js";
import { sha256Hex } from "../utils/hash.js";
import { getAgentPaths } from "./paths.js";
import { agentConfigSchema, listAgents, loadAgentConfig, verifyAgentConfigSignature, type AgentConfig } from "./registry.js";

const LETTERS = 60;
/** Without numbers of its own. The reader of notes had these from the start. */
const USUAL = { end: 90, review: 30 };

const daysOf = ({ notesEndDays, notesReviewDays }: Pick<AgentConfig, "notesEndDays" | "notesReviewDays">) => ({ end: notesEndDays ?? USUAL.end, review: notesReviewDays ?? USUAL.review });

/** How long a new note of this agent lasts. Only a signed file counts. */
export function noteDays(workspace: string, agentId: string): { readonly end: number; readonly review: number } {
  try { return verifyAgentConfigSignature(workspace, agentId).valid ? daysOf(loadAgentConfig(workspace, agentId)) : USUAL; } catch { return USUAL; }
}

export interface AgentDetails { readonly name: string; readonly endDays: number; readonly reviewDays: number; /** The fingerprint of the signed file. */ readonly seen: string }

const refuse = (code: string, message: string): never => { throw new StepRefusal(400, code, message); };

function signedFile(workspace: string, agentId: string) {
  const file = getAgentPaths(workspace, agentId).agentConfig, previous = captureOrgPairs([file]), bytes = orgPairBytes(previous, file);
  if (bytes === null) throw new StepRefusal(404, "AGENT_UNKNOWN", "AMC has no agent with this name. Look at the list of agents.");
  if (!verifyAgentConfigSignature(workspace, agentId).valid)
    throw new StepRefusal(409, "AGENT_UNSIGNED", "The signature on the file of this agent does not fit, so AMC changes nothing in it. Type amc doctor in a terminal in this folder.");
  return { file, previous, config: agentConfigSchema.parse(YAML.parse(bytes.toString("utf8"))), seen: sha256Hex(bytes) };
}
const detailsOf = ({ config, seen }: { config: AgentConfig; seen: string }): AgentDetails => {
  const { end, review } = daysOf(config);
  return { name: config.agentName, endDays: end, reviewDays: review, seen };
};
export const readAgentDetails = (workspace: string, agentId: string): AgentDetails => detailsOf(signedFile(workspace, agentId));

const same = (name: string): string => name.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
/** Letters of any script and joined emoji. No sign that hides, turns the direction or starts a line. */
function nameOf(workspace: string, agentId: string, typed: string): string {
  const name = typed.normalize("NFC").trim();
  if (!name) return refuse("AGENT_NAME", "Write a name first.");
  if ([...name].length > LETTERS) return refuse("AGENT_NAME", `A name has ${LETTERS} letters at most.`);
  if (/[\p{Cc}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(name) || /\p{Cf}/u.test(name.replace(/(?<=[\p{L}\p{M}\p{Emoji}\ufe0f])[\u200c\u200d](?=[\p{L}\p{M}\p{Emoji}])/gu, ""))
    || !/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(name)) return refuse("AGENT_NAME", "This name holds signs that nobody can see. Type it by hand.");
  for (const id of new Set(["default", ...listAgents(workspace).map(agent => agent.id)])) {
    if (id === agentId) continue;
    let other = "";
    try { other = loadAgentConfig(workspace, id).agentName; } catch { /* A file that does not read has no name to mix up. */ }
    if (same(name) === same(id) || same(name) === same(other)) throw new StepRefusal(409, "AGENT_NAME_TAKEN", "Another agent has this name. People could mix them up.");
  }
  return name;
}

export interface AgentDetailsChange { readonly before: AgentDetails; readonly after: Omit<AgentDetails, "seen">; run(): Promise<AgentDetails> }

/** Checks everything and changes nothing yet. `run` signs the file, and only the one that the person saw. */
export function planAgentDetails(workspace: string, agentId: string, input: AgentDetails): AgentDetailsChange {
  const current = signedFile(workspace, agentId), before = detailsOf(current);
  if (input.seen !== current.seen) throw changedMeanwhile("AGENT_CHANGED");
  const { endDays, reviewDays } = input, name = input.name === before.name ? input.name : nameOf(workspace, agentId, input.name);
  if (![endDays, reviewDays].every(days => Number.isInteger(days) && days >= 1 && days <= 3650)) refuse("AGENT_DAYS", "Give whole days, from 1 to 3650.");
  if (reviewDays >= endDays) refuse("AGENT_DAYS", "The day to look again must come before the end.");
  return { before, after: { name, endDays, reviewDays }, async run() {
    const next = agentConfigSchema.parse({ ...current.config, agentName: name, notesEndDays: endDays, notesReviewDays: reviewDays, updatedTs: Date.now() });
    try { (await captureRawConfigPairForAsync(workspace, current.file, Buffer.from(YAML.stringify(next)), { previous: current.previous }).prepare()).publish(); } catch {
      throw new StepRefusal(409, "AGENT_NOT_SAVED", "AMC could not sign the change, so the agent stays as it was. Open the page again. If it happens again, type amc doctor in a terminal.");
    }
    return readAgentDetails(workspace, agentId);
  } };
}
