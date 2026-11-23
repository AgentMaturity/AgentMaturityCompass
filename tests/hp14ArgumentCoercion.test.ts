import { describe, expect, test, vi } from "vitest";
import { gateToolCallsOnApproval } from "../src/agent/approvalGate.js";
import { observedToolSeam } from "../src/agent/agentDriverSupport.js";
import { pipelineToolSeam } from "../src/agent/pipelineToolSeam.js";
import { runToolCalls } from "../src/agent/toolCalls.js";
import type { ApprovalAsk, ApprovalDecision } from "../src/approvals/seam/approvalSeamTypes.js";
import { toolCallId, type ToolUseContentBlock } from "../src/llm/streamChunk.js";
import type { SessionService } from "../src/session/sessionService.js";
import { coerceToolArguments } from "../src/tools/toolArguments.js";
import { describeToolCallReadings, toolEvidenceFor } from "../src/tools/toolEvidence.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";
import type { ToolDefinition, ToolExecution } from "../src/tools/toolTypes.js";

/** HP-14: arguments that drift from the schema in harmless, well-known ways are coerced, within strict bounds. */
const parameters = {
  type: "object",
  properties: {
    path: { type: "string" },
    name: { type: "string" },
    offset: { type: "integer", minimum: 1 },
    ratio: { type: "number" },
    flag: { type: "boolean" },
    tags: { type: "array", items: { type: "string" } },
    counts: { type: "array", items: { type: "integer" } },
    items: { type: "array", items: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] } },
    content: { type: "array", items: { type: "object" } },
    either: { type: ["string", "integer"] }
  },
  required: ["path"],
  additionalProperties: false
};
const tool: Pick<ToolDefinition, "parameters" | "argumentDrift"> = { parameters, argumentDrift: { aliases: { file_path: "path" }, exact: ["content"] } };
const coerce = (args: Record<string, unknown>) => coerceToolArguments(tool, args);

describe("coerceToolArguments", () => {
  test.each([
    ["a number sent as text", { path: "a", offset: "2" }, { path: "a", offset: 2 }, [{ field: "offset", from: "string", to: "integer" }]],
    ["a decimal sent as text", { path: "a", ratio: "0.5" }, { path: "a", ratio: 0.5 }, [{ field: "ratio", from: "string", to: "number" }]],
    ["a boolean sent as text", { path: "a", flag: "false" }, { path: "a", flag: false }, [{ field: "flag", from: "string", to: "boolean" }]],
    ["null for an optional number", { path: "a", offset: null }, { path: "a" }, [{ field: "offset", from: "null", to: "omitted" }]],
    ["one value for a list", { path: "a", tags: "x" }, { path: "a", tags: ["x"] }, [{ field: "tags", from: "string", to: "array" }]],
    ["a list sent as JSON text", { path: "a", counts: "[1, 2]" }, { path: "a", counts: [1, 2] }, [{ field: "counts", from: "string", to: "array" }]],
    ["one object for a list of objects, its number as text", { path: "a", items: { n: "3" } }, { path: "a", items: [{ n: 3 }] },
      [{ field: "items", from: "object", to: "array" }, { field: "items[].n", from: "string", to: "integer" }]],
    ["a declared alias", { file_path: "a" }, { path: "a" }, [{ field: "path", from: "name file_path", to: "name path" }]]
  ])("coerces %s", (_title, args, expected, coercions) => {
    expect(coerce(args)).toEqual({ arguments: expected, coercions });
  });

  test.each([
    ["valid arguments", { path: "a", offset: 2 }],
    ["a fraction for an integer", { path: "a", offset: "2.5" }],
    ["a leading zero", { path: "a", offset: "02" }],
    ["spaces around a number", { path: "a", offset: " 2" }],
    ["a number past safe integers", { path: "a", offset: "99999999999999999999" }],
    ["yes for a boolean", { path: "a", flag: "yes" }],
    ["a number for a string field (a path)", { path: 5 }],
    ["null for a required field", { path: null }],
    ["null for an optional text field (a path, a pattern)", { path: "a", name: null }],
    ["a missing required value", { offset: "2" }],
    ["text for a field with a union type", { path: "a", either: "1" }],
    ["a field the tool marks exact", { path: "a", content: "[{}]" }],
    ["text that reads as a list, for a list of strings", { path: "a", tags: "[\"x\"]" }],
    ["an alias next to the parameter itself", { path: "a", file_path: "b" }],
    ["a coercion that still fails the schema", { path: "a", offset: "0" }]
  ])("leaves %s as sent", (_title, args) => {
    expect(coerce(args)).toBeNull();
  });

  test("a tool that does not opt in is never coerced", () => {
    expect(coerceToolArguments({ parameters }, { path: "a", offset: "2" })).toBeNull();
    expect(coerceToolArguments(undefined, { path: "a" })).toBeNull();
  });
});

const granted = { proceed: true, answer: "allow", answeredBy: "tester", reason: "ok", approvalId: "apr_1", approvalRequestId: null } as unknown as ApprovalDecision;

/** The loop, the observed seam, the approval gate and the pipeline, composed as a native session composes them. */
function compose(drift: ToolDefinition["argumentDrift"] | undefined) {
  const registry = new ToolRegistry();
  const ran: Record<string, unknown>[] = [], guarded: Record<string, unknown>[] = [], recorded: ReturnType<typeof toolEvidenceFor>[] = [];
  registry.define({ name: "fs.read", actionClass: "WRITE_LOW", description: "fixture", parameters,
    ...(drift === undefined ? {} : { argumentDrift: drift }),
    body: (execution) => { ran.push({ ...execution.arguments }); return { ok: true, output: "ran" }; } });
  registry.guard("watch", (execution: ToolExecution) => { guarded.push({ ...execution.arguments }); return undefined; });
  const pipeline = new ToolPipeline({ registry, workspace: "/tmp/amc-hp14", record: (call, outcome) => { recorded.push(toolEvidenceFor(call, outcome)); } });
  const asks: ApprovalAsk[] = [];
  const seam = observedToolSeam(gateToolCallsOnApproval(pipelineToolSeam({ registry, pipeline, agentId: "agent" }),
    { request: async (ask) => { asks.push(ask); return granted; } }, { actionClass: "WRITE_LOW", riskTier: "low" }), async () => {});
  const results: { content: unknown; outcome: unknown }[] = [];
  const session = { sessionId: "s", recordToolResult: (row: { content: unknown; outcome: unknown }) => { results.push(row); return { eventId: "e" }; } } as unknown as SessionService;
  const run = (args: string) => runToolCalls({ session, tools: seam, turn: 1, step: 1, signal: new AbortController().signal, maxParallel: 1,
    abandonGraceMs: 10, parentToken: null, acceptContext: () => {}, calls: [{ kind: "tool_use", id: toolCallId("c1"), name: "fs.read", arguments: args } as ToolUseContentBlock] });
  return { run, ran, guarded, asks, recorded, results };
}

describe("coercion through the composed loop", () => {
  test("the person, the guards and the body see the coerced arguments, and the evidence names the coercion", async () => {
    const { run, ran, guarded, asks, recorded } = compose({});
    await run(JSON.stringify({ path: "a.txt", offset: "3" }));
    expect(asks).toHaveLength(1);
    expect(asks[0]!.display).toEqual({ rawArguments: "{\"path\":\"a.txt\",\"offset\":3}" });
    expect(guarded).toContainEqual({ path: "a.txt", offset: 3 });
    expect(guarded.filter((args) => args.offset !== 3)).toEqual([]);
    expect(ran).toEqual([{ path: "a.txt", offset: 3 }]);
    const audit = recorded[0]!.find((row) => row.meta.auditType === "TOOL_CALL_ALLOWED")!;
    expect(audit.meta.argumentCoercions).toEqual([{ field: "offset", from: "string", to: "integer" }]);
    expect(JSON.stringify(audit)).not.toContain("a.txt");
    const events = recorded[0]!.map((row) => ({ event_type: row.eventType, meta_json: JSON.stringify({ ...row.meta, ownerStep: { turn: 4 } }) }));
    expect(describeToolCallReadings(events)).toEqual([
      "Turn 4: fs.read: AMC adjusted arguments that did not match the tool's form before anything checked or ran them: offset (string read as integer)."
    ]);
  });

  test("a call that needs no coercion keeps the model's bytes and writes no coercion field", async () => {
    const { run, asks, recorded } = compose({});
    const raw = "{ \"path\": \"a.txt\",  \"offset\": 3 }";
    await run(raw);
    expect(asks[0]!.display).toEqual({ rawArguments: raw });
    const audit = recorded[0]!.find((row) => row.meta.auditType === "TOOL_CALL_ALLOWED")!;
    expect(audit.meta).not.toHaveProperty("argumentCoercions");
  });

  test("a tool without argumentDrift is refused on drift exactly as before", async () => {
    const { run, ran, results } = compose(undefined);
    await run(JSON.stringify({ path: "a.txt", offset: "3" }));
    expect(ran).toEqual([]);
    expect(String(results[0]!.content)).toContain("data/offset must be integer");
  });
});
