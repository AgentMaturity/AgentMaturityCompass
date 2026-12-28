import { callActionClass } from "../tools/builtin/applyPatchParse.js";
import type { ToolSchema } from "../llm/request/requestSpec.js";
import { aliasConflict, settledArguments } from "../tools/toolArguments.js";
import { EXCLUSIVE_CLASSES, type ToolPipeline } from "../tools/toolPipeline.js";
import type { ToolRegistry } from "../tools/toolRegistry.js";
import type { ToolOutcome as PipelineOutcome } from "../tools/toolTypes.js";
import type { AgentToolSeam, ToolCallOutcome, ToolCallRequest } from "./toolSeam.js";
import { modelFacingDenialReason } from "./commandHookEvents.js";

/** Not writes (so not under the pipeline's write lock), but run one at a time in a step unless the tool says otherwise. */
const SERIAL_BY_DEFAULT: ReadonlySet<string> = new Set(["NETWORK_EXTERNAL", "DATA_EXPORT"]);

/**
 * The loop's tool seam, backed by the P4.1 pipeline.
 *
 * This is the wire that makes Phase 4 load-bearing. Until it existed, the
 * pipeline, the process substrate, the built-in tools, the sandbox and Code
 * Mode were all correct, all tested, and all reachable only from tests — the
 * loop still offered `echoTool`, whose own header says it is "a demonstration
 * tool with side effects, mounted before the pipeline that governs side
 * effects exists".
 *
 * The seam was designed for this: `AgentToolSeam` already splits ORDER and
 * EVIDENCE (the loop's job) from EXECUTION (the pipeline's), and
 * `ToolCallRequest` already carries `parentToken` for a Code Mode sub-call. So
 * there is nothing to reshape here, only to connect.
 */

export interface PipelineToolSeamInit {
  readonly registry: ToolRegistry;
  readonly pipeline: ToolPipeline;
  readonly agentId: string;
  /** The copy of the folder that the chat works in (src/tools/chatCopy.ts). */
  readonly folderCopy?: string | undefined;
  /** Waits until a person has answered the question about a command that was started in the background. */
  readonly answered?: (startCallId: string, signal: AbortSignal) => Promise<void>;
}

/**
 * What an unknown outcome's content starts with, before the tool's output: said to the model, so it does not retry on its
 * own an effect that may already have happened. The redacting session sets exactly these aside (P2-02).
 */
export const OUTCOME_UNKNOWN_NOTICES = Object.freeze([
  "[amc] outcome unknown: the action may have taken effect. It is not retried automatically. ",
  "[amc] outcome unknown: the action may have taken effect. It is not retried automatically; it stays unreconciled. "
] as const);

/**
 * Map a pipeline outcome onto the loop's four independent facts.
 *
 * A journaled call (P1-03) reports its receipt, not the signal: CANCELLED only for a `cancelled` receipt, so a call
 * aborted after `started` is OK, ERROR or TOOL_OUTCOME_UNKNOWN. Its effect may have happened.
 */
function toLoopOutcome(outcome: PipelineOutcome, aborted: boolean): ToolCallOutcome {
  const state = outcome.action?.state;
  // A cancellation control can finish with explicit unknown cleanup after its caller aborts.
  if (state === undefined ? aborted && outcome.effect !== "unknown" : state === "cancelled") {
    return { outcome: "CANCELLED", content: "", exitCode: null, timedOut: false, denied: false };
  }
  if (outcome.denied === null && (state === "outcome_unknown" || state === "started"
    || (state === undefined && outcome.effect === "unknown"))) {
    return {
      outcome: "TOOL_OUTCOME_UNKNOWN",
      content: `${OUTCOME_UNKNOWN_NOTICES[state === undefined ? 0 : 1]}${outcome.output}`,
      exitCode: outcome.exitCode,
      timedOut: outcome.timedOut,
      denied: false
    };
  }
  if (outcome.denied !== null) {
    return {
      outcome: "DENIED",
      // The reason reaches the model. A model told only "denied" retries the
      // same call; one told which stage refused it, and why, can change course.
      content: `[amc] ${outcome.denied.stage} denied: ${modelFacingDenialReason(outcome.denied)}`, // HP-28: a hook's words fenced
      exitCode: outcome.exitCode,
      timedOut: outcome.timedOut,
      denied: true
    };
  }
  return {
    outcome: outcome.ok ? "OK" : "ERROR",
    content: outcome.output,
    exitCode: outcome.exitCode,
    timedOut: outcome.timedOut,
    denied: false,
    ...(outcome.pictures === undefined ? {} : { pictures: outcome.pictures })
  };
}

/** The model's arguments as a JSON object, or the reason they are not one. */
function parseArguments(rawArguments: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(rawArguments === "" ? "{}" : rawArguments);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TypeError("arguments must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

export function pipelineToolSeam(init: PipelineToolSeamInit): AgentToolSeam {
  return {
    supportsEffectGuard: true,
    prepareStep: context => init.registry.prepareStep({ ...context, agentId: init.agentId }),

    authorizationIntent(request: ToolCallRequest) {
      let args: Record<string, unknown>;
      try {
        args = parseArguments(request.rawArguments);
      } catch {
        return null; // `execute` answers unparseable arguments with an ERROR; there is nothing to approve.
      }
      return init.pipeline.authorizationIntent({ name: request.toolName, agentId: init.agentId, arguments: args, requestedMode: "EXECUTE", parentToken: request.parentToken });
    },

    async denialBeforeApproval(request: ToolCallRequest, gated = true) {
      let args: Record<string, unknown>;
      try {
        args = parseArguments(request.rawArguments);
      } catch {
        return null;
      }
      const denied = await init.pipeline.denialBeforeApproval({ name: request.toolName, agentId: init.agentId, arguments: args,
        requestedMode: "EXECUTE", parentToken: request.parentToken, callId: request.callId, signal: request.signal }, gated);
      return denied;
    },

    coerceArguments(request: ToolCallRequest) {
      let args: Record<string, unknown>;
      try {
        args = parseArguments(request.rawArguments);
      } catch {
        return null; // `execute` answers unparseable arguments with an ERROR.
      }
      const definition = init.registry.visible(init.agentId).get(request.toolName);
      const conflict = aliasConflict(definition, args);
      if (conflict !== null) return { refusal: conflict };
      const coerced = settledArguments(definition, request.toolName, args, init.folderCopy);
      return coerced === null ? null : { rawArguments: JSON.stringify(coerced.arguments), coercions: coerced.coercions };
    },

    bindApprovalGate(gate) {
      init.pipeline.bindApprovalGate(gate);
    },

    signedRule(request: ToolCallRequest) {
      try { return init.pipeline.signedRule({ name: request.toolName, agentId: init.agentId, arguments: parseArguments(request.rawArguments), parentToken: request.parentToken }); }
      catch { return null; }
    },

    needsPerson(toolName: string) {
      return init.pipeline.needsPerson(toolName, init.agentId);
    },

    actionClassOf(toolName: string, rawArguments?: string) {
      const declared = init.registry.visible(init.agentId).get(toolName)?.actionClass ?? null;
      if (!declared || toolName !== "apply_patch" || rawArguments === undefined) return declared;
      try { return callActionClass(toolName, declared, parseArguments(rawArguments)); }
      catch { return null; }
    },

    schemas(): readonly ToolSchema[] | null {
      const visible = [...init.registry.offered(init.agentId).values()];
      const offered = visible
        // A tool with no published schema cannot be called correctly, so it is
        // omitted rather than advertised uncallably. Registering without one is
        // how a tool stays available to other code but not to the model.
        .filter((tool) => tool.parameters !== undefined)
        .map((tool): ToolSchema => ({
          name: tool.name,
          ...(tool.modelAlias === undefined ? {} : { modelAlias: tool.modelAlias }),
          description: tool.description,
          parameters: tool.parameters as Record<string, unknown>
        }));
      return offered.length > 0 ? offered : null;
    },

    executionMode(request: ToolCallRequest): "parallel" | "exclusive" {
      const tool = init.registry.visible(init.agentId).get(request.toolName);
      // An unknown tool is exclusive: it is about to fail, and letting it
      // overlap buys nothing while making the failure harder to place.
      if (!tool) return "exclusive";
      if (EXCLUSIVE_CLASSES.has(tool.actionClass)) return "exclusive";
      // A call that leaves the machine may change remote state; only its author can say overlapping is safe (EXT-25).
      return tool.concurrency ?? (SERIAL_BY_DEFAULT.has(tool.actionClass) ? "exclusive" : "parallel");
    },

    async execute(request: ToolCallRequest): Promise<ToolCallOutcome> {
      if (request.signal.aborted) {
        return { outcome: "CANCELLED", content: "", exitCode: null, timedOut: false, denied: false };
      }

      let args: Record<string, unknown>;
      try {
        args = parseArguments(request.rawArguments);
      } catch (error: unknown) {
        // The model produced something unparseable. That is an ERROR the model
        // can correct, never a DENIED — policy did not refuse this, and saying
        // it did would credit the guards with catching a syntax mistake.
        return {
          outcome: "ERROR",
          content: `[amc] could not parse arguments for "${request.toolName}": ${
            error instanceof Error ? error.message : String(error)
          }`,
          exitCode: null,
          timedOut: false,
          denied: false
        };
      }

      try {
        const outcome = await init.pipeline.execute({
          name: request.toolName,
          agentId: init.agentId,
          arguments: args,
          requestedMode: "EXECUTE",
          callId: request.callId,
          parentToken: request.parentToken,
          signal: request.signal,
          ownerStep: { sessionId: request.sessionId, turn: request.turn, step: request.step, callId: request.callId },
          ...(request.beforeEffect === undefined ? {} : { beforeEffect: request.beforeEffect }),
          ...(request.argumentCoercions === undefined ? {} : { argumentCoercions: request.argumentCoercions }),
          ...(request.argumentRefusal === undefined ? {} : { argumentRefusal: request.argumentRefusal }),
          ...(request.authority === undefined ? {} : { authority: request.authority }),
          ...(request.refusedBeforeApproval === undefined ? {} : { refusedBeforeApproval: request.refusedBeforeApproval })
        });
        if (request.toolName === "job_start") await init.answered?.(request.callId, request.signal);
        return toLoopOutcome(outcome, request.signal.aborted);
      } catch (error: unknown) {
        // The pipeline itself threw — a lossy-argument refusal, say. The loop
        // must still be answered: an unanswered call is a dangling row the log
        // cannot close.
        return {
          outcome: "ERROR",
          content: `[amc] ${request.toolName} could not be executed: ${
            error instanceof Error ? error.message : String(error)
          }`,
          exitCode: null,
          timedOut: false,
          denied: false
        };
      }
    }
  };
}
