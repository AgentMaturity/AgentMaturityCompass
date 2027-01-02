import { expect, test } from "vitest";
import { classifySpanKind } from "../src/watch/traceQueryNormalization.js";

test("external trace views prefer declared operations to guesses about a span name", () => {
  const reported = (operation: string) => classifySpanKind("tool name might mislead", { "gen_ai.operation.name": operation });
  expect(reported("invoke_agent")).toBe("agent_step");
  expect(reported("chain")).toBe("chain");
  expect(reported("generate_content")).toBe("llm_call");
  expect(reported("embeddings")).toBe("embedding");
  expect(classifySpanKind("step", { "gen_ai.operation.name": "execute_tool" })).toBe("tool_call");
  expect(classifySpanKind("step", {})).toBe("agent_step");
  expect(classifySpanKind("unknown", { "gen_ai.operation.name": "toString" })).toBe("unknown");
});
