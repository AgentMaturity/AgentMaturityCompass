import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import * as prices from "../src/budgets/nativeCostProjection.js";
import { createModelMetadataSnapshot } from "../src/llm/modelCatalog.js";
import { SessionService } from "../src/session/sessionService.js";
import { costsOf } from "../src/studio/chatReads.js";
import { readNativeTimeline } from "../src/studio/nativeTaskProjection.js";
import type { EvidenceEvent } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";
import { decemberPriceFixtures } from "./helpers/pricingClock.js";

/** What each answer of a chat cost, and the whole chat. An unknown price is never zero. */
decemberPriceFixtures();
vi.mock("../src/budgets/nativeCostProjection.js", async original => ({ ...await original<object>() }));
afterEach(() => { vi.restoreAllMocks(); });

const sessionId = "chat-costs";
const row = (id: string, event_type: string, meta: object = {}, session = sessionId) => ({ id, event_type, session_id: session, meta_json: JSON.stringify(meta) }) as unknown as EvidenceEvent;
/** One request of 1,000 new and 1,000 read tokens in and 100 out: 0.00475 dollars by the list of December. usd: what the provider said. */
function asked(id: string, { usd, known = true, provider = "openai" }: { usd?: number; known?: boolean; provider?: string } = {}): EvidenceEvent[] {
  const same = { providerId: provider, requestDigest: `digest-${id}` };
  return [row(id, "request/header", { ...same, model: "gpt-4o", encoderId: "openai-chat", encoderVersion: 4, params: {}, systemPromptEventId: "prompt", toolSchemaEventId: null, toolSchemaSha256: null,
    projectionCutoffEventId: "message", projectionDigest: "projection", sourceEventIds: ["prompt", "message"],
    modelMetadata: known ? createModelMetadataSnapshot("openai", "openai-chat-completions", "gpt-4o") : null }),
  row(`${id}-out`, "request/response", { ...same, headerEventId: id, adapterId: "openai-chat", adapterVersion: 4, outcome: "completed", dispatchAttempted: true,
    usage: { reported: true, complete: true, inputTokens: 1000, outputTokens: 100, cacheReadTokens: 1000, cacheWriteTokens: 0, ...(usd !== undefined && { costUsd: usd }) } })];
}
const turn = (n: number, ...inside: EvidenceEvent[][]) => [row(`start-${n}`, "turn/start"), ...inside.flat(), row(`end-${n}`, "turn/end")];
const LIST = 0.00475;

test("each answer has the sum of its own requests", () => {
  const { answers, chat } = costsOf([...turn(1, asked("a")), ...turn(2, asked("b"), asked("c")), ...turn(3, asked("d"))], sessionId);
  expect([...answers.keys()]).toEqual(["end-1", "end-2", "end-3"]);
  expect(answers.get("end-1")).toEqual({ usd: expect.closeTo(LIST) as number, estimate: true });
  expect(answers.get("end-2")!.usd).toBeCloseTo(LIST * 2);
  expect(chat).toEqual({ usd: expect.closeTo(LIST * 4) as number, estimate: true, unpriced: 0 });
});

test("a request without a known price leaves its answer without one, and the chat says how many there are", () => {
  const { answers, chat } = costsOf([...turn(1, asked("a")), ...turn(2, asked("b"), asked("c", { known: false })), ...turn(3)], sessionId);
  expect([...answers.keys()]).toEqual(["end-1"]);
  expect(chat).toEqual({ usd: expect.closeTo(LIST) as number, estimate: true, unpriced: 1 });
  expect(costsOf(turn(1, asked("a", { known: false })), sessionId)).toEqual({ answers: new Map(), chat: { usd: null, estimate: false, unpriced: 1 } });
});

test("a request between two answers, or of an answer that never ended, counts for the chat only", () => {
  const { answers, chat } = costsOf([...turn(1, asked("a")), ...asked("between"), row("start-2", "turn/start"), ...asked("lost"), ...turn(3, asked("d"))], sessionId);
  expect([...answers].map(([id, { usd }]) => [id, usd.toFixed(5)])).toEqual([["end-1", "0.00475"], ["end-3", "0.00475"]]);
  expect(chat.usd).toBeCloseTo(LIST * 4);
});

test("a price that the provider said is no estimate, and rows of another chat and a made-up AI bring none", () => {
  const said = costsOf(turn(1, asked("a", { usd: 0.5 })), sessionId);
  expect(said).toEqual({ answers: new Map([["end-1", { usd: 0.5, estimate: false }]]), chat: { usd: 0.5, estimate: false, unpriced: 0 } });
  expect(costsOf([row("start-0", "turn/start", {}, "other"), ...turn(1, asked("a", { provider: "stub" }))], sessionId).answers.size).toBe(0);
});

test("the timeline sums all rows of the record, also those that it does not list, and works without a price", () => {
  const dir = mkdtempSync(join(tmpdir(), "amc-chat-costs-"));
  let session: SessionService | undefined;
  try {
    initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
    session = new SessionService(dir);
    session.open({ agentId: "default", harnessVersion: "test", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
    let asked = "";
    for (let n = 0; n < 90; n += 1) {
      session.startTurn({ trigger: "user" });
      if (n === 89) asked = session.recordRequestHeader({ model: "gpt-4o", providerId: "openai", params: {}, encoderId: "openai-chat", encoderVersion: 4, systemPromptEventId: "prompt",
        toolSchema: null, projectionCutoffEventId: "cutoff", projectionDigest: "projection", sourceEventIds: [], requestBytes: "bytes" }).headerEventId;
      session.endTurn({ reason: "complete" });
      session.sealTurn();
    }
    const ends = session.readEvents().filter(({ event_type }) => event_type === "turn/end").map(({ id }) => id);
    const request = (headerEventId: string) => ({ headerEventId, attributedCostUsd: 0.01, costBasis: "provider-reported" });
    const project = vi.spyOn(prices, "projectNativeCost").mockImplementation(rows => ({ attributedSubtotalUsd: rows.length / 100, requests: [request(asked)] }) as unknown as prices.NativeCostProjection);
    const { id } = session.readEvents()[0]!, all = session.readEvents().length;
    const read = () => readNativeTimeline(dir, session!.sessionId, "default");
    expect(ends).toHaveLength(90);
    expect(read()).toMatchObject({ truncated: true, review: "none-flagged", cost: { usd: all / 100, estimate: false, unpriced: 0 } });
    expect(read().events).toHaveLength(256);
    expect(read().events.filter(event => "cost" in event)).toMatchObject([{ type: "turn/end", index: all - 2, cost: { usd: 0.01, estimate: false } }]);
    project.mockImplementation(() => { throw new Error(`a fault with ${id}`); });
    expect(read()).toMatchObject({ eventCount: all, review: "none-flagged" });
    expect("cost" in read()).toBe(false);
  } finally {
    session?.disposeWithoutClosing();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the answer and chat reserve each search until its own price arrives", () => {
  const pending = (request: number) => row("search-" + request, "audit", { auditType: "NATIVE_WEB_EGRESS", token: "one", request, usd: 0.02 });
  const settled = row("price", "audit", { auditType: "NATIVE_WEB_SEARCH_COST", token: "one", request: 1, usd: 0.011 });
  const other = row("elsewhere", "audit", { auditType: "NATIVE_WEB_SEARCH_COST", token: "one", request: 1, usd: 3 }, "elsewhere");
  const first = asked("a", { usd: 0.5 });
  expect(costsOf(turn(1, first, [pending(1), pending(2)]), sessionId).chat.usd).toBeCloseTo(0.54, 6);
  const { answers, chat } = costsOf([...turn(1, first, [pending(1), pending(2), settled, other]), ...turn(2, asked("b", { usd: 0.25 }))], sessionId);
  expect(answers.get("end-1")).toEqual({ usd: expect.closeTo(0.531, 6), estimate: true });
  expect(answers.get("end-2")).toEqual({ usd: 0.25, estimate: false });
  expect(chat).toEqual({ usd: expect.closeTo(0.781, 6), estimate: true, unpriced: 0 });
});

test.each(["unknown", -1])("a search price of %s stops the chat total", usd => {
  const search = row("price", "audit", { auditType: "NATIVE_WEB_SEARCH_COST", token: "one", request: 1, usd });
  expect(() => costsOf(turn(1, asked("a"), [search]), sessionId)).toThrow("The price of a search cannot be read.");
});
