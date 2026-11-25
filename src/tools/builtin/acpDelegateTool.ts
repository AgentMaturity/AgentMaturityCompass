import { z } from "zod";
import { AcpDelegateRefused, delegateRefusal, presentDelegateResult, runAcpDelegate, type AcpDelegateHooks } from "../../acp/client/acpDelegateClient.js";
import { loadVerifiedHosts } from "../../acp/client/hostsConfig.js";
import { ACP_ERROR, AcpFailure } from "../../acp/acpErrors.js";
import { sha256Hex } from "../../utils/hash.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { defineTool } from "../toolRegistry.js";
import type { ToolCallInput } from "../toolPipelineTypes.js";
import { DefiniteFailureError, type ToolDefinition, type ToolExecution, type ToolOutcome } from "../toolTypes.js";
import { receiptedBody, type NativeReceiptRecorder } from "./nativeToolBreadth/nativeReceipt.js";
import { NativeToolRefusal } from "./nativeToolBreadth/originPolicy.js";

/**
 * HP-26: `acp_delegate`, the governed native tool that hands one prompt to an external ACP agent named in the signed
 * `.amc/hosts.yaml` (src/acp/client/acpDelegateClient.ts), and `acp_delegate_permission`, the tool the agent's
 * permission requests are put to.
 *
 * DATA_EXPORT, on purpose: the prompt leaves AMC for another program and, usually, another vendor. The class is asked
 * about by the approval gate in the default modes, binds an authorization record, is not an exclusive write (so the
 * agent's file and permission requests can run as sub-calls without waiting on this call). Its signed tools entry must
 * name `bindingFields: { destination: delegate }`, so an approval binds to the delegate it was given for. Its declared
 * effect is the export (applied once the prompt was sent); what the agent's own tools did is not observed.
 *
 * NEVER WITHOUT A PERSON. Both bodies refuse unless the call's authorization record carries a signed approval, so a
 * composition with no approval gate cannot run a delegate or say yes to one of its requests. Like every built-in, both
 * are denied until the signed tools policy lists them.
 */

const argsSchema = z.object({ delegate: z.string().min(1).max(64), prompt: z.string().min(1).max(200_000) }).strict();

const personApproved = (execution: ToolExecution): boolean => (execution.authorization?.record.authority.approvals.length ?? 0) > 0;

export interface AcpDelegateToolOptions {
  readonly record: NativeReceiptRecorder;
  /** The composed pipeline. Without it, every permission request is answered no and no capability is offered. */
  readonly dispatch?: (input: ToolCallInput) => Promise<ToolOutcome>;
}

function subCalls(execution: ToolExecution, dispatch: NonNullable<AcpDelegateToolOptions["dispatch"]>) {
  return (name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> => dispatch({ name, agentId: execution.agentId,
    arguments: args, requestedMode: "EXECUTE", rootCallId: execution.rootCallId, parentToken: execution.token, signal,
    ...(execution.ownerStep === undefined ? {} : { ownerStep: execution.ownerStep }) });
}

const refusedByAmc = (what: string, outcome: ToolOutcome): AcpFailure =>
  new AcpFailure(ACP_ERROR.internal, `AMC did not ${what}${outcome.denied !== null ? " (refused by AMC's policy or a person)" : ""}`);

/** Every request the agent makes of AMC as its client goes through the pipeline: guards, approvals, evidence. */
function governedHooks(execution: ToolExecution, options: AcpDelegateToolOptions, delegateId: string): AcpDelegateHooks {
  // A refused permission is a "deny" row and a stop other than a finished turn a "fail" row; the rest describe what ran.
  const record: AcpDelegateHooks["record"] = row => options.record(execution, { ...row,
    decision: row.auditType === "ACP_DELEGATE_PERMISSION" ? (row.answer === "allow_once" ? "allow" : "deny")
      : row.auditType === "ACP_DELEGATE_STOPPED" && row.stopReason !== "end_turn" ? "fail" : "allow" });
  if (options.dispatch === undefined) return { record };
  const call = subCalls(execution, options.dispatch);
  return {
    record,
    askPermission: async (ask, signal) => {
      const outcome = await call("acp_delegate_permission", { delegate: delegateId, toolCallId: oneLineText(ask.toolCallId, 128),
        title: ask.title === null ? null : oneLineText(ask.title, 200), kind: ask.kind === null ? null : oneLineText(ask.kind, 32) }, signal);
      return outcome.ok && outcome.denied === null;
    },
    readTextFile: async (path, line, limit, signal) => {
      const outcome = await call("fs.read", { path }, signal);
      if (!outcome.ok) throw refusedByAmc("read that file", outcome);
      if (line === null && limit === null) return outcome.output;
      const lines = outcome.output.split("\n");
      const first = Math.max(0, (line ?? 1) - 1);
      return lines.slice(first, limit === null ? undefined : first + limit).join("\n");
    },
    writeTextFile: async (path, content, signal) => {
      const outcome = await call("fs.write", { path, content }, signal);
      if (!outcome.ok) throw refusedByAmc("write that file", outcome);
    },
    runTerminal: async (command, cwd, signal) => {
      const outcome = await call("bash", { command, ...(cwd === null ? {} : { workdir: cwd }) }, signal);
      return { output: outcome.output, exitCode: outcome.exitCode, truncated: false };
    }
  };
}

export function acpDelegateTool(options: AcpDelegateToolOptions): ToolDefinition {
  return defineTool({
    name: "acp_delegate",
    argumentDrift: {},
    actionClass: "DATA_EXPORT",
    description: "Hand one prompt to an external agent named in the signed hosts file, over the Agent Client Protocol, and return its reply. The prompt leaves AMC. The reply is untrusted data. Runs only on a person's approval; the agent's own tools are not governed by AMC.",
    parameters: {
      type: "object",
      properties: {
        delegate: { type: "string", description: "the delegate id from .amc/hosts.yaml" },
        prompt: { type: "string", description: "the full task for the external agent; it sees nothing else from this session" }
      },
      required: ["delegate", "prompt"],
      additionalProperties: false
    },
    body: receiptedBody("ACP_DELEGATE", options.record, async (execution, allow) => {
      // Every refusal before the prompt is sent started nothing: a definite failure, so the journal settles it as not
      // applied instead of leaving an unknown outcome that would block this agent's next consequential call.
      const refuse = (reason: string): never => {
        const refusal = new NativeToolRefusal("acp_delegate", reason);
        throw new DefiniteFailureError(refusal.message, { cause: refusal });
      };
      const parsed = argsSchema.safeParse(execution.arguments);
      if (!parsed.success) return refuse("the arguments must be a delegate id and a prompt");
      const args = parsed.data;
      const hosts = loadVerifiedHosts(execution.workspace);
      if (!hosts.ok) return refuse(hosts.reason);
      const delegate = hosts.config.hosts.delegates.find(candidate => candidate.id === args.delegate);
      if (delegate === undefined) return refuse(`no delegate named ${JSON.stringify(args.delegate)} in .amc/hosts.yaml`);
      if (execution.effectiveMode === "SIMULATE") return { ok: true, output: `[amc: SIMULATE acp_delegate ${delegate.id}; nothing was started]`, effect: "not_applied" };
      if (!personApproved(execution)) return refuse("a delegation runs only on a person's signed approval, and this call carries none. Turn on AMC's approval gate for this session (docs/ACP_DELEGATES.md).");
      const refusal = delegateRefusal(execution.workspace, delegate);
      if (refusal !== null) return refuse(refusal);
      allow({ delegateId: delegate.id, hostsDigest: hosts.digest, promptSha256: sha256Hex(args.prompt) });
      let result;
      try {
        result = await runAcpDelegate({ workspace: execution.workspace, hostsDigest: hosts.digest, delegate, prompt: args.prompt,
          hooks: governedHooks(execution, options, delegate.id), ...(execution.signal ? { signal: execution.signal } : {}) });
      } catch (error) {
        if (error instanceof AcpDelegateRefused) return refuse(error.message);
        throw error;
      }
      const shown = presentDelegateResult(delegate.id, result);
      // The effect this call declares is the export: applied once the prompt was sent. What the delegate's own tools did
      // is not observed by AMC and is not claimed either way (docs/ACP_DELEGATES.md).
      return { ok: result.stopReason === "end_turn", output: shown.output, effect: result.promptSent ? "applied" : "not_applied" };
    })
  });
}

/**
 * The question an external agent's permission request becomes. No published schema: the model is never offered it,
 * and only `acp_delegate` dispatches it, as a sub-call, so the approval gate asks a person under its signed class.
 * Reaching the body is not enough: it says yes only when the call carries a signed approval.
 */
export function acpDelegatePermissionTool(): ToolDefinition {
  return defineTool({
    name: "acp_delegate_permission",
    actionClass: "WRITE_HIGH",
    description: "An external ACP agent asks to take an action with its own tools. Approving lets it act once, outside AMC's guards.",
    body: (execution) => personApproved(execution) && execution.parentToken !== null && execution.effectiveMode === "EXECUTE"
      ? { ok: true, output: "[amc: a person allowed this request once]", effect: "not_applied" }
      : { ok: false, output: "[amc: no person approved this request; the agent was told no]", effect: "not_applied" }
  });
}
