import type { AgentToolset } from "../agent/agentToolset.js";
import { isGated } from "../agent/approvalGate.js";
import type { RunLimits } from "../agent/runLimits.js";
import type { AgentToolSeam, ToolCallRequest } from "../agent/toolSeam.js";
import type { ApprovalGateChoice } from "../cli-agent-options.js";
import { hooksStandHere } from "../extensions/personHooks.js";
import type { ShadowAdmission } from "../lifecycle/admitNativeUpdate.js";
import { reserveShadowRun, type PreparedShadow, type ShadowReservation } from "../lifecycle/canaryShadow.js";
import { containedExists } from "../utils/containedFs.js";
import type { ToolDenial } from "../tools/toolTypes.js";
import type { ActionClass } from "../types.js";

/**
 * HP-42 shadow run inside `agent-loop run`. The run options are the candidate's own, parsed by the same command, and
 * admission proves the composition is the candidate version. This adds the no-live-effects rules:
 * - compositions with effects outside the tool pipeline are refused before anything is read or started (hooks,
 *   extensions, MCP, delegation, goal rounds, workflows, validation commands, resume, fork, steering, images, audio);
 * - every tool call is denied with one fixed refusal, recorded by the tool pipeline as a guard denial, except four
 *   workspace reads whose bodies were checked to have no effect (no network, process, file write or memory write);
 *   no tool is hidden, so the offered tool schemas and the version digest stay the candidate's.
 */
const SHADOW_GUARD = "canary-shadow";
const REFUSAL = "not run: this is a shadow run of a canary candidate, which runs no tool with an effect";
/**
 * fs.read, ls, glob and grep read inside the workspace (grep and glob in a worker thread). Their only process spawn is the
 * confined search for an eval attempt's file boundary, which a shadow run never sets. Everything else is denied,
 * including READ_ONLY tools with effects: delegate, workflow, run_code, job_kill, ask_user, todo, plan, skill.load.
 */
const SHADOW_READS: ReadonlySet<string> = new Set(["fs.read", "ls", "glob", "grep"]);
/**
 * The only run options a shadow run accepts: route, budget, prompt-profile, tool-mode and approval-gate settings, none of
 * which has an effect outside the tool pipeline. Every other option set to anything but false (images, audio, validation,
 * extensions, MCP, delegation, goal rounds, workflows, resume, fork, steering, trust recording, shell opt-in, web search,
 * listings, and any option added later) is refused, so a new option fails closed until it is reviewed and listed here.
 */
const SHADOW_SAFE_OPTIONS: ReadonlySet<string> = new Set(["agent", "stream", "provider", "model", "baseUrl", "credential", "credentialsHome",
  "credentialsFile", "maxTokens", "effort", "thinking", "reasoningEffort", "thinkingBudget", "cacheRetention", "maxRetries", "retryMaxDelay",
  "retryMaxProviderDelay", "patience", "maxSteps", "contextWindow", "compactThreshold", "keepRecentSteps", "autoSummary", "autoCompact", "tools", "toolMode", "preset",
  "presetCompositionSha256", "failFirst", "thinkMs", "cancelAfter", "persona", "missionContext", "approveTools", "approveRisk", "approvalMode",
  "outputFormat", "verifyOnStop", "plan", "stop", "leaseFile", "json"]);
const flagOf = (key: string): string => key === "delegate" ? "--delegate (or a preset that delegates)"
  : `--${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`;

export interface ShadowRun {
  readonly sessionId: string;
  /** The baseline's recorded first-turn input, sent exactly; stdin, positional text and skill expansion are not read. */
  readonly input: string;
  /** Throws when these run options could have an effect a shadow run cannot deny. */
  admit(opts: object, promptParts: readonly string[], agentId: string, workspace: string): void;
  /** Throws unless the text the run will send is exactly the recorded input, with no skill or command expansion. */
  assertInput(prompt: string, loadedSkill: unknown): void;
  /** Places the deny guard on the toolset before any dispatch; throws for a tool mode the guard cannot govern. */
  guardTools(toolMode: string, toolset: AgentToolset | null, seam: AgentToolSeam | null, gate: ApprovalGateChoice | undefined): AgentToolSeam | null;
  /** Writes the start row (the reservation) and returns the composed turn's shadow options; runs just before composition. */
  turn(runLimits: RunLimits | undefined): { shadow: ShadowAdmission; runLimits: RunLimits; verifyOnStop: false };
  /** The reservation `turn` wrote, or null when the run stopped before composition and nothing was reserved. */
  reservation(): ShadowReservation | null;
}

export function shadowRunFor(prepared: PreparedShadow): ShadowRun {
  let reserved: ShadowReservation | null = null;
  return {
    sessionId: prepared.shadowSessionId,
    input: prepared.input,
    admit(opts, promptParts, agentId, workspace) {
      if (agentId !== prepared.agentId) throw new Error(`The run options select agent ${agentId}; this shadow run is for ${prepared.agentId}.`);
      if (promptParts.length > 0) throw new Error("A shadow run sends the baseline session's recorded input; give no prompt after --.");
      const values = opts as Record<string, unknown>;
      const refused = Object.keys(values).filter(key => values[key] !== undefined && values[key] !== false && !SHADOW_SAFE_OPTIONS.has(key)).map(flagOf);
      if (refused.length > 0) throw new Error(`A shadow run cannot use ${refused.join(", ")}: no tool guard can keep its effects out. Nothing was run.`);
      if (hooksStandHere(workspace) !== null) {
        throw new Error("A shadow run cannot run in a workspace with a hooks file (.amc/hooks.json), or where your hooks for all folders are on: hook commands run outside the tool guard. Nothing was run.");
      }
      // Guard denials are published to configured connectors, which sends shadow events out of the workspace.
      if (containedExists(workspace, ".amc/integrations.yaml")) {
        throw new Error("A shadow run cannot run in a workspace with connectors (.amc/integrations.yaml): its denials would be sent to them. Nothing was run.");
      }
    },
    assertInput(prompt, loadedSkill) {
      if (prompt !== prepared.input || loadedSkill !== undefined) {
        throw new Error("The recorded input would load a skill or expand a command, so it would not be sent exactly. Nothing was run.");
      }
    },
    guardTools(toolMode, toolset, seam, gate) {
      if (toolMode === "none" && seam === null) return null;
      if (toolMode !== "workspace" || toolset === null || seam === null) {
        throw new Error(`A shadow run needs --tools workspace or none; ${toolMode} tools are not governed by the tool pipeline guard. Nothing was run.`);
      }
      // Reads that a configured approval gate or the agent's own rules would put to a person are denied too: nothing in a shadow run asks anyone.
      const allowed = (name: string, actionClass: ActionClass | null): boolean => SHADOW_READS.has(name) && actionClass === "READ_ONLY"
        && (gate === undefined || !isGated(gate, name, actionClass)) && (seam.needsPerson?.(name) ?? null) === null;
      // Backstop for every pipeline dispatch, sub-calls from a program included.
      toolset.registry.guard(SHADOW_GUARD, execution => allowed(execution.name, execution.actionClass) ? undefined : REFUSAL);
      const denial = (request: ToolCallRequest): ToolDenial | null =>
        allowed(request.toolName, seam.actionClassOf?.(request.toolName) ?? null) ? null : { stage: "guard", guardLabel: SHADOW_GUARD, reason: REFUSAL };
      // Decided before the approval gate asks anyone and before the pipeline runs any guard or hook; the pipeline then
      // records the refusal as the call's guard denial, and the effect guard refuses again at the effect boundary.
      return { ...seam, supportsEffectGuard: true,
        denialBeforeApproval: async (request, gated) => denial(request) ?? await seam.denialBeforeApproval?.(request, gated) ?? null,
        execute: request => {
          const refused = denial(request);
          return seam.execute(refused === null ? request : { ...request, refusedBeforeApproval: refused, beforeEffect: () => refused.reason });
        } };
    },
    turn(runLimits) {
      if (reserved !== null) throw new Error("A shadow run composes one turn.");
      reserved = reserveShadowRun(prepared);
      const maxTotalTokens = Math.min(runLimits?.maxTotalTokens ?? reserved.reservedTokens, reserved.reservedTokens);
      return { shadow: { planId: prepared.plan.planId, candidateVersionDigest: prepared.plan.candidateVersionDigest, baselineSessionId: prepared.baselineSessionId },
        runLimits: { ...runLimits, maxTurns: Math.min(runLimits?.maxTurns ?? 1, 1), maxTotalTokens }, verifyOnStop: false };
    },
    reservation: () => reserved
  };
}
