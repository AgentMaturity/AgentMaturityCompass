import type { ApprovalSeamInit } from "../approvals/seam/approvalSeam.js";
import { approvalModeExemptTools, approvalModeGatedClasses, type ApprovalMode } from "../approvals/approvalModes.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import type { ActionClass } from "../types.js";
import type { AgentDefinitionBinding } from "./agentDefinitions.js";
import type { ToolApprovalGateOptions } from "./approvalGate.js";

/**
 * HP-25: what a definition's `model` and `permissionMode` make of a child, checked against the run it belongs to.
 *
 * MODEL. A child runs on its parent's pinned route (subagentRunner.ts); the runner cannot honestly compose another model
 * (route policy, residency, the organisation floor's model list, the lease and the composition digest are all bound to
 * the parent's). So `model` is an assertion: the parent's own model is accepted, any other model refuses the delegation.
 *
 * PERMISSION MODE. Equal or stricter only, and composed ON TOP of the parent's gate, never in place of it:
 * - `plan` is always accepted: nothing outside READ_ONLY executes, and the parent's questions still apply.
 * - Under a `plan` parent any other mode would execute what the run only simulates: refused.
 * - Otherwise the mode's asked classes must include every class the parent asks about, else refused by name. A run with
 *   no gate cannot ask anyone, and a gate that names particular tools (`--approve-tools`) is not a mode, so a mode other
 *   than `plan` is refused there too. Exempt tools are only those exempt under both.
 */
type Gate = ToolApprovalGateOptions & Pick<ApprovalSeamInit, "answerers" | "onRaised" | "initiator">;
export interface ParentLimits {
  readonly model: string;
  readonly approvalMode: ApprovalMode | undefined;
  readonly gate: Gate | undefined;
}
export type ChildLimits =
  | { readonly ok: true; readonly approvalMode: ApprovalMode | undefined; readonly gate: Gate | undefined }
  | { readonly ok: false; readonly reason: string };

function stricterMode(name: string, mode: ApprovalMode, parent: ParentLimits): ChildLimits {
  const refuse = (why: string): ChildLimits => ({ ok: false, reason: `agent definition "${name}" asks for permission mode ${mode}, but ${why}; a child can never run under a looser mode than its parent` });
  if (mode === "plan") return { ok: true, approvalMode: "plan", gate: parent.gate };
  if (parent.approvalMode === "plan") return refuse("this run is in plan mode, where nothing outside reading executes");
  if (parent.gate === undefined) return refuse("this run asks nobody before a call runs, so the child could not ask either; start the run with --approval-mode");
  if (parent.gate.toolNames !== undefined) return refuse("this run's approvals name particular tools (--approve-tools), which a mode cannot be compared with; use --approval-mode");
  const asked = approvalModeGatedClasses(mode) ?? new Set<ActionClass>();
  const missing = [...(parent.gate.gatesClasses ?? new Set(ACTION_CLASSES))].filter(cls => !asked.has(cls));
  if (missing.length > 0) return refuse(`that mode does not ask about ${missing.join(", ")}, which this run asks about`);
  const exempt = (parent.gate.exemptToolNames ?? []).filter(tool => approvalModeExemptTools(mode).includes(tool));
  return { ok: true, approvalMode: mode, gate: { ...parent.gate, mode, gatesClasses: asked, exemptToolNames: exempt,
    ...(mode === "refuse" ? { refuses: true as const } : {}) } };
}

export function childDefinitionLimits(binding: AgentDefinitionBinding | undefined, parent: ParentLimits): ChildLimits {
  const same: ChildLimits = { ok: true, approvalMode: parent.approvalMode, gate: parent.gate };
  if (binding === undefined) return same;
  if (binding.model !== undefined && binding.model !== parent.model) {
    return { ok: false, reason: `agent definition "${binding.name}" names model ${binding.model}, but this run uses ${parent.model}; a child always runs on its parent's model` };
  }
  if (binding.permissionMode === undefined || binding.permissionMode === parent.approvalMode) return same;
  return stricterMode(binding.name, binding.permissionMode, parent);
}
