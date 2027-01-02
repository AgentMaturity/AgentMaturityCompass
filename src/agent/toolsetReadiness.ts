import { existsSync } from "node:fs";
import { actionPolicyPath } from "../governor/actionPolicyStore.js";
import { runtimeFirewallPolicyPath } from "../runtime/firewall.js";
import { childShellReadiness, nativeShellReadiness, type ExplicitShellOptIn, type NativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { measureProcessConfinement, processConfinementReason, processIsConfined, type ConfinementMeasurement } from "../sandbox/processConfinement.js";
import { SandboxRunner } from "../sandbox/sandboxRunner.js";
import { loadVerifiedToolsConfigSnapshot, type VerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { actionPolicyState, type ActionPolicyState } from "../tools/guards/actionPolicyGuard.js";
import { selectSupportedNativeTools, type NativeToolCapability } from "./nativeToolCapabilities.js";

/** Whether a workspace is ready for a governed agent (moved out of agentToolset.ts unchanged, so that file keeps room under its cap). */

/** What a workspace still needs before a governed agent can do anything. */
export interface ToolsetReadiness {
  readonly ready: boolean;
  /** One line per blocker, each naming the command that fixes it. */
  readonly blockers: readonly string[];
  /**
   * Whether THIS PROCESS is OS-confined. Gates Code Mode.
   *
   * Not the same question as {@link sandboxBackendAvailable}, and conflating
   * them is what let model-written code run unconfined on every Mac while the
   * system reported itself sandboxed.
   *
   * Derived from {@link confinement} by `processIsConfined`: true for the
   * measured verdict "confined" and for nothing else. An "unknown" measurement
   * is false here, so every consumer of this flag fails closed without having
   * to know the tri-state exists.
   */
  readonly confined: boolean;
  /** The measurement {@link confined} was derived from: verdict, the probe write, and why. */
  readonly confinement: ConfinementMeasurement;
  /** Whether this MACHINE has a sandbox backend at all. Reported to the operator. */
  readonly sandboxBackendAvailable: boolean;
  readonly sandboxReason: string | null;
  /**
   * Where the signed allowlist currently lets the agent write.
   *
   * Surfaced rather than widened. The shipped default is deliberately narrow,
   * and an operator who wants an agent editing a whole repository should widen
   * it on its own merits — but they cannot decide that without being told what
   * it is.
   */
  readonly writeScope: readonly string[];
  /** Whether `bash` is offered, and under what enforcement (P0-06). */
  readonly shell: NativeShellReadiness;
  /** Whether the signed list lets an AI run commands at all. {@link shell} only says how one would run. */
  readonly commandsOn: boolean;
  /** The signed Action Policy native calls meet (AXR-02); "not configured" means none is checked. */
  readonly actionPolicy: ActionPolicyState;
}

/**
 * The one-line confinement notice, in the words `amc init --coding` uses for the shell: file tools are bounded by the
 * signed policy (this process is not OS-confined), and the shell by its own sandbox when one is offered. Null when this
 * process is confined. The measured reason stays in `sandboxReason` (chat shows it in /status).
 */
export function toolsetConfinementNotice(readiness: Pick<ToolsetReadiness, "confined" | "sandboxBackendAvailable" | "shell">): string | null {
  if (readiness.confined) return null;
  const shell = !readiness.shell.offered ? "no shell is offered"
    : readiness.shell.boundary === null ? "the shell runs UNCONFINED, with your full user rights, because you opted in"
      : `shell commands run inside the ${readiness.shell.boundary} sandbox`;
  return `File tools are limited by AMC's signed policy, not by the operating system; ${shell}.${readiness.sandboxBackendAvailable ? "" : " This machine has no sandbox backend."}`;
}

/**
 * Check the two signed configs and the sandbox BEFORE running anything.
 *
 * Without this an operator's first `amc agent` in a fresh repo produces a wall
 * of denials — the firewall guard denies without a signed policy (ADR-0011),
 * the allowlist guard denies anything absent from a signed `tools.yaml` — and
 * the failure reads as broken tools rather than as unconfigured policy. Correct
 * for a regulated deployment; hostile as a first run. The fix is to say so
 * once, up front, naming the commands.
 */
export function checkToolsetReadiness(workspace: string, options: {
  readonly snapshot?: VerifiedToolsConfigSnapshot;
  readonly toolNames?: readonly string[];
  readonly additionalCapabilities?: readonly NativeToolCapability[];
  readonly unconfinedShell?: ExplicitShellOptIn;
  readonly parentShell?: NativeShellReadiness | null;
} = {}): ToolsetReadiness {
  const blockers: string[] = [];

  // The path helper, not a string literal: a check that drifts from the thing
  // it checks reports "ready" for a workspace that is not.
  if (!existsSync(runtimeFirewallPolicyPath(workspace))) {
    blockers.push("AMC has no working rules here yet, so an AI cannot use files in this folder. An owner can set up working rules — run: amc firewall enable");
  }

  const snapshot = options.snapshot ?? loadVerifiedToolsConfigSnapshot(workspace);
  const selected = selectSupportedNativeTools(snapshot, options.additionalCapabilities)
    .filter(tool => !options.toolNames || options.toolNames.includes(tool.name));
  if (!snapshot.signatureValid || !snapshot.config) {
    blockers.push(`tool allowlist is not verifiable (${snapshot.reason ?? "unknown reason"}) — inspect: amc tools verify`);
  } else if (selected.length === 0) {
    blockers.push("the signed tool allowlist grants no supported native capability with its exact name, action class and context — review .amc/tools.yaml, then run: amc tools sign");
  }

  const actionPolicy = actionPolicyState(workspace);
  if (actionPolicy === "untrusted") {
    blockers.push(existsSync(actionPolicyPath(workspace))
      ? "the Action Policy does not verify, so every governed call is denied — restore .amc/action-policy.yaml or re-sign it: amc policy action init"
      : "the Action Policy was removed after signing, so every governed call is denied — restore it from backup or run: amc policy action init");
  }

  // Every writing tool the policy scopes by path (fs.write, fs.edit, apply_patch, and any later one), not two names:
  // an operator told "writes are scoped to: (nothing)" while apply_patch can delete has been told something false.
  const writeScope = [...new Set(selected.filter(tool => (tool.actionClass === "WRITE_LOW" || tool.actionClass === "WRITE_HIGH")
    && (tool.allow?.paths?.length ?? 0) > 0).flatMap(tool => tool.allow?.paths ?? []))];

  const sandbox = new SandboxRunner();
  const backend = sandbox.select();
  // Measured once, here, and both `confined` and its reason derive from the
  // same measurement so they cannot disagree. Code Mode reads the derived flag.
  const confinement = measureProcessConfinement();
  const confinementReason = processConfinementReason(confinement);
  return {
    ready: blockers.length === 0,
    blockers,
    confined: processIsConfined(confinement),
    confinement,
    sandboxBackendAvailable: backend !== null,
    // The process measurement leads; the machine's missing backends are the
    // second, different fact an operator can act on.
    sandboxReason: backend === null
      ? `${confinementReason}; no sandbox backend on this machine: ${sandbox.unavailableReasons().join("; ")}`
      : confinementReason,
    writeScope,
    actionPolicy,
    shell: options.toolNames && !options.toolNames.includes("bash")
      ? { offered: false, decision: "refused", boundary: null, enforcement: "none", optInSource: null,
          reason: "This selection does not include a shell. No command can run through bash." }
      : options.parentShell === undefined ? nativeShellReadiness(workspace, options.unconfinedShell)
        : childShellReadiness(workspace, options.parentShell),
    commandsOn: selected.some(tool => tool.name === "bash")
  };
}
