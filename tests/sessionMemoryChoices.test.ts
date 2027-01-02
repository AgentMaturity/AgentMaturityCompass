import { expect, test, vi } from "vitest";
import { memoryOf, memoryParts, placedReason, shortFormWords } from "../src/session/memoryParts.js";
import { shortenParts } from "../src/session/shortenParts.js";
import { ANSWER_LEFT_OUT } from "../src/session/surfaceCompactionValidation.js";
import type { EvidenceEvent } from "../src/types.js";

const io = vi.hoisted(() => ({ entries: vi.fn(), read: vi.fn(), bound: vi.fn(() => []) }));
vi.mock("../src/agent/compaction/runningAnswer.js", () => ({ boundThoughts: io.bound }));
vi.mock("../src/session/surfaceCompaction.js", () => ({ describeMeasuredLiveEntries: io.entries }));
vi.mock("../src/session/sessionContextAccounting.js", () => ({
  sessionContextAccounting: () => ({ turns: [{ lastPromptTokens: 200 }, { lastPromptTokens: null }] })
}));
vi.mock("../src/session/requestHeaderMeta.js", () => ({
  parseRequestHeaderMeta: () => ({ modelMetadata: { contextWindowTokens: 4096 } })
}));
vi.mock("../src/session/surfaceCompactionValidation.js", async original => ({
  ...await original<object>(),
  compactionReceipt: (row: EvidenceEvent) => JSON.parse(row.meta_json),
  isFencedModelSummary: (s: string) => s.startsWith("[summary]")
}));
vi.mock("../src/session/eventPayload.js", () => ({ readEventPayload: io.read }));
vi.mock("../src/attachments/nativeImageInput.js", () => ({ PDF_MEDIA_TYPE: "application/pdf" }));
vi.mock("../src/budgets/pictureTokens.js", () => ({ PICTURE_TOKENS: 100 }));
const row = (event_type: string, id: string, meta: object = {}) =>
  ({ id, event_type, meta_json: JSON.stringify(meta), ts: 1 } as EvidenceEvent);
const note = (id: string) => row("audit", "note-" + id, { phase: "context-delivery", contextEventId: id });
type Entry = Parameters<typeof shortenParts>[0][number];
const item = (id: string, role = "assistant", kind = "text", bytes: number | null = 10, call = "call") =>
  ({ originEventId: id, sourceEventId: id, kind, role, slot: kind + ":" + call, bytes } as Entry);
const last = item("last", "user");
test("shortening keeps questions, the newest context, incomplete tool calls and the final answer", () => {
  const entries = [
    item("base", "system"),
    item("old", "user"),
    item("question", "user"),
    item("use", "assistant", "tool_use"),
    item("result", "tool", "tool_result"),
    item("waiting", "assistant", "tool_use", 10, "next"),
    item("paste", "user", "text", 16385),
    item("new", "user"),
    last
  ];
  expect(shortenParts(entries, [note("old"), note("new")], "last")).toEqual([["old"], ["use", "result"], ["paste"]]);
  expect(io.bound).toHaveBeenCalledWith([last], expect.anything(), expect.anything(), 0, undefined);
  expect(shortenParts(entries, [], "absent")).toEqual([]);
  expect(shortenParts([item("lost", "assistant", "text", null), last], [], "last")).toBeNull();
});

test("a receipt boundary moves before the tool call so its result stays with it", () => {
  const prefix = Array.from({ length: 255 }, (_, i) => item(String(i)));
  const use = item("start", "assistant", "tool_use"),
    end = item("end", "tool", "tool_result");
  const split = shortenParts([...prefix, use, end, last], [], "last");
  expect(split?.[0]).toHaveLength(255);
  expect(split?.[1]).toEqual(["start", "end"]);
  expect(() => shortenParts([use, ...prefix, end, last], [], "last")).toThrow("more parts");
});

test("memory identifies the last completed placement, long answers and readable summary words", () => {
  const rows = [
    row("request/header", "h"),
    row("user/message", "q"),
    ...Array.from({ length: 9 }, (_, i) => row("step/start", String(i))),
    row("loop/compact", "summary", { v: 2, summarizer: "model" }),
    row("loop/compact", "complete", { mode: "drop", reason: placedReason(2, 2, 2) }),
    row("loop/compact", "partial", { mode: "drop", reason: placedReason(3, 1, 2) })
  ];
  expect(memoryOf(rows, new Map([["q", 4]]))).toMatchObject({
    used: 200,
    size: 4096,
    placed: 2,
    long: [{ message: 4, steps: 9 }],
    shortened: [{ summaryEventId: "summary", message: 4 }]
  });
  io.read.mockReturnValueOnce({ status: "pruned" }).mockReturnValue({ status: "ok", bytes: Buffer.from("[summary]\none\ntwo\n[end]") });
  expect(shortFormWords("", rows, "partial")).toBeNull();
  expect(shortFormWords("", rows, "summary")).toBeNull();
  expect(shortFormWords("", rows, "summary")).toBe("one\ntwo");
});

test("a short form keeps the number of earlier answers left out at each message", () => {
  const drop = { v: 2, mode: "drop", sources: [{ sourceEventId: "answer" }], reason: ANSWER_LEFT_OUT, trigger: { kind: "overflow" } };
  const messages = new Map([["ask", 3], ["wish", 4], ["more", 5]]);
  const other = [row("user/message", "ask"), row("loop/compact", "tool", { ...drop, reason: "tool result" }),
    row("loop/compact", "manual", { ...drop, v: 1 }), row("loop/compact", "prune", { ...drop, trigger: { kind: "automatic" } })];
  expect(memoryOf(other, messages)).not.toHaveProperty("answersLeftOut");
  const rows = [...other, row("loop/compact", "first", drop), row("loop/compact", "second", drop),
    row("user/message", "wish"), row("loop/compact", "placed", { mode: "drop", reason: placedReason(4, 1, 1) }),
    row("user/message", "more"), row("loop/compact", "third", drop)];
  expect(memoryOf(rows, messages)).toMatchObject({ placed: 4, answersLeftOut: [{ message: 3, count: 2 }, { message: 5, count: 1 }] });
});

test("context notes count separately from user words and PDF estimates are capped", () => {
  io.entries.mockReturnValue([
    item("prompt", "system"),
    item("context", "user"),
    item("q", "user"),
    item("a"),
    item("tool", "tool"),
    item("pic", "user", "image"),
    item("pdf", "user", "image", 2000000)
  ]);
  const rows = [note("context"), row("user/attachment", "pdf", { mimeType: "application/pdf" })];
  expect(memoryParts("", rows, rows)).toEqual({ told: 20, mine: 10, answers: 10, tools: 10, pictures: 1200400 });
});
