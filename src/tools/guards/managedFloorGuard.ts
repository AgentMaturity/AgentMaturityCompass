import { loadManagedState } from "../../managed/managedPolicy.js";
import { managedApprovalRequirement, managedFloorDenial } from "../../managed/managedFloor.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot, type VerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import type { ToolDefinition } from "../../toolhub/toolsSchema.js";
import type { ToolExecution, ToolGuard } from "../toolTypes.js";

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

/**
 * HP-22: the native pipeline's per-call question "does the organisation floor require a person's signed approval for
 * this call?" (its `managedApproval`). Read live, so the answer follows the floor installed now.
 */
export function managedApprovalFor(workspace: string): (draft: ToolExecution) => string | null {
  return draft => {
    const state = loadManagedState();
    if (state.state === "none") return null;
    const definition = state.state === "active" ? signedToolDefinition(() => loadVerifiedToolsConfigSnapshot(workspace), draft.name) : null;
    return managedApprovalRequirement(state, draft.name, definition, draft.actionClass);
  };
}

/** HP-22: ToolHub's question for a declared tool: the floor's reason this call needs a person's signed approval, or null. */
export function managedToolhubApproval(tool: ToolDefinition, actionClass: ToolExecution["actionClass"]): string | null {
  return managedApprovalRequirement(loadManagedState(), tool.name, tool, actionClass);
}
