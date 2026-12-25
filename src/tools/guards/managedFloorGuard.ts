import { reachRefusal } from "../../governor/agentReach.js";
import { agentRulesNeedPerson, readAgentRules, refusalOf } from "../../governor/agentRules.js";
import { loadManagedState } from "../../managed/managedPolicy.js";
import { managedApprovalRequirement, managedFloorDenial } from "../../managed/managedFloor.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot, type VerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import type { ToolDefinition } from "../../toolhub/toolsSchema.js";
import type { ActionClass } from "../../types.js";
import type { ToolExecution, ToolGuard } from "../toolTypes.js";
import { governedToolArguments } from "./policyGuards.js";

/** The signed tools.yaml entry for `name` from this pass's verified read, or null when none verifies. */
function signedToolDefinition(readTools: () => VerifiedToolsConfigSnapshot, name: string): ToolDefinition | null {
  const snapshot = readTools();
  return snapshot.signatureValid && snapshot.config ? findToolDefinition(snapshot.config, name) : null;
}

/**
 * HP-22: the organisation floor as a guard, registered right after `compiled-policy` on the native registry and in the
 * shared governed-call decision (ToolHub, hook control). It reads the floor on every call, so a floor installed or
 * changed mid-session applies at the next call; with no floor it reads nothing else and denies nothing.
 */
export function managedFloorGuard(readTools: () => VerifiedToolsConfigSnapshot): ToolGuard {
  return execution => {
    const state = loadManagedState();
    if (state.state === "none") return undefined;
    const definition = state.state === "active" ? signedToolDefinition(readTools, execution.name) : null;
    return managedFloorDenial(state, { name: execution.name, definition, declaredClass: execution.actionClass, requestedMode: execution.requestedMode });
  };
}

/** The stricter rules of one agent (governor/agentRules.ts), right after the organisation floor on every path. Read at every call. */
export const agentRulesGuard: ToolGuard = (execution) => {
  const { workspace, agentId, name, actionClass } = execution, own = readAgentRules(workspace, agentId);
  // The arguments as they came, with the files of a patch: a search without a path is refused too, and the AI reads that it has to name one.
  const args = name === "apply_patch" ? governedToolArguments(execution) : execution.arguments;
  return refusalOf(own, actionClass) ?? reachRefusal(own, workspace, name, args) ?? undefined;
};

/**
 * The native pipeline's per-call question "does a person have to say yes to this call, whatever the chat asks about?" (its
 * `managedApproval`): the organisation floor's reason (HP-22), or that of the agent's own rules. Read live, so the answer
 * follows the floor and the rules as they are now.
 */
export function managedApprovalFor(workspace: string): (draft: ToolExecution) => string | null {
  return ({ agentId, name, actionClass }) => {
    const state = loadManagedState();
    const definition = state.state === "active" ? signedToolDefinition(() => loadVerifiedToolsConfigSnapshot(workspace), name) : null;
    return (state.state === "none" ? null : managedApprovalRequirement(state, name, definition, actionClass)) ?? agentRulesNeedPerson({ workspace, agentId, toolName: name, actionClass });
  };
}

/** The same question for a tool that ToolHub or a hook declares, with the code ToolHub writes when nobody said yes. */
export function personNeeded(tool: ToolDefinition, call: { readonly workspace: string; readonly agentId: string; readonly actionClass: ActionClass }): { readonly code: string; readonly reason: string } | null {
  const floor = managedApprovalRequirement(loadManagedState(), tool.name, tool, call.actionClass);
  if (floor !== null) return { code: "MANAGED_APPROVAL_REQUIRED", reason: floor };
  const own = agentRulesNeedPerson({ ...call, toolName: tool.name });
  return own === null ? null : { code: "AGENT_RULES_APPROVAL_REQUIRED", reason: own };
}
