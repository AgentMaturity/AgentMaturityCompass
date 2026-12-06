import { defineTool } from "../tools/toolRegistry.js";
import { isWorkflowLeaf, MAX_PLAN_NODES, parseWorkflowPlan, type WorkflowNode } from "./workflowPlan.js";
import { parallelWithin, runWorkflowPlan } from "./workflowRunner.js";
import { presentDelegateReply, type SubagentCapability } from "../agent/delegateTool.js";
import type { ToolDefinition, ToolExecution } from "../tools/toolTypes.js";

/**
 * `workflow` — run a declared plan of delegations (plan P6.1c).
 *
 * GRANTED TWICE, like `delegate`, and more load-bearing here. One call can spawn
 * up to {@link MAX_PLAN_NODES} delegations, so the INTEGRATOR composes the
 * capability into a toolset and the OPERATOR permits the tool in a signed
 * allowlist. Either party alone is not enough: a library switch should not be
 * able to turn on something that spends an operator's budget on a fan-out of
 * agents they did not start.
 *
 * WHY IT IS A PLAN AND NOT A SCRIPT. See ./workflowPlan.ts — a worker thread is
 * not a security boundary in Node and AMC cannot confine one, so a model-written
 * script would recreate the defect `d80cc212` fixed. A plan is JSON, and JSON
 * runs nothing.
 *
 * WHAT COMES BACK. `delegate` returns the child's words alone, because there is
 * exactly one child and anything else would put a runtime summary in front of
 * the model as though the child had written it. A workflow has many children, so
 * the answers are returned keyed by NODE ID — the model's own labels, from the
 * plan it authored, which is returning the shape it asked for rather than adding
 * framing. Failures live in their own field beside them, never concatenated into
 * the answers: the two are structurally separate and stay that way.
 *
 * Partial results are reported rather than discarded. A `parallel` whose third
 * child failed still did the first two, and that work was already paid for.
 */

const WORKFLOW_PARAMETERS = Object.freeze({
  type: "object",
  properties: {
    runId: {
      type: "string", minLength: 1, maxLength: 256,
      description: "An existing workflow runId to resume in this same session with the exact original plan. Interrupted effects require operator reconciliation; this never retries an uncertain node."
    },
    plan: {
      type: "object",
      description:
        "A workflow plan. One of: {kind:'agent', id, runAs, goal, scope?, agent?} to delegate one task; "
        + "{kind:'verify', id, runAs, goal, of:<earlier leaf id>, agent?} to have a delegate review that node's "
        + "output and gate the plan on its verdict (on pass the reviewed output carries forward); "
        + "{kind:'parallel', id, children:[...]} to run nodes concurrently and wait for all; "
        + "{kind:'pipeline', id, stages:[...]} to run nodes in order, each receiving the previous "
        + "answer. Every id must be unique — answers come back keyed by it. A delegate sees none "
        + `of this conversation, so each goal must stand alone. At most ${MAX_PLAN_NODES} nodes.`
    }
  },
  required: ["plan"]
});

/** Build the `workflow` tool for one caller. */
export function workflowTool(capability: SubagentCapability): ToolDefinition {
  const maxActiveChildren = capability.maxActiveChildren;
  return defineTool({
    name: "workflow",
    actionClass: "READ_ONLY",
    description:
      "Run a declared plan of delegated tasks — in parallel, in a pipeline, or nested. Each "
      + "delegate shares this run's budget and permissions, starts with no memory of this "
      + "conversation, and its work is recorded against this run. Answers come back keyed by the "
      + "node ids you chose.",
    parameters: WORKFLOW_PARAMETERS,
    body: async (execution: ToolExecution) => {
      const args = execution.arguments;
      const raw = args !== null && typeof args === "object"
        ? (args as Record<string, unknown>)["plan"]
        : undefined;

      // Refused as DATA, before a single delegation is authorised. That is the
      // only moment at which nothing has been spent.
      const parsed = parseWorkflowPlan(raw);
      if (!parsed.ok) {
        return { ok: false, output: `[amc] workflow refused: ${parsed.reason}` };
      }

      const writers = leafWriters(parsed.plan);
      const result = await runWorkflowPlan({
        workspace: execution.workspace,
        plan: parsed.plan,
        runId: typeof args["runId"] === "string" ? args["runId"] : execution.token,
        parent: capability.identity,
        session: capability.session,
        runner: capability.runner,
        mintSessionId: capability.mintSessionId ?? (() => `child-${crypto.randomUUID().slice(0, 12)}`),
        ...(capability.maxDepth === undefined ? {} : { maxDepth: capability.maxDepth }),
        ...(maxActiveChildren === undefined ? {} : { maxActiveChildren, maxParallelAgents: parallelWithin(maxActiveChildren) }),
        ...(capability.delegationScope === undefined ? {} : { delegationScope: capability.delegationScope }),
        ...(capability.stopConditions === undefined ? {} : { stopConditions: capability.stopConditions }),
        ...(capability.definitions === undefined ? {} : { definitions: capability.definitions }),
        ...(capability.parentLeaseToken === undefined ? {} : { parentLeaseToken: capability.parentLeaseToken }),
        ...(execution.signal === undefined ? {} : { signal: execution.signal })
      });

      return {
        // A plan with a failed or cancelled node did not do what was asked.
        ok: result.ok,
        // From each failed node's status, never from reason text: a reason can quote model-chosen labels (a runAs chain).
        ...(result.failures.some(failure => failure.unknown === true) ? { effect: "unknown" as const } : {}),
        output: JSON.stringify({
          runId: result.runId,
          // HL-25: fenced here, where the model reads them; nodes still pass each other, and the verifier reads, raw text.
          outputs: Object.fromEntries([...result.outputs].map(([id, text]) => [id, presentDelegateReply(writers.get(id) ?? id, text)])),
          failed: result.failures,
          cancelled: result.cancelled,
          agentsRun: result.agentsRun
        })
      };
    }
  });
}

/** HL-25: whose words each leaf's output is: its own delegate's, or for a passed verify node the reviewed node's delegate's. */
function leafWriters(node: WorkflowNode, into = new Map<string, string>()): Map<string, string> {
  if (isWorkflowLeaf(node)) into.set(node.id, node.kind === "verify" ? into.get(node.of) ?? node.of : node.runAs);
  else for (const child of node.kind === "parallel" ? node.children : node.stages) leafWriters(child, into);
  return into;
}
