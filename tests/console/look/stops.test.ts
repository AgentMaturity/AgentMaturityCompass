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
  for (const status of [null, {}, { ...clear, active: true }, { ...stopped, unverifiable: 1 }, { ...clear, unverifiable: 1 },
    { ...stopped, kills: [{ ...record, signature: "unsigned" }] }]) expect(stopText(status)).toContain(unknown);
  expect(freezeText({ incidentIds: ["kill-switch:id"], incidents: [] })).toBe("");
  expect(freezeText({ incidentIds: ["integrity"], incidents: [] })).toContain("could not check");
});

test("the first sentence says what is stopped, then who did it, when and why", () => {
  expect(stopText(stopped)).toMatch(/^Everything that AMC controls is stopped\. Ann did this at .+\. Reason: review <b>invoices<\/b>$/);
  expect(stopText({ ...stopped, kills: [{ ...record, issuedTs: 0 }] })).toMatch(/Ann did this on /);
  expect(freezeText({ agentId: "night-report", incidentIds: ["1"], incidents: [{ frozenBy: "Ann", createdTs: 0, reason: "wrong file" }] }))
    .toMatch(/^Everything that night-report changes is stopped\. Ann did this on .+\. Reason: wrong file$/);
});

test("the message claims no more than the stop holds, and a damaged record hides no stop", () => {
  const rule = { agentId: "night-report", incidentIds: ["1"], incidents: [{ createdTs: 0, reason: "score fell" }] };
  expect(freezeText(rule)).toMatch(/^Some of what night-report changes is stopped\. This happened on /);
  expect(freezeText({ ...rule, incidentIds: ["1", "integrity"] })).toMatch(/score fell AMC could not check whether this agent is stopped\.$/);
  expect(stopText({ ...stopped, unverifiable: 1 })).toMatch(/^Everything that AMC controls is stopped\. Ann did this /);
  expect(stopText({ ...stopped, kills: [{ ...record, mode: "stop_new_effects", scope: { kind: "provider", id: "openai" } }] }))
    .toMatch(/^A stop for openai is set, but questions to it still go out\. /);
});

test("signed out, the band is silent; without an answer it says once that AMC could not check", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", class extends EventTarget { close() { /* nothing is open */ } });
  const said = async (error: Error): Promise<unknown> => {
    const draw = vi.fn();
    const leave = observeStops(vi.fn().mockRejectedValue(error), "/events/org", draw, "default");
    expect(draw).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    leave();
    return draw.mock.lastCall?.[0];
  };
  expect(await said(Object.assign(new Error("signed out"), { status: 401 }))).toBe("");
  expect(await said(new Error("offline"))).toBe(unknown);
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
