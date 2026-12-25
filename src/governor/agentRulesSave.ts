/** How an owner saves the stricter rules of one agent. Every way in which they would be looser than those of the workspace is refused. */
import { lstatSync, statSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { budgetForAgent, loadVerifiedBudgetsConfig, type BudgetsConfig } from "../budgets/budgets.js";
import { captureRawConfigPairForAsync } from "../config/configSignaturePair.js";
import { agentExists, normalizeAgentId } from "../fleet/paths.js";
import { readHighWater, recordHighWater } from "../keys/highWater.js";
import { STORE_RECOVERY } from "../session/acceptHeadCommand.js";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { assertOwnerMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import type { ActionClass } from "../types.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { ACTION_CLASSES } from "./actionCatalog.js";
import { verifiedActionPolicy } from "./actionPolicyStore.js";
import { AGENT_RULES_SAVED, agentRulesKey, agentRulesPath, agentRulesSchema, readAgentRules, stopOf, checkAgentRulesStore, type AgentRules } from "./agentRules.js";

export type AgentRulesWish = Pick<AgentRules, "agentId" | "actions" | "dailyLimits" | "folder">;
export class AgentRulesConflict extends Error {
  constructor(readonly code: "LOOSER_THAN_HOUSE" | "FOLDER_OUTSIDE" | "AGENT_NOT_FOUND" | "RULES_CHANGED" | "RULES_NOT_TRUSTED" | "SAVE_STOPPED", message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "AgentRulesConflict";
  }
}

/** The name AMC keeps the agent under. Fails when there is no such agent here. */
export function knownAgent(workspace: string, name: string): string {
  try { if (agentExists(workspace, name)) return normalizeAgentId(name); } catch { /* nothing is left of the name */ }
  throw new AgentRulesConflict("AGENT_NOT_FOUND", "There is no agent with this name here.");
}

/** Fails when the wish allows more actions a day than the workspace does. */
function refuseLooser(workspace: string, agentId: string, dailyLimits: AgentRules["dailyLimits"]): void {
  let budgets: BudgetsConfig;
  try {
    if (verifiedActionPolicy(workspace) === null) throw new Error("the action policy does not verify");
    budgets = loadVerifiedBudgetsConfig(workspace);
  } catch (error) { throw new AgentRulesConflict("RULES_NOT_TRUSTED", "AMC could not check the rules of this workspace, so it changed nothing.", error); }
  const house = budgetForAgent(budgets, agentId)?.daily.maxToolExecutes ?? {};
  for (const [actionClass, limit] of Object.entries(dailyLimits) as [ActionClass, number][]) {
    const most = house[actionClass] ?? Infinity;
    if (limit > most) throw new AgentRulesConflict("LOOSER_THAN_HOUSE", most === 0 ? "The house allows none of these a day, so there is nothing to lower."
      : `The house allows ${most} a day. An agent can only have fewer.`);
  }
}

/** The folder relative to the workspace. It has to be there and no link may lead to it, so nobody can point it elsewhere later. */
function folderInside(workspace: string, folder: string): string {
  try {
    const { full, rel } = insideWorkspaceNoLinks(workspace, folder);
    if (rel !== "" && statSync(full).isDirectory()) return rel;
  } catch { /* outside, missing, one of AMC's own folders, or behind a link */ }
  throw new AgentRulesConflict("FOLDER_OUTSIDE", "Choose a folder inside this workspace.");
}

const inOrder = <T>(rows: Partial<Record<ActionClass, T>>): Partial<Record<ActionClass, T>> =>
  Object.fromEntries(ACTION_CLASSES.filter((actionClass) => rows[actionClass] !== undefined).map((actionClass) => [actionClass, rows[actionClass]]));

/**
 * Signs the rules and writes down that they are the newest. `expected` is the digest of the file the owner looked at, null
 * when there was none. `checkOwner` throws once the owner is no longer signed in. Returns the new digest.
 */
export async function saveAgentRules(input: { readonly workspace: string; readonly ownerId: string; readonly checkOwner: () => void;
  readonly wish: AgentRulesWish; readonly expected: string | null }): Promise<string> {
  const { workspace, wish, expected } = input;
  const allowed = (): void => { input.checkOwner(); assertOwnerMode(workspace, "policy action init"); };
  allowed();
  if (process.env.AMC_NO_SIGN === "1") throw new AgentRulesConflict("RULES_NOT_TRUSTED", "AMC runs without signing here, so it changed nothing.");
  const agentId = knownAgent(workspace, wish.agentId), path = agentRulesPath(workspace, agentId);
  refuseLooser(workspace, agentId, wish.dailyLimits);
  const rules = agentRulesSchema.parse({ schemaVersion: 1, agentId, savedBy: input.ownerId, actions: inOrder(wish.actions), dailyLimits: inOrder(wish.dailyLimits),
    folder: wish.folder === null ? null : folderInside(workspace, wish.folder) });
  return withControlFileLockAsync({ root: join(workspace, ".amc"), name: "agent-rules", operation: async () => {
    const { fault, scopes } = checkAgentRulesStore(workspace, true);
    if (fault !== null) throw new AgentRulesConflict("RULES_NOT_TRUSTED",
      "AMC could not check the rules of this workspace, so it changed nothing." + (fault === "not complete" ? " " + STORE_RECOVERY : ""));
    // Somebody put a link in the place of AMC's file. A plain file takes its place, and what the link leads to stays as it is.
    const links = [path, `${path}.sig`].filter((file) => lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink());
    for (const link of links) writeFileAtomic(link, "");
    const previous = captureOrgPairs([path]), before = links.length > 0 ? null : orgPairBytes(previous, path);
    if ((before === null ? null : sha256Hex(before)) !== expected) throw new AgentRulesConflict("RULES_CHANGED", "The rules changed while you read this. Look at them again.");
    const prepared = await captureRawConfigPairForAsync(workspace, path, Buffer.from(YAML.stringify(rules)), { previous, beforePublish: allowed }).prepare();
    allowed();
    appendOpsAuditEvent({ workspace, auditType: AGENT_RULES_SAVED, severity: "HIGH", agentId, subjectId: prepared.digestSha256,
      payload: { ownerUserId: input.ownerId, previousDigest: expected, rules } });
    try {
      // The same store can still be checked under its earlier paths after a move.
      for (const scope of scopes) {
        const key = agentRulesKey(scope, agentId);
        const sequence = (readHighWater(key)?.sequence ?? 0) + 1;
        const recorded = recordHighWater(key, sequence, prepared.digestSha256);
        const mark = readHighWater(key);
        if (!recorded || mark?.sequence !== sequence || mark.sha256 !== prepared.digestSha256) {
          throw new Error("AMC could not confirm the record of this save on this computer.");
        }
      }
      prepared.publish();
    } catch (error) {
      throw new AgentRulesConflict("SAVE_STOPPED", "AMC could not finish saving. Nothing runs for this agent until you save its rules again.", error);
    }
    const stopped = stopOf(readAgentRules(workspace, agentId)); // what AMC reads from here on, not what it meant to write
    if (stopped !== null) throw new AgentRulesConflict("SAVE_STOPPED", `AMC could not finish saving. ${stopped}`);
    return prepared.digestSha256;
  } });
}
