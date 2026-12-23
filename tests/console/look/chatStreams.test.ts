import { afterEach, expect, test, vi } from "vitest";
import { follow } from "../../../src/console/assets/chat/live.js";
import { observeStops } from "../../../src/console/assets/look/stops.js";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function fixture() {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const show = (visible: boolean) => { doc.hidden = !visible; doc.dispatchEvent(new Event("visibilitychange")); };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", { location: { pathname: "/console/chat" } });
  class Stream extends EventTarget {
    close = vi.fn();
    readyState = 1;
    static CLOSED = 2;
    constructor() { super(); streams.push(this); }
  }
  const streams: Stream[] = [];
  vi.stubGlobal("EventSource", Stream);
  const id = "b".repeat(64);
  const get = vi.fn(async () => Response.json({ ok: true, data: { task: { taskId: id, revision: 7, state: "running" }, events: [] } }));
  vi.stubGlobal("fetch", get);
  const on = { words: vi.fn(), held: vi.fn(), seen: vi.fn(), lost: vi.fn(), waiting: vi.fn() };
  return { id, on, show, streams, get };
}

test("a hidden answer has no stream, polls at 30 seconds and reads before attaching again", async () => {
  const { id, on, show, streams, get } = fixture();
  const reader = follow(id, on, 7);
  show(false);
  expect(streams[0]!.close).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(29999);
  expect(get).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(get).toHaveBeenCalledOnce();
  show(true);
  expect(streams).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(get).toHaveBeenCalledTimes(2);
  expect(streams).toHaveLength(2);
  reader.stop();
  show(false);
  show(true);
  await vi.advanceTimersByTimeAsync(30000);
  expect(get).toHaveBeenCalledTimes(2);
});

test("only the current revision supplies words and a higher revision triggers a read", async () => {
  const { id, on, streams, get } = fixture();
  const reader = follow(id, on, 7);
  for (const turn of [1, 7, 8]) streams[0]!.dispatchEvent(new MessageEvent("words", { data: JSON.stringify({ turn, text: String(turn), from: 0 }) }));
  expect(on.words.mock.calls).toEqual([["7"]]);
  await vi.advanceTimersByTimeAsync(0);
  expect(get).toHaveBeenCalledOnce();
  reader.stop();
});

test("a refused event stream uses the completed-answer notice and ordinary reads", async () => {
  const { id, on, streams, get } = fixture();
  const reader = follow(id, on, 7);
  streams[0]!.readyState = 2;
  streams[0]!.dispatchEvent(new Event("error"));
  await vi.advanceTimersByTimeAsync(8500);
  expect(on.waiting).toHaveBeenCalledWith(true);
  expect(on.lost).not.toHaveBeenCalled();
  expect(get.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(streams).toHaveLength(1);
  reader.stop();
});

test("the stop band closes while hidden and checks immediately on return", async () => {
  const { streams, show } = fixture();
  const read = vi.fn().mockResolvedValue({ data: { active: false, unverifiable: 0, kills: [] } });
  const stop = observeStops(read, "/events/org", vi.fn());
  show(false);
  expect(streams[0]!.close).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(30000);
  expect(read).toHaveBeenCalledOnce();
  show(true);
  expect(read).toHaveBeenCalledTimes(2);
  expect(streams).toHaveLength(2);
  stop();
  show(true);
  expect(streams).toHaveLength(2);
});
