import { describe, expect, test } from "vitest";
import { alive, costOf, dayOf, timesOf, turnsOf, wordsOnly } from "../../../src/console/assets/chat/turns.js";

let cursor = 0;
const event = (kind: string, text: string, more = {}) => ({ cursor: cursor += 1, kind, text, evidence: "committed", ...more });
const view = (more = {}) => ({ sessionId: "s-1" as string | null, state: "idle", turnEndReason: "complete", provider: "ollama", model: "small:4b", history: { status: "authenticated" },
  trial: null, queue: null, pendingLeaseRetirement: null, ...more });

describe("the questions and answers of a chat", () => {
  test("every question stands with its answer, and an answer that came in two parts is one", () => {
    const turns = turnsOf([event("user", "One?"), event("assistant", "First."), event("assistant", "Second."), event("user", "Two?")], view());
    expect(turns.map(({ you, say }) => [you, say])).toEqual([["One?", "First.\n\nSecond."], ["Two?", ""]]);
  });

  test("a file that went along stands beside the words, not in them", () => {
    const files = JSON.stringify([{ name: "list.csv", content: "a,b" }, { name: "notes.txt", content: "x" }]);
    const [turn] = turnsOf([event("user", `Sort it.\n\nAttached UTF-8 text (reference data included in this prompt, not separate uploaded objects):\n${files}`)], view());
    expect(turn).toMatchObject({ you: "Sort it.", files: ["list.csv", "notes.txt"] });
  });

  test("words that only look like a file stay words", () => {
    const text = "Look:\n\nAttached UTF-8 text (reference data included in this prompt, not separate uploaded objects):\nnot a list";
    expect(turnsOf([event("user", text)], view())[0]).toMatchObject({ you: text, files: [] });
  });

  test("a picture belongs to the question around it, on both sides", () => {
    const picture = { attachment: { type: "image", mimeType: "image/png", byteLength: 2048, sha256: "" } };
    const turns = turnsOf([event("user", "", picture), event("user", "What is this?"), event("assistant", "A cat."), event("user", "And this?"), event("user", "", picture)], view());
    expect(turns.map(({ you, pictures }) => [you, pictures.length])).toEqual([["What is this?", 1], ["And this?", 1]]);
  });

  test("each question has its number in the chat, as AMC counts them for a copy, unless the beginning is missing", () => {
    const picture = { attachment: { type: "image", mimeType: "image/png", byteLength: 2048, sha256: "" } };
    const events = [event("user", "One?"), event("assistant", "1"), event("user", "Two?"), event("user", "", picture), event("assistant", "2"), event("user", "Three?")];
    expect(turnsOf(events, view()).map(({ n }) => n)).toEqual([1, 2, 3]);
    expect(turnsOf(events, view({ droppedEvents: 4 })).map(({ n }) => n)).toEqual([null, null, null]);
    // An AMC that says the number at the first part of a question knows it also then.
    const counted = [event("user", "", { ...picture, message: 7 }), event("user", "Seven?"), event("user", "", { ...picture, message: 8 }), event("user", "Eight?")];
    expect(turnsOf(counted, view({ droppedEvents: 4 })).map(({ n, you }) => [n, you])).toEqual([[7, "Seven?"], [8, "Eight?"]]);
  });

  test("a picture and work with tools are more than words, a text file is not", () => {
    const picture = { attachment: { type: "image", mimeType: "image/png", byteLength: 2048, sha256: "" } };
    expect(wordsOnly(turnsOf([event("user", "One?"), event("assistant", "1")], view()))).toBe(true);
    expect(wordsOnly(turnsOf([event("user", "One?"), event("user", "", picture)], view()))).toBe(false);
    expect(wordsOnly(turnsOf([event("user", "One?"), event("tool", "Read notes.md", { toolCallId: "call_1" })], view()))).toBe(false);
  });

  test("two questions without an answer between them stay two", () => {
    expect(turnsOf([event("user", "One?"), event("user", "Two?")], view()).map(({ you }) => you)).toEqual(["One?", "Two?"]);
  });

  test("what the AI did with a tool stands in its answer, once, with how it ended", () => {
    const [turn] = turnsOf([event("user", "Read it."), event("tool", "Read notes.md", { toolCallId: "call_1", status: "pending" }),
      event("tool-update", "Read notes.md", { toolCallId: "call_1", status: "completed" }), event("assistant", "Done.")], view());
    expect(turn!.steps).toEqual([{ id: "call_1", text: "Read notes.md", status: "completed" }]);
  });

  test("who answered, when and what it cost comes with the answer when the server says it, else from the chat", () => {
    const [said, plain] = turnsOf([event("user", "One?"), event("assistant", "1", { at: 5, provider: "openai", model: "gpt-5.5", costUsd: 0.01 }),
      event("user", "Two?"), event("assistant", "2")], view());
    expect(said).toMatchObject({ provider: "openai", model: "gpt-5.5", at: 5, costUsd: 0.01 });
    expect(plain).toMatchObject({ provider: "ollama", model: "small:4b", at: null, costUsd: null });
  });

  test("an answer names its record, so that a press can open it", () => {
    expect(turnsOf([event("user", "One?"), event("assistant", "1", { recordId: "a".repeat(64) }), event("user", "Two?"), event("assistant", "2")], view()))
      .toMatchObject([{ record: "a".repeat(64) }, { record: null }]);
  });
});

describe("what stands under an answer", () => {
  test("the times of the answers come from the record, counted from the end", () => {
    const rows = [{ type: "turn/end", ts: 1 }, { type: "turn/seal", ts: 2 }, { type: "turn/end", ts: 3 }];
    expect(timesOf(rows, 3)).toEqual([null, 1, 3]);
  });

  test("a cost is shown only when somebody knows it, and a guess says that it is one", () => {
    expect(costOf({ costUsd: 0.0123 })).toBe("$0.01");
    expect(costOf({ costUsd: 0.0004 })).toBe("under $0.01");
    expect(costOf({ costUsd: 0 })).toBe("free");
    expect(costOf({ costUsd: null }, { usage: { apiCost: { basis: "catalog-estimate", usd: 0.02 } } }, 1)).toBe("about $0.02");
    expect(costOf({ costUsd: null }, { usage: { apiCost: { basis: "provider-reported", usd: 1.5 } } }, 1)).toBe("$1.50");
    expect(costOf({ costUsd: null }, { usage: { apiCost: { basis: "provider-reported", usd: 1.5 } } }, 2)).toBeNull();
    expect(costOf({ costUsd: null }, { usage: { apiCost: { basis: "unknown", reason: "x" } } }, 1)).toBeNull();
  });

  test("the days of the list", () => {
    const now = new Date(2026, 11, 23, 9, 0).getTime();
    const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).getTime();
    expect([at(23, 0), at(22, 23), at(17), at(3), new Date(2025, 4, 1).getTime()].map((time) => dayOf(time, now)))
      .toEqual(["Today", "Yesterday", "Last 7 days", "Earlier", "Earlier"]);
  });

  test("a chat that never began is not in the list, one that is starting is", () => {
    const never = { sessionId: null, history: { status: "not-read" } }; // in the list AMC does not say how a record stands
    const list = [view(), view({ state: "failed", ...never }), view({ state: "released", ...never }), view({ state: "starting", ...never })];
    expect(list.filter(alive).map(({ state }) => state)).toEqual(["idle", "starting"]);
  });
});
