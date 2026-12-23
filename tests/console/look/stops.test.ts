import { afterEach, expect, test, vi } from "vitest";
import { observeStops, stopText, freezeText } from "../../../src/console/assets/look/stops.js";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const clear = { active: false, kills: [], unverifiable: 0 };
const record = { scope: { kind: "workspace", id: "workspace" }, mode: "stop_all", reason: "review <b>invoices</b>",
  issuedBy: "Ann", issuedTs: Date.now(), signature: "signed" };
const stopped = { ...clear, active: true, kills: [record] };
const unknown = "AMC could not check whether everything is stopped.";

test("only a complete negative answer hides the band", () => {
  expect(stopText(clear)).toBe("");
  expect(stopText(stopped)).toContain("Ann");
  expect(stopText(stopped)).toContain(record.reason);
  for (const status of [null, {}, { ...clear, active: true }, { ...stopped, unverifiable: 1 },
    { ...stopped, kills: [{ ...record, signature: "unsigned" }] }]) expect(stopText(status)).toContain(unknown);
  expect(freezeText({ incidentIds: ["kill-switch:id"], incidents: [] })).toBe("");
  expect(freezeText({ incidentIds: ["integrity"], incidents: [] })).toContain("could not check");
});

test("an event beats a stale read, the timer checks at 30 seconds, and an outage never clears the band", async () => {
  vi.useFakeTimers();
  const events = new EventTarget(), close = vi.fn();
  vi.stubGlobal("EventSource", class { constructor() { return Object.assign(events, { close }); } });
  let finish!: (value: unknown) => void;
  const read = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ data: stopped }).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ data: clear });
  const draw = vi.fn();
  const leave = observeStops(read, "/events/org", draw);
  expect(read).toHaveBeenCalledTimes(1);
  events.dispatchEvent(new Event("KILL_SWITCH_ACTIVATED"));
  await vi.advanceTimersByTimeAsync(0);
  finish({ data: clear });
  await vi.advanceTimersByTimeAsync(29_999);
  expect(read).toHaveBeenCalledTimes(2);
  expect(draw).toHaveBeenLastCalledWith(expect.stringContaining("Ann"));
  await vi.advanceTimersByTimeAsync(1);
  expect(draw).toHaveBeenLastCalledWith(expect.stringContaining(unknown));
  events.dispatchEvent(new Event("KILL_SWITCH_RELEASED"));
  await vi.advanceTimersByTimeAsync(0);
  expect(draw).toHaveBeenLastCalledWith("");
  leave();
  expect(close).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(read).toHaveBeenCalledTimes(4);
});
