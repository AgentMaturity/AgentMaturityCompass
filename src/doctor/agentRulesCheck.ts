import { readdirSync } from "node:fs";
import { dirname, relative } from "node:path";
import { listAgents } from "../fleet/registry.js";
import { agentRulesPath, readAgentRules } from "../governor/agentRules.js";
import { oneLineText } from "../utils/terminalEscape.js";
import type { DoctorCheck } from "./doctorRules.js";

/** Agents that have a file with rules of their own, also one that no longer has a folder. */
function agentsWithFile(workspace: string): string[] {
  try {
    return readdirSync(dirname(agentRulesPath(workspace, "default"))).flatMap((name) => /^([a-z0-9_-]+)\.yaml(?:\.sig)?$/.exec(name)?.[1] ?? []);
  } catch {
    // Without a folder nobody has rules. One that cannot be read is a refusal of every agent, which readAgentRules names.
    return [];
  }
}

/** Names every agent for which nothing runs, because AMC cannot check its stricter rules. The same reason stands once. */
export function agentRulesChecks(workspace: string): DoctorCheck[] {
  const signed: string[] = [], refused = new Map<string, string[]>(), checks: DoctorCheck[] = [];
  let listed: string[] = [];
  try {
    listed = listAgents(workspace).map(({ id }) => id);
  } catch {
    checks.push({ id: "agent-folders", status: "FAIL", message: "AMC cannot read the folder .amc/agents, so it cannot check the agents in it",
      fixHint: "Look at .amc/agents: it has to be a folder that you can open" });
  }
  for (const agentId of [...new Set(["default", ...listed, ...agentsWithFile(workspace)])].sort()) {
    const own = readAgentRules(workspace, agentId);
    if (own.state === "signed") signed.push(agentId);
    if (own.state === "refused") refused.set(own.reason, [...refused.get(own.reason) ?? [], agentId]);
  }
  checks.push(...[...refused].map(([reason, agents]): DoctorCheck => ({ id: `agent-rules-${agents[0]}`, status: "FAIL",
    message: oneLineText(`Nothing runs for ${agents.join(", ")}. ${reason} (${agents.map((id) => relative(workspace, agentRulesPath(workspace, id))).join(", ")})`),
    fixHint: "Read the file first. Then open the console with: amc up. As the owner, open the Rules page of the agent, look at Rules for this agent and choose Save the rules" })));
  return signed.length === 0 ? checks : [...checks, { id: "agent-rules", status: "PASS", message: `Rules of single agents: signed for ${signed.join(", ")}` }];
}
