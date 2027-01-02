import { describe, expect, it } from "vitest";
import type { LiveTextNotice } from "../src/acp/acpLiveText.js";
import { liveDoor, LiveWords, type LiveEvent, type LiveStream } from "../src/studio/nativeTaskLive.js";

/** The live words of one chat: what a reader is told, from the notices of the chat's process. */
const text = (request: string, words: string): LiveTextNotice => ({ sessionId: "s", headerEventId: request, text: words });
const over = (request: string, end: { failed?: true; mismatch?: true; truncated?: boolean } = {}): LiveTextNotice =>
  ({ sessionId: "s", headerEventId: request, end: { truncated: false, ...end } });
const words = (turn: number, from: number, value: string): LiveEvent => ({ event: "words", data: { turn, from, text: value } });
const again = (turn: number): LiveEvent => ({ event: "again", data: { turn } });
const end = (turn: number, matches: boolean): LiveEvent => ({ event: "end", data: { turn, matches } });
const held = (turn: number): LiveEvent => ({ event: "held", data: { turn } });
const idle: LiveEvent = { event: "idle", data: {} };
/** Checking the text takes no time here, so no piece waits for a later one; the last test sets the clock itself. */
const chat = (): LiveWords => new LiveWords(() => 0);

/** A reader that takes every event at once, as a fast page does. */
function reader(live: LiveWords): { events: LiveEvent[]; stream: LiveStream; closed: () => boolean } {
  const events: LiveEvent[] = [];
  let closed = false;
  const stream = live.open({ changed: () => { events.push(...stream.read()); }, close: () => { closed = true; } });
  events.push(...stream.read());
  return { events, stream, closed: () => closed };
}
/** What a page shows after these events: `again` empties it, and each piece must fit to what stands there. */
function page(events: readonly LiveEvent[]): string {
  return events.reduce((shown, item) => {
    if (item.event === "again") return "";
    if (item.event !== "words") return shown;
    expect(item.data.from === 0 || item.data.from === shown.length, "a piece begins where the last one ended").toBe(true);
    return item.data.from === 0 ? item.data.text : shown + item.data.text;
  }, "");
}

describe("the live words of a chat", () => {
  it("come piece by piece, and the same stream goes on with the next message", () => {
    const live = chat(), { events } = reader(live);
    expect(events).toEqual([idle]);
    live.begin(1);
    live.take(text("r1", "Two ")); live.take(text("r1", "words.")); live.take(over("r1"));
    live.end(true);
    live.begin(2);
    live.take(text("r2", "More."));
    expect(events).toEqual([idle, words(1, 0, "Two "), words(1, 4, "words."), end(1, true), words(2, 0, "More.")]);
  });

  it("begin with everything so far for a reader that connects in the middle", () => {
    const live = chat();
    live.begin(3);
    expect(reader(live).events, "an answer without words yet is not idle").toEqual([words(3, 0, "")]);
    live.take(text("r1", "So "));
    live.take(text("r1", "far"));
    const { events } = reader(live);
    live.take(text("r1", " and on"));
    expect(events).toEqual([words(3, 0, "So far"), words(3, 6, " and on")]);
    live.take(over("r1")); live.end(true);
    expect(reader(live).events, "nothing is being written").toEqual([idle]);
  });

  it("start again when the AI is asked again or another AI takes over, and only when new words are there", () => {
    const live = chat(), { events } = reader(live);
    live.begin(1);
    live.take(text("step1", "I read the file.")); live.take(over("step1"));
    live.take(text("try1", "It sa")); live.take(over("try1", { failed: true }));
    expect(page(events)).toBe("I read the file.\n\nIt sa");
    const before = events.length;
    live.take(over("try2", { failed: true }));
    expect(events.length, "a request that failed before its first word changes nothing").toBe(before);
    live.take(text("try3", "It says hello."));
    expect(events.slice(before)).toEqual([again(1), words(1, 0, "I read the file.\n\nIt says hello.")]);
    live.take(over("try3")); live.end(true);
    expect(events.at(-1)).toEqual(end(1, true));
  });

  it("say at the end whether they are what the record holds", () => {
    for (const [mismatch, stands, matches] of [[false, true, true], [true, true, false], [false, false, false]] as const) {
      const live = chat(), { events } = reader(live);
      live.begin(1);
      live.take(text("r1", "One.")); live.take(over("r1", mismatch ? { mismatch: true } : {}));
      live.take(text("r2", "Two.")); live.take(over("r2"));
      live.end(stands);
      expect(events.at(-1)).toEqual(end(1, matches));
    }
  });

  it("do not follow once the answer is over, nor before one began", () => {
    const live = chat(), { events } = reader(live);
    live.take(text("r0", "early")); live.end(true);
    live.begin(1); live.end(false); live.end(true);
    live.take(text("r1", "late")); live.take(over("r1"));
    expect(events).toEqual([idle, end(1, false)]);
  });
});

describe("a secret in the live words", () => {
  const secret = ["sk", "Zq7kWx42".repeat(3)].join("-");

  it("never shows a part, wherever the pieces are cut", () => {
    const answer = `Your key is ${secret}. Keep it safe.`;
    for (let cut = 1; cut < answer.length; cut += 1) {
      const live = chat(), { events } = reader(live);
      live.begin(1);
      live.take(text("r1", answer.slice(0, cut))); live.take(text("r1", answer.slice(cut))); live.take(over("r1"));
      live.end(true);
      expect(JSON.stringify(events), `cut after ${cut}`).not.toContain("Zq");
      expect(page(events)).toBe("Your key is <AMC_REDACTED>. Keep it safe.");
    }
  });

  it("stays hidden when the answer breaks off in the middle of it; a finished answer shows its last words", () => {
    const cut = secret.slice(0, 9);
    for (const broken of [over("r1", { failed: true }), over("r1", { truncated: true })]) {
      const live = chat(), { events } = reader(live);
      live.begin(1);
      live.take(text("r1", `Your key is ${cut}`)); live.take(broken); live.end(false);
      expect(page(events)).toBe("Your key is ");
    }
    const live = chat(), { events } = reader(live);
    live.begin(1);
    live.take(text("r1", "See https://example.com"));
    expect(page(events)).toBe("See https:");
    live.take(over("r1"));
    expect(page(events)).toBe("See https://example.com");
  });
});

describe("a long wait for the end of a possible secret", () => {
  const field = "Use <password>";

  it("is told once, also to a page that opens then, and the next words end it", () => {
    const live = chat(), { events } = reader(live);
    live.begin(2);
    live.take(text("r1", field)); live.take(text("r1", "a ".repeat(200)));
    expect(events, "400 characters wait").toEqual([idle, words(2, 0, field)]);
    live.take(text("r1", "b")); live.take(text("r1", " and more words"));
    expect(events.slice(2), "more than 400").toEqual([held(2)]);
    expect(reader(live).events).toEqual([words(2, 0, field), held(2)]);
    live.take(text("r1", "</password> Done."));
    expect(events.slice(3)).toEqual([words(2, field.length, "<AMC_REDACTED></password> Done.")]);
    expect(reader(live).events, "the wait is over").toEqual([words(2, 0, `${field}<AMC_REDACTED></password> Done.`)]);
  });

  it("is told again when a second one begins, also to a page that reads both late", () => {
    const live = chat(), { events } = reader(live), slow = live.open({ changed: () => {}, close: () => {} }), long = "c ".repeat(250);
    slow.read();
    live.begin(1);
    live.take(text("r1", field + long));
    const first = [words(1, 0, field), held(1)];
    expect(events.slice(1)).toEqual(first); expect(slow.read()).toEqual(first);
    live.take(text("r1", "</password> And <secret>")); live.take(text("r1", long));
    const next = words(1, field.length, "<AMC_REDACTED></password> And <secret>");
    expect(events.slice(3)).toEqual([next, held(1)]); expect(slow.read()).toEqual([next, held(1)]);
    live.take(over("r1"));
    expect(events.at(-1), "no tag came, so it was no secret").toEqual(expect.objectContaining({ event: "words", data: expect.objectContaining({ text: long }) }));
    live.end(true);
    expect(events.at(-1)).toEqual(end(1, true));
  });

  it("ends with an answer that breaks off", () => {
    const live = chat();
    live.begin(1);
    live.take(text("r1", field + "d ".repeat(250))); live.take(over("r1", { failed: true }));
    const { events } = reader(live);
    live.end(false);
    expect(events).toEqual([words(1, 0, field), end(1, false)]);
  });
});

describe("readers and limits", () => {
  it("a slow reader gets everything it missed in one piece, and nothing is kept once the answer is over", () => {
    const live = chat();
    let told = 0;
    const slow = live.open({ changed: () => { told += 1; }, close: () => {} });
    expect(slow.read()).toEqual([idle]);
    live.begin(1);
    for (const piece of ["One ", "two ", "three "]) live.take(text("r1", piece));
    expect(told).toBe(3);
    expect(slow.read()).toEqual([words(1, 0, "One two three ")]);
    expect(slow.read()).toEqual([]);
    live.take(text("r1", "four.")); live.take(over("r1")); live.end(true);
    expect(slow.read(), "the page reads the chat after `end`").toEqual([end(1, true)]);
    slow.release();
    const before = told;
    live.begin(2); live.take(text("r2", "Five."));
    expect(told).toBe(before);
  });

  it("a reader that fails stops neither the answer nor the other readers", () => {
    const live = chat();
    live.open({ changed: () => { throw new Error("this page is gone"); }, close: () => { throw new Error("this page is gone"); } });
    const other = reader(live);
    live.begin(1); live.take(text("r1", "Hello.")); live.take(over("r1")); live.end(true);
    expect(page(other.events)).toBe("Hello.");
    live.close();
    expect(other.closed()).toBe(true);
  });

  it("one answer keeps at most 524,288 characters; the chat has the rest", () => {
    const live = chat(), { events } = reader(live), step = "a word ".repeat(10_000);
    live.begin(1);
    for (let piece = 0; piece < 9; piece += 1) live.take(text("r1", step));
    live.take(over("r1"));
    expect(page(events)).toBe(step.repeat(9).slice(0, 524_288));
    live.take(text("r2", "Another step."));
    live.end(true);
    expect(events.at(-1)).toEqual(end(1, true));
    expect(page(events)).toHaveLength(524_288);
  });

  it("a check that takes long is made less often, so a hostile answer cannot stop Studio", () => {
    let now = 0, cost = 100;
    const live = new LiveWords(() => { now += cost; return now; }), { events } = reader(live);
    live.begin(1);
    live.take(text("r1", "One "));
    expect(page(events)).toBe("One ");
    cost = 0; // the check took 100 ms, so the next one waits a second
    now += 800; live.take(text("r1", "two "));
    expect(page(events)).toBe("One ");
    now += 300; live.take(text("r1", "three "));
    expect(page(events)).toBe("One two three ");
    live.take(over("r1")); live.end(true);
    expect(page(events)).toBe("One two three ");
  });
});

describe("who may open a page on them", () => {
  const actor = (principalId: string) => ({ principalId, agentId: "default", demo: false });
  const page = () => { const closed: number[] = []; return { closed, reader: { changed: () => {}, close: () => { closed.push(1); } } }; };

  it("not for a reviewed example or a task in the background", () => {
    for (const descriptor of [{ trial: {} }, { detached: true }] as const) {
      expect(() => liveDoor()(actor("a"), { descriptor, live: chat() } as never, page().reader)).toThrow(expect.objectContaining({
        code: "NATIVE_LIVE_UNAVAILABLE", statusCode: 409, message: "This chat does not show its answer word by word. Read the chat to see the answer." }));
    }
  });

  it("keeps four streams per person and refuses a fifth without closing any", () => {
    const open = liveDoor(), entry = { descriptor: {}, live: chat() } as never;
    const own = Array.from({ length: 4 }, page);
    const streams = own.map(({ reader }) => open(actor("a"), entry, reader));
    expect(() => open(actor("a"), entry, page().reader)).toThrow(expect.objectContaining({ code: "NATIVE_LIVE_BUSY", statusCode: 503 }));
    expect(own.map(({ closed }) => closed.length)).toEqual([0, 0, 0, 0]);
    for (let person = 1; person <= 60; person += 1) open(actor(`person-${person}`), entry, page().reader);
    expect(() => open(actor("late"), entry, page().reader)).toThrow(expect.objectContaining({ code: "NATIVE_LIVE_BUSY", statusCode: 503,
      message: "Too many pages show answers word by word now. Read the chat to see the answer." }));
    streams[3]!.release(); streams[3]!.release();
    open(actor("late"), entry, page().reader);
  });
});
