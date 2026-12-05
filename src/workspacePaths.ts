import { join } from "node:path";
import { getAgentPaths } from "./fleet/paths.js";

export interface WorkspacePaths {
  agentId: string;
  root: string;
  amcDir: string;
  keysDir: string;
  blobsDir: string;
  targetsDir: string;
  runsDir: string;
  reportsDir: string;
  bundlesDir: string;
  contextGraph: string;
  config: string;
  guardrails: string;
  promptAddendum: string;
  evalHarness: string;
}

export function getWorkspacePaths(workspace = process.cwd(), agentId?: string): WorkspacePaths {
  const amcDir = join(workspace, ".amc");
  const agentPaths = getAgentPaths(workspace, agentId);
  return {
    agentId: agentPaths.agentId,
    root: workspace,
    amcDir,
    keysDir: join(amcDir, "keys"),
    blobsDir: join(amcDir, "blobs"),
    targetsDir: agentPaths.targetsDir,
    runsDir: agentPaths.runsDir,
    reportsDir: agentPaths.reportsDir,
    bundlesDir: agentPaths.bundlesDir,
    contextGraph: agentPaths.contextGraph,
    config: join(amcDir, "amc.config.yaml"),
    guardrails: agentPaths.guardrails,
    promptAddendum: agentPaths.promptAddendum,
    evalHarness: agentPaths.evalHarness
  };
}
