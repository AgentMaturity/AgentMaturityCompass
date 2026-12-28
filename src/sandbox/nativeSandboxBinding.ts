import { statSync } from "node:fs";
import { insideWorkspace } from "../tools/builtin/fsTools.js";
import type { ToolDefinition as SignedToolDefinition } from "../toolhub/toolsSchema.js";
import { selectedToolDefinitionFor } from "../tools/toolPipeline.js";
import { bashTool, outputBytes, type BashToolDeps } from "../tools/builtin/bashTool.js";
import type { ToolDefinition, ToolExecution } from "../tools/toolTypes.js";
import { withCommandHome } from "./commandHome.js";
import { sessionEgressNarrowing, watchedNetwork } from "./egress/sessionEgress.js";
import { allowInSignedRules } from "./egress/shellEgressProxy.js";
import { shellFence } from "./fencedRun.js";
import { runRemoteShell } from "./remoteExecution.js";
import { SandboxRunner } from "./sandboxRunner.js";
import type { SandboxOutcome, ShellEgressRow } from "./sandboxTypes.js";

declare const permitBrand: unique symbol;
/** Opaque in-process evidence of the exact confined definition, never a caller flag. */
export interface NativeSandboxValidationPermit { readonly [permitBrand]: true }
interface Admission {
  readonly workspace: string;
  readonly tool: SignedToolDefinition;
  readonly args: Readonly<Record<string, unknown>>;
  readonly policySha256: string;
  readonly toolJson: string;
  readonly executionJson: string;
  readonly signal: AbortSignal | undefined;
}
const permits = new WeakMap<NativeSandboxValidationPermit, Admission>();
const bindings = new WeakMap<ToolDefinition, {
  readonly workspace: string;
  readonly admissions: WeakMap<ToolExecution, NativeSandboxValidationPermit>;
}>();
/**
 * Platforms with an admitted shell backend: Bubblewrap on Linux for either
 * kind, Seatbelt on macOS unless the signed kind is the Linux-only `linux-bwrap`.
 */
function platformAdmits(tool: SignedToolDefinition): boolean {
  return process.platform === "linux" || (process.platform === "darwin" && tool.nativeSandbox?.kind !== "linux-bwrap");
}
function executionJson(execution: ToolExecution): string {
  return JSON.stringify([execution.token, execution.callId, execution.rootCallId, execution.name,
    execution.agentId, execution.workspace, execution.actionClass, execution.requestedMode,
    execution.effectiveMode, execution.parentToken, execution.arguments]);
}

/** Called by the signed allowlist guard with the actual visible registry definition. */
export function admitNativeSandboxPolicy(
  definition: ToolDefinition | undefined, execution: ToolExecution,
  tool: SignedToolDefinition, policySha256: string
): NativeSandboxValidationPermit | undefined {
  const binding = definition && bindings.get(definition);
  if (!binding || selectedToolDefinitionFor(execution) !== definition || !platformAdmits(tool) || execution.workspace !== binding.workspace ||
      execution.name !== "bash" || execution.actionClass !== "WRITE_HIGH" ||
      tool.name !== "bash" || tool.actionClass !== "WRITE_HIGH" || tool.context?.kind === "mcp" ||
      !/^[a-f0-9]{64}$/.test(policySha256)) return undefined;
  const permit = Object.freeze({}) as NativeSandboxValidationPermit;
  permits.set(permit, { workspace: binding.workspace, tool, args: execution.arguments, policySha256,
    toolJson: JSON.stringify(tool), executionJson: executionJson(execution), signal: execution.signal });
  binding.admissions.set(execution, permit);
  return permit;
}

/** A serialized/forged permit, copied arguments, or changed signed entry never matches. */
export function nativeSandboxPermitMatches(permit: NativeSandboxValidationPermit | undefined,
  workspace: string, tool: SignedToolDefinition, args: Readonly<Record<string, unknown>>): boolean {
  const admission = permit && permits.get(permit);
  return !!admission && platformAdmits(tool) && admission.workspace === workspace &&
    admission.tool === tool && admission.args === args && admission.toolJson === JSON.stringify(tool);
}

/**
 * Own the actual launcher and freeze the definition. No injected body, backend,
 * platform assertion, or unconfined fallback can acquire this private binding.
 */
export function createNativeSandboxBash(options: {
  readonly workspace: string;
  readonly onOutput?: (execution: ToolExecution, stream: "stdout" | "stderr", text: string) => void;
  readonly scrubValues?: readonly string[];
  readonly onRun?: BashToolDeps["onRun"];
  readonly fullCapture?: BashToolDeps["fullCapture"];
  readonly hasJobs?: BashToolDeps["hasJobs"];
  readonly limits?: BashToolDeps["limits"];
  readonly record: (execution: ToolExecution, outcome: SandboxOutcome) => void;
  /** Whether the web sites are closed for this chat now (src/enforce/ownChatInput.ts). */
  readonly closesSites?: () => boolean;
  /** Records each egress proxy decision; without it a signed egress allowlist refuses the call. */
  readonly recordEgress?: (execution: ToolExecution, row: ShellEgressRow) => void;
}): ToolDefinition {
  const { workspace, record, recordEgress } = options;
  const scrubValues = Object.freeze([...(options.scrubValues ?? [])]);
  const admissions = new WeakMap<ToolExecution, NativeSandboxValidationPermit>();
  const tool: ToolDefinition = Object.freeze(bashTool({ scrubValues, onRun: options.onRun, fullCapture: options.fullCapture, hasJobs: options.hasJobs, limits: options.limits, runConfined: async (execution, command, timeoutMs, cwd, capture) => {
    const permit = admissions.get(execution);
    admissions.delete(execution);
    const admission = permit && permits.get(permit);
    let outcome: SandboxOutcome, dispatched = false;
    try {
      if (!admission || selectedToolDefinitionFor(execution) !== tool || executionJson(execution) !== admission.executionJson || execution.signal !== admission.signal ||
          !nativeSandboxPermitMatches(permit, workspace, admission.tool, execution.arguments)) {
        throw new Error("Native shell requires its unchanged confined tool binding and signed policy admission.");
      }
      // Lazy imports avoid making policy validation depend on its own loader.
      // Repeat ordinary constraints here as well: obtaining a binding is not
      // permission to bypass path, argv, binary, or host checks.
      const { validateToolRequest } = await import("../toolhub/toolhubValidators.js");
      const verdict = validateToolRequest({ workspace, tool: admission.tool, args: execution.arguments,
        nativeSandboxPermit: permit });
      if (!verdict.ok) throw new Error(`Native shell policy refused: ${verdict.reason ?? "unknown reason"}`);
      const { nativeShellSandboxPolicy } = await import("./nativeSandboxPolicy.js"), { commitNames } = await import("./commitName.js"), { gitForLooking } = await import("../rules/keptNames.js");
      if (executionJson(execution) !== admission.executionJson || execution.signal !== admission.signal) throw new Error("Native shell execution changed after admission.");
      if (execution.signal?.aborted) throw new Error("Native shell was cancelled before dispatch.");
      const policy = { ...nativeShellSandboxPolicy(workspace, timeoutMs, execution.signal, scrubValues, admission.policySha256),
        egressScope: { workspace, agentId: execution.agentId }, outputBytes: outputBytes(options.limits),
        // A rule may have narrowed this session's list; it can only remove hosts (sessionEgress.ts).
        egressNarrowing: [...(options.closesSites?.() === true ? [[]] : []), ...sessionEgressNarrowing(execution.ownerStep?.sessionId)],
        egressHowToAllow: allowInSignedRules,
        // A background job's buffer and the call's full capture (HL-20) both receive the same scrubbed text.
        ...(options.onOutput || capture ? { onOutput: (stream: "stdout" | "stderr", text: string) => { options.onOutput?.(execution, stream, text); capture?.(stream, text); } } : {}),
        ...(recordEgress ? { onEgress: (row: ShellEgressRow) => recordEgress(execution, row) } : {}) };
      // Policy preparation awaits imports; a directory replaced during that time cannot escape the workspace.
      if (insideWorkspace(workspace, cwd).full !== cwd || !statSync(cwd).isDirectory()) {
        throw new Error("Shell workdir changed during admission; review and retry the call.");
      }
      // HP-17: the signed policy alone may send the admitted command to a remote execution backend instead.
      const remote = admission.tool.nativeSandbox?.remote;
      dispatched = true;
      if (remote !== undefined) outcome = await runRemoteShell(remote, { script: command, workspace, cwd, policy });
      else {
        // Backends use their cwd as the mount root. Keep that root and change only the command's directory.
        // Exit on a failed cd before any part of the original shell script can run.
        const script = execution.arguments.workdir === undefined ? command : `cd '${cwd.replaceAll("'", "'\\''")}' || exit\n${command}`;
        outcome = await withCommandHome(workspace, policy.readDeny ?? [], extra => new SandboxRunner({ backends: [shellFence()] }).run(["/bin/sh", "-c", script], workspace, { ...policy, ...(policy.onEgress ? watchedNetwork(policy) : {}), ...extra,
          toolNames: { ...policy.toolNames, ...extra.toolNames, ...commitNames(workspace), ...gitForLooking(execution.signedRule) } }));
      }
    } catch (error) {
      outcome = { confined: false, backend: "none", failure: { kind: "runner-failure",
        reason: error instanceof Error ? error.message : "The native shell policy or launcher did not finish; execution and confinement are unconfirmed." },
        exitCode: null, timedOut: false, cancelled: execution.signal?.aborted ?? false, stdout: "", stderr: "", writableRoots: [], treeExitProven: false, ...(dispatched ? {} : { notStarted: true as const }) };
    } finally {
      if (permit) permits.delete(permit);
    }
    record(execution, outcome);
    return outcome;
  }}));
  bindings.set(tool, { workspace, admissions });
  return tool;
}
