import { ownHome } from "./settings/home.js";
import { describe, expect, test, vi } from "vitest";
import { checkedResponse } from "../src/llm/checkedResponse.js";
import { endOfModel, keepEnds } from "../src/llm/companyModels.js";
import { openaiAdapter } from "../src/llm/index.js";
import { assembleFleetInventory, type InventoryFacts } from "../src/fleet/inventory.js";
import { answerWriters } from "../src/session/answerWriters.js";
import { modelsAnswered, readReportedModel, ReportedModel } from "../src/session/reportedModel.js";
import { buildRequestOutcomeMeta, type RequestOutcomeParams } from "../src/session/requestOutcomeMeta.js";
import type { EvidenceEvent } from "../src/types.js";
import { okStream } from "./helpers/llmStubUpstream.js";

ownHome();

const hear = (...names: unknown[]) => {
  const reported = new ReportedModel((name) => name.includes("own-key-value"));
  names.forEach((name) => { reported.hear(name); });
  return reported.value;
};

describe("the name of the model that a provider gives", () => {
  test("one name, two names, and none", () => {
    expect(hear("m-1", "m-1")).toBe("m-1");
    expect(hear("m-1", "m-2", "m-3")).toBe("m-1, m-2");
    expect(hear()).toBeNull();
  });

  test("a name that is too long, no text, a hidden sign or a key is left out, and AMC does not say that none came", () => {
    for (const name of ["m".repeat(201), 7, "", "a\u202eb", "two words", `sk-ant-${"a".repeat(30)}`, `model-${"AKIA"}${"A".repeat(16)}`, "m-own-key-value"])
      expect(hear(name)).toBeUndefined();
    expect(hear("two words", "m-1")).toBe("m-1");
  });

  test("a provider that changes the name in every piece costs AMC no more than a few checks", () => {
    let asked = 0;
    const reported = new ReportedModel(() => { asked++; return true; });
    for (let n = 0; n < 1000; n++) reported.hear(`m-${n}`);
    expect(asked).toBeLessThan(20);
  });

  test("only what AMC writes is read back", () => {
    expect([null, "m-1", "m-1, m-2"].map(readReportedModel)).toEqual([null, "m-1", "m-1, m-2"]);
    expect([undefined, 3, "", "a b", "a, b, c"].map(readReportedModel)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

const outcome = { headerEventId: "h", requestDigest: "0".repeat(64), providerId: "openrouter", adapterId: "a", adapterVersion: 1, httpStatus: 200, durationMs: 1, blocks: [],
  outcome: "completed", finishReason: "stop", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null } } satisfies RequestOutcomeParams;

test("a row without the name keeps its old form", () => {
  expect(buildRequestOutcomeMeta(outcome, 1, 1)).not.toHaveProperty("reportedModel");
  expect(buildRequestOutcomeMeta({ ...outcome, reportedModel: null }, 1, 1)).toHaveProperty("reportedModel", null);
});

const row = (id: string, event_type: string, meta: object) => ({ id, event_type, ts: 5, meta_json: JSON.stringify(meta) }) as unknown as EvidenceEvent;

test("an answer gets the name only from the end of its own request, and an old row says nothing", () => {
  // A header that AMC cannot read names no AI, so it names no model that answered either.
  expect(modelsAnswered([row("h", "request/header", {}), row("r", "request/response", { headerEventId: "h", reportedModel: "m-1" }), row("x", "request/response", {})])).toEqual([]);
  expect(answerWriters([row("r", "request/response", { reportedModel: "m-1" })]).size).toBe(0);
});

describe("a frame with the same key twice", () => {
  const twice = [{ data: '{"model":"m-1","choices":[{"index":0,"index":0,"delta":{"content":"Hi"}}]}' },
    { data: '{"model":"m-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}' }, { data: '{"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1}}' }, { data: "[DONE]" }];
  const read = async (adapter: typeof openaiAdapter, response: Parameters<typeof openaiAdapter.decode>[0]) => {
    const types: string[] = [];
    for await (const chunk of adapter.decode(response)) types.push(chunk.type);
    return types;
  };

  test("still works in a chat that listens to the name", async () => {
    const names: unknown[] = [];
    expect(await read(openaiAdapter, { ...okStream(twice), reportModel: (name) => { names.push(name); } })).toContain("finish");
    expect(new Set(names)).toEqual(new Set(["m-1"]));
  });

  test("is still refused in a reviewed trial, and the record hears the name there too", async () => {
    await expect(read(checkedResponse(openaiAdapter, "m-1"), okStream(twice))).rejects.toThrow();
    const names: unknown[] = [], once = [{ data: twice[0]!.data.replace('"index":0,"index":0', '"index":0') }, ...twice.slice(1)];
    await read(checkedResponse(openaiAdapter, "m-1"), { ...okStream(once), reportModel: (name) => { names.push(name); } });
    expect(names).toContain("m-1");
  });
});

test("the list of agents says which model answered last and when it ends", () => {
  keepEnds("openai", [{ id: "gpt-x", ends: "2027-03-01" }, { id: "gpt-y", ends: null }]);
  expect([endOfModel("openai-responses", "gpt-x"), endOfModel("openai", "gpt-y"), endOfModel("groq", "gpt-x")]).toEqual(["2027-03-01", null, null]);
  const event = (ts: number, session_id: string, event_type: EvidenceEvent["event_type"], meta: object) => ({ ts, session_id, event_type, runtime: "unknown" as EvidenceEvent["runtime"], meta_json: JSON.stringify(meta) });
  const events = [event(1, "s", "session/open", { agentId: "one" }), event(2, "s", "request/header", { providerId: "openai", model: "gpt-x" }),
    event(3, "s", "request/response", { providerId: "openai", reportedModel: "gpt-x-0101" })];
  const facts: InventoryFacts = { now: 10, costWindow: { since: 0, until: 10 }, registered: [{ id: "one" }], hooks: [], costs: null, budgetFor: () => null, freezeFor: () => null, events };
  const known = (change: Partial<InventoryFacts> = {}) => assembleFleetInventory({ ...facts, ...change }).agents[0]!;
  expect(known()).toMatchObject({ lastModel: "gpt-x", lastProvider: "openai", lastAnswered: "gpt-x-0101", lastModelEnds: "2027-03-01" });
  // The end of an older chat says nothing about the newer one.
  const later = known({ events: [...events.slice(0, 2), event(4, "t", "session/open", { agentId: "one" }), event(5, "t", "request/header", { providerId: "openai", model: "gpt-y" }), event(6, "s", "request/response", { providerId: "openai", reportedModel: "gpt-x-0101" })] });
  expect(later).toMatchObject({ lastModel: "gpt-y" });
  expect(later).not.toHaveProperty("lastAnswered");
  expect(later).not.toHaveProperty("lastModelEnds");
  keepEnds("openai", []);
});

test("the end date survives a new reader until a fresh list clears it", async () => {
  keepEnds("openai", [{ id: "gpt-sample", ends: "2027-03-01" }]);
  vi.resetModules();
  const again = await import("../src/llm/companyModels.js");
  expect(again.endOfModel("openai-responses", "gpt-sample")).toBe("2027-03-01");
  again.keepEnds("openai", [{ id: "gpt-sample", ends: null }]);
  vi.resetModules();
  expect((await import("../src/llm/companyModels.js")).endOfModel("openai", "gpt-sample")).toBeNull();
});
