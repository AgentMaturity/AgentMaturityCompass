import { describe, expect, test } from "vitest";
import { along, alive, costOf, dayOf, endsOf, sumOf, timesOf, tookWords, turnsOf, wordsOnly } from "../../../src/console/assets/chat/turns.js";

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
    const [said, plain] = turnsOf([event("user", "One?"), event("assistant", "1", { at: 5, provider: "openai", model: "gpt-5.5" }),
      event("user", "Two?"), event("assistant", "2")], view());
    expect(said).toMatchObject({ provider: "openai", model: "gpt-5.5", at: 5 });
    expect(plain).toMatchObject({ provider: "ollama", model: "small:4b", at: null });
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
    expect(costOf({ cost: { usd: 0.0123, estimate: false } })).toBe("$0.01");
    expect(costOf({ cost: { usd: 0.0004, estimate: true } })).toBe("under $0.01");
    expect(costOf({ cost: { usd: 0, estimate: false } })).toBe("free");
    expect(costOf({ cost: { usd: 0.0123, estimate: true } }, {}, 7)).toBe("about $0.01");
    expect(costOf({ cost: null }, { usage: { apiCost: { basis: "catalog-estimate", usd: 0.02 } } }, 1)).toBe("about $0.02");
    expect(costOf({ cost: null }, { usage: { apiCost: { basis: "provider-reported", usd: 1.5 } } }, 1)).toBe("$1.50");
    expect(costOf({ cost: null }, { usage: { apiCost: { basis: "provider-reported", usd: 1.5 } } }, 2)).toBeNull();
    expect(costOf({ cost: null }, { usage: { apiCost: { basis: "unknown", reason: "x" } } }, 1)).toBeNull();
  });

  test("the sum of a chat says when a price is missing, and an unknown sum is not zero", () => {
    expect(sumOf({ usd: 0.12, estimate: false, unpriced: 0 })).toBe("$0.12");
    expect(sumOf({ usd: 0.12, estimate: true, unpriced: 2 })).toBe("at least about $0.12");
    expect([sumOf(null), sumOf({ usd: null, estimate: false, unpriced: 3 }), sumOf({ usd: 0, estimate: false, unpriced: 1 })]).toEqual([null, null, null]);
  });

  test("how long an answer took and what it cost stand at the right answer, also when old rows are missing or a turn never ended", () => {
    const row = (type: string, ts: number, more = {}) => ({ type, ts, ...more }), cost = { usd: 0.5, estimate: false };
    expect(endsOf([row("turn/end", 5000), row("turn/start", 6000), row("turn/start", 7000), row("turn/end", 9000, { cost }), row("turn/seal", 9001), row("turn/start", 9500)], 3))
      .toEqual([null, { at: 9000, took: 2000, cost }, null]); // the last question has no answer, so it does not take the line of the one before
    expect(endsOf([row("turn/end", 5000), row("turn/start", 6000), row("turn/end", 9000)], 3)).toEqual([null, { at: 5000, took: null, cost: null }, { at: 9000, took: 3000, cost: null }]);
    expect(timesOf([row("turn/start", 1), row("turn/end", 2), row("turn/start", 3)], 2)).toEqual([2, null]);
    expect(endsOf([], 2)).toEqual([null, null]);
  });

  test("a length of time in words", () => {
    expect([400, 1000, 12_400, 60_000, 125_000, 3_600_000, 3_785_000].map(tookWords)).toEqual(["under a second", "1 second", "12 seconds", "1 minute", "2 minutes 5 seconds", "1 hour", "1 hour 3 minutes"]);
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

test.each(["picture", "tool"])("the same Ollama model takes the %s and a different AI gets the words", kind => {
  const task = view();
  const detail = kind === "picture" ? event("user", "", { attachment: { type: "image" } }) : event("tool", "read", { toolCallId: "one" });
  const turns = turnsOf([event("user", "What?"), detail, event("assistant", "Done")], task);
  expect(along({ task, turns }, task)).toBe("whole");
  expect(along({ task, turns }, { ...task, model: "another" })).toBe("written");
  expect(along({ task, turns }, { ...task, provider: "openai" })).toBe("written");
});

test("a picture after the last answer stays behind even for the same AI", () => {
  const task = view();
  const turns = turnsOf([event("user", "One"), event("assistant", "First"), event("user", "", { attachment: { type: "image" }, message: 2 })], task);
  expect(along({ task, turns }, task)).toBe("written");
  expect(along({ task, turns }, task, 1)).toBe("words");
});
