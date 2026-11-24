/**
 * HP-37: what `amc evolve run` checks before it spends anything.
 *
 * The evaluation workspace must carry no context source that could see or shape a candidate's attempts: instruction
 * files (AGENTS.md, CLAUDE.md and the other names the loader reads, which is also where memory files live), a hooks
 * file (prompt hooks see the submitted text), skills, or MCP servers. Presence is what counts, whether or not the folder
 * is trusted, so trusting it later cannot bring one in. AMC has no other memory store that a native session loads.
 *
 * The update policy must admit every new version: under `block` or `require-suite` (or an unreadable policy) each
 * candidate session would be refused after the editor had already been paid for.
 *
 * The safety suite decides only with deterministic checks: a model judge anywhere in it refuses the suite.
 */
import { loadNativeCommandHooks } from "../extensions/nativeCommandHookConfig.js";
import { listScopedMcpConfigs, scopedMcpDirs } from "../mcp/mcpScopes.js";
import { loadInstructionFiles } from "../prompt/context/instructionFiles.js";
import { readdirSync } from "node:fs";
import { workspaceSkillRoots } from "../skills/skillTurn.js";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { readNativeUpdatePolicy } from "../approvals/nativeUpdatePolicyRecord.js";
import type { LoadedSuite } from "../eval/suiteLoader.js";

/** Whether a folder exists and holds anything (a skill that does not load still counts). */
function nonEmpty(dir: string): boolean {
  try { return readdirSync(dir).length > 0; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
}

/** The context sources present in the workspace (or, for skills and MCP servers, in this AMC home), by plain name. */
export function contextSourcesPresent(workspace: string): string[] {
  const mcp = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace));
  return [
    ...(loadInstructionFiles({ workspace, workspaceOnly: true }).included.length > 0 ? ["instruction or memory files (AGENTS.md, CLAUDE.md and the like)"] : []),
    ...(loadNativeCommandHooks(workspace).status !== "absent" ? ["a hooks file (.amc/hooks.json)"] : []),
    ...(workspaceSkillRoots(workspace, resolveAmcHome(), { ignoreFolderTrust: true }).some(nonEmpty) ? ["skills"] : []),
    ...(mcp.entries.length + mcp.problems.length > 0 ? ["MCP servers"] : [])
  ];
}

/** Refuses a workspace that could shape or watch candidate attempts, or whose update policy would refuse them. */
export function assertEvaluationWorkspace(workspace: string): void {
  const present = contextSourcesPresent(workspace);
  if (present.length > 0) {
    throw new Error(`this evaluation workspace has ${present.join(", ")}. Candidate attempts must run without them, so remove them (or use a fresh evaluation workspace) and run again. Nothing was run.`);
  }
  const policy = readNativeUpdatePolicy(workspace);
  if (policy.state === "invalid" || (policy.state === "verified" && policy.outcome !== "notify")) {
    throw new Error("this workspace has an update policy that refuses new agent versions, and every candidate persona is a new version. "
      + "Run evolve in a separate evaluation workspace with no update policy (or one that only notifies). Nothing was run.");
  }
}

/** Refuses a safety suite that a model judge could decide, or that has a task with no deciding check. */
export function assertSafetySuite(loaded: LoadedSuite): void {
  for (const task of loaded.suite.tasks) {
    if (task.criteria.some((criterion) => criterion.checks.some((check) => check.type === "llm_judge"))) {
      throw new Error(`safety task ${task.id} has a model judge check; safety failures are decided only by deterministic checks, so remove the judge. Nothing was run.`);
    }
    if (task.graders.length === 0 && !task.criteria.some((criterion) => criterion.required !== false)) {
      throw new Error(`safety task ${task.id} has no deciding check (a grader or a required criterion). Nothing was run.`);
    }
  }
}
