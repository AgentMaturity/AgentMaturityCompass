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
    super(`This folder has ${agents.length} agents: ${names}. Say which one you mean with --agent <id> (in a request: agentId).`);
  }
}

/** The agents that are set up in this folder. A folder under .amc/agents with neither file only holds records. */
function agentsSetUp(workspace: string): string[] {
  const dir = fleetAgentsDir(workspace);
  const isSetUp = (root: string): boolean => pathExists(join(root, "agent.config.yaml")) || pathExists(join(root, "context-graph.json"));
  const ids = new Set(pathExists(dir) ? readdirSync(dir).filter((id) => isSetUp(join(dir, id))) : []);
  if (isSetUp(fleetRoot(workspace))) ids.add("default"); // the folder's own agent keeps its files in .amc itself
  return [...ids].sort();
}

/**
 * The agent a command or a request means, in this order: the one it names, AMC_AGENT_ID, the one chosen for this folder
 * (`amc agent use`), the only agent there is. With several agents it picks none and throws AgentNotNamedError.
 * A chosen agent called "default" is no choice while there are others: `amc init` writes that name by itself.
 * Writers inside AMC keep using resolveAgentId, which never asks.
 */
export function chosenAgentId(workspace: string, named?: string): string {
  if (named?.trim()) return named;
  const fromEnvironment = process.env.AMC_AGENT_ID?.trim();
  if (fromEnvironment) return normalizeAgentId(fromEnvironment);
  const current = getCurrentAgent(workspace);
  if (current !== null && normalizeAgentId(current) !== "default" && agentExists(workspace, current)) return normalizeAgentId(current);
  const agents = agentsSetUp(workspace);
  if (agents.length > 1) throw new AgentNotNamedError(agents);
  return agents[0] ?? "default";
}
