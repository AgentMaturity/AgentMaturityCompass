import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pathExists } from "../utils/fs.js";
import { agentExists, fleetAgentsDir, fleetRoot, getCurrentAgent, normalizeAgentId } from "./paths.js";

/** Nobody named an agent and the folder holds several, so AMC asks for the name instead of picking one. */
export class AgentNotNamedError extends Error {
  readonly statusCode = 409;
  readonly code = "AGENT_NOT_NAMED";
  constructor(agents: readonly string[]) {
    const names = agents.map((id) => id === "default" ? "default (this folder's own)" : id).join(", ");
    super(`This folder has ${agents.length} agents: ${names}. Say which one you mean: amc --agent <id> <command>. `
      + "To choose one for this folder: amc agent use <id>. In a request, send agentId.");
  }
}

/** The agents that are set up in this folder. A folder under .amc/agents without a configuration only holds records: a mistyped name leaves one. */
export function agentsSetUp(workspace: string): string[] {
  const dir = fleetAgentsDir(workspace);
  const ids = new Set(pathExists(dir) ? readdirSync(dir).filter((id) => pathExists(join(dir, id, "agent.config.yaml"))) : []);
  // The folder's own agent keeps its files in .amc itself.
  if (["agent.config.yaml", "context-graph.json"].some((file) => pathExists(join(fleetRoot(workspace), file)))) ids.add("default");
  return [...ids].sort();
}

/**
 * The agent a command or a request means, in this order: the one it names, AMC_AGENT_ID, the one chosen for this folder
 * (`amc agent use`), the only agent there is. With several agents it picks none and throws AgentNotNamedError.
 * Writers inside AMC keep using resolveAgentId, which never asks.
 */
export function chosenAgentId(workspace: string, named?: string): string {
  const name = named?.trim() || process.env.AMC_AGENT_ID?.trim();
  if (name) return normalizeAgentId(name);
  const current = getCurrentAgent(workspace);
  if (current !== null && current !== "default" && agentExists(workspace, current)) return normalizeAgentId(current); // see setCurrentAgent
  const agents = agentsSetUp(workspace);
  if (agents.length > 1) throw new AgentNotNamedError(agents);
  return agents[0] ?? "default";
}
