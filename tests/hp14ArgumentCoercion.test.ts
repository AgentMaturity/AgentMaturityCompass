import { describe, expect, test, vi } from "vitest";
import { gateToolCallsOnApproval } from "../src/agent/approvalGate.js";
import { observedToolSeam } from "../src/agent/agentDriverSupport.js";
import { pipelineToolSeam } from "../src/agent/pipelineToolSeam.js";
import { runToolCalls } from "../src/agent/toolCalls.js";
import { TurnGuards } from "../src/agent/turnGuards.js";
import { buildApprovalRow } from "../src/session/approvalEventMeta.js";
import type { ApprovalAsk, ApprovalDecision } from "../src/approvals/seam/approvalSeamTypes.js";
import { toolCallId, type ToolUseContentBlock } from "../src/llm/streamChunk.js";
import type { SessionService } from "../src/session/sessionService.js";
import { argumentSchemaError, coerceToolArguments, freezeToolArguments } from "../src/tools/toolArguments.js";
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
    ["text items of a list", { path: "a", counts: ["1", 2] }, { path: "a", counts: [1, 2] }, [{ field: "counts[]", from: "string", to: "integer" }]],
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
    ["an alias in a call that already fits the schema", { path: "a", file_path: "b", offset: 1 }],
    ["a coercion that still fails the schema", { path: "a", offset: "0" }],
    ["list text that is not JSON", { path: "a", counts: "[1," }]
  ])("leaves %s as sent", (_title, args) => {
    expect(coerce(args)).toBeNull();
  });

  test("a schema without properties is read only for its aliases", () => {
    expect(coerceToolArguments({ parameters: { type: "object", required: ["b"] }, argumentDrift: { aliases: { a: "b" } } }, { a: 1 }))
      .toEqual({ arguments: { b: 1 }, coercions: [{ field: "b", from: "name a", to: "name b" }] });
  });

  test("session show lines skip rows that are not tool calls and name an unknown form as recorded", () => {
    expect(describeToolCallReadings([
      { event_type: "audit", meta_json: null },
      { event_type: "audit", meta_json: JSON.stringify({ auditType: "OTHER", argumentCoercions: [{ field: "x", from: "string", to: "integer" }] }) },
      { event_type: "metric", meta_json: "{}" },
      { event_type: "audit", meta_json: JSON.stringify({ auditType: "TOOL_CALL_FAILED", toolName: "apply_patch", editCanonicalMatches: [{ edit: 2, form: "future-form" }] }) }
    ])).toEqual(["apply_patch: the text to replace was not in the file byte for byte; AMC found it by future-form (edit 2), and changed only that place."]);
  });

  test("the seam leaves unparseable arguments for execute to answer", () => {
    const registry = new ToolRegistry();
    registry.define({ name: "t", actionClass: "READ_ONLY", description: "t", parameters, argumentDrift: {}, body: () => ({ ok: true, output: "" }) });
    const seam = pipelineToolSeam({ registry, pipeline: new ToolPipeline({ registry, workspace: "/tmp/amc-hp14" }), agentId: "agent" });
    const request = { callId: "c", toolName: "t", rawArguments: "{", sessionId: "s", turn: 1, step: 1, parentToken: null, dispatch: "native" as const, signal: new AbortController().signal };
    expect(seam.coerceArguments!(request)).toBeNull();
    expect(seam.coerceArguments!({ ...request, rawArguments: "{\"path\":\"a\",\"offset\":\"2\"}" })).toEqual({ rawArguments: "{\"path\":\"a\",\"offset\":2}", coercions: [{ field: "offset", from: "string", to: "integer" }] });
  });

  test("the checks coercion relies on: lossy arguments are refused and a broken schema fails closed", () => {
    expect(() => freezeToolArguments({ n: Number.NaN })).toThrow(/arguments.n is NaN/);
    expect(() => freezeToolArguments({ n: [1, 1n] } as unknown as Record<string, unknown>)).toThrow(/arguments.n\[1\] is bigint/);
    expect(argumentSchemaError({ type: "no-such-type" }, {})).toMatch(/^the published argument schema does not compile/);
    expect(coerceToolArguments({ parameters: { type: "no-such-type" }, argumentDrift: {} }, { a: "1" })).toBeNull();
  });

  test("a key named __proto__ stays an own key of the coerced arguments", () => {
    const coerced = coerceToolArguments({ parameters: { type: "object", properties: { offset: { type: "integer" } } }, argumentDrift: {} },
      JSON.parse("{\"__proto__\":{\"polluted\":1},\"offset\":\"2\"}") as Record<string, unknown>)!;
    expect(Object.hasOwn(coerced.arguments, "__proto__")).toBe(true);
    expect(coerced.arguments.offset).toBe(2);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("a tool that does not opt in is never coerced", () => {
    expect(coerceToolArguments({ parameters }, { path: "a", offset: "2" })).toBeNull();
    expect(coerceToolArguments(undefined, { path: "a" })).toBeNull();
  });
});

const granted = { proceed: true, answer: "allow", answeredBy: "tester", reason: "ok", approvalId: "apr_1", approvalRequestId: null } as unknown as ApprovalDecision;

/** The loop, the observed seam, the approval gate and the pipeline, composed as a native session composes them. */
function compose(drift: ToolDefinition["argumentDrift"] | undefined, guards?: TurnGuards) {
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
    abandonGraceMs: 10, parentToken: null, acceptContext: () => {}, ...(guards === undefined ? {} : { guards }),
    calls: [{ kind: "tool_use", id: toolCallId("c1"), name: "fs.read", arguments: args } as ToolUseContentBlock] });
  return { run, ran, guarded, asks, recorded, results };
}

describe("review fixes L1, L5, M2 through the composed loop", () => {
  const aliased = { aliases: { file_path: "path" } };
  test("L1: one parameter sent twice with different values is refused, nobody is asked, the body never runs", async () => {
    const { run, ran, asks, results, recorded } = compose(aliased);
    await run(JSON.stringify({ file_path: "a.txt", path: "b.txt", offset: "3" }));
    expect(asks).toHaveLength(0);
    expect(ran).toEqual([]);
    expect(String(results[0]!.content)).toContain("the arguments name \"path\" twice, as \"file_path\" and \"path\", with different values; send it once, as \"path\"");
    expect(recorded[0]!.find((row) => row.meta.auditType === "TOOL_CALL_FAILED")).toBeDefined();
  });

  test("L1: the same value under both names is one argument", async () => {
    const { run, ran } = compose(aliased);
    await run(JSON.stringify({ file_path: "a.txt", path: "a.txt", offset: "3" }));
    expect(ran).toEqual([{ path: "a.txt", offset: 3 }]);
  });

  test("L5: the repeated-call guard counts text and number sent for one value as the same call", async () => {
    const guards = new TurnGuards({ repeatedCalls: 3 });
    const { run, ran } = compose({}, guards);
    for (const offset of ["3", 3, "3"]) await run(JSON.stringify({ path: "a.txt", offset }));
    expect(ran.length).toBeLessThan(3);
  });

  test("M2: the approval request names the coercions, so a refused call still records them", async () => {
    const { run, asks } = compose({});
    await run(JSON.stringify({ path: "a.txt", offset: "3" }));
    expect(asks[0]!.argumentCoercions).toEqual([{ field: "offset", from: "string", to: "integer" }]);
    expect(buildApprovalRow({ phase: "request", approvalId: "a", toolCallId: "c", question: "q", argumentCoercions: asks[0]!.argumentCoercions }, 1, 1).meta)
      .toMatchObject({ argumentCoercions: [{ field: "offset", from: "string", to: "integer" }] });
    expect(buildApprovalRow({ phase: "request", approvalId: "a", toolCallId: "c", question: "q" }, 1, 1).meta).not.toHaveProperty("argumentCoercions");
  });
});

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
