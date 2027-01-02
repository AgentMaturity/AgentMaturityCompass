/**
 * The job and the rules that the plan of an agent wrote down (../agentContextPluginFile.ts), for an answer in the terminal.
 * A chat on the page gets the same text with its first instructions (src/studio/nativeTaskContext.ts).
 *
 * Each message of a terminal chat reads and checks the file anew, so a job that is carried out again counts from the next
 * message on. What was checked holds for the whole answer. A text that does not verify reaches no AI: an ordinary folder
 * goes on without it, and the chat says so. A regulated folder asks no AI then.
 */
import { loadAgentConfig } from "../../fleet/registry.js";
import { regulatedLeaseProfile } from "../../leases/regulatedProfile.js";
import { cleanLabel } from "../../utils/untrustedFence.js";
import { AGENT_CONTEXT_PLUGIN_ORDER, readSignedAgentContextPlugin, withoutPlaceholders } from "../agentContextPluginFile.js";
import { AGENT_RULES_CONTEXT, type ContextPlugin } from "./contextTypes.js";

/** What a person reads then in place of an answer. */
export const AGENT_RULES_UNREADABLE = "AMC cannot read the rules of this agent, and this folder asks no AI without them. Nothing was sent. "
  + "The plan of the agent writes them anew when it is carried out: Job first, then Rules.";

/** The text itself, "" without one. null: the plan wrote a file that does not verify, and this folder asks no AI without it. */
export function agentRulesText(workspace: string, agentId: string): string | null {
  const read = readSignedAgentContextPlugin(workspace, agentId);
  if (read.status === "verified") return read.plugin.text;
  return read.status === "unverified" && regulatedLeaseProfile(workspace).regulated ? null : "";
}

/** The same as a part of its own in each message. */
export function agentRulesContext(workspace: string, agentId: string): readonly ContextPlugin[] | null {
  const text = agentRulesText(workspace, agentId);
  return text === null ? null : text === "" ? [] : [{ name: AGENT_RULES_CONTEXT, order: AGENT_CONTEXT_PLUGIN_ORDER, collect: async () => text }];
}

/** The first instructions of a session that another program opens (an editor, the wire): its own, and the job and the rules behind them. null: as above. */
export function withAgentRules(workspace: string, agentId: string, own: string): string | null {
  const text = agentRulesText(workspace, agentId);
  return text ? `${own}\n\n${withoutPlaceholders(text)}` : text === null ? null : own;
}

/** What the chats of this agent miss now, because the file does not verify. `anew`: the part Job may write it anew too, not only Rules.
 *  `stops`: this folder asks no AI without it. null: nothing is missing. */
export function untoldRules(workspace: string, agentId: string): { readonly anew: boolean; readonly stops: boolean } | null {
  const read = readSignedAgentContextPlugin(workspace, agentId);
  return read.status === "unverified" ? { anew: read.anew === true, stops: regulatedLeaseProfile(workspace).regulated } : null;
}

/** What a chat in the terminal says before its first answer when it goes on without them. */
export function agentRulesNote(workspace: string, agentId: string): readonly string[] {
  const missing = untoldRules(workspace, agentId);
  if (missing === null || missing.stops) return [];
  let name = agentId;
  try { name = loadAgentConfig(workspace, agentId).agentName; } catch { /* The settings of the agent are not readable either: its id names it. */ }
  return [`This chat works without the rules of ${cleanLabel(name)}, because AMC cannot read them. Look at the agent in AMC under Agents.`];
}
