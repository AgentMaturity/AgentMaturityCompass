import { afterEach, expect, test, vi } from "vitest";
import { observeStops, stopText, freezeText } from "../../../src/console/assets/look/stops.js";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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

test("the approvals badge hears creation and decisions outside Approvals without the event data", () => {
  const events = new EventTarget(), target = new EventTarget(), heard: Event[] = [];
  vi.stubGlobal("window", target);
  vi.stubGlobal("EventSource", class { constructor() { return Object.assign(events, { close: vi.fn() }); } });
  target.addEventListener("amc-requests-changed", event => heard.push(event));
  const leave = observeStops(vi.fn().mockResolvedValue({ data: clear }), "/events/org", vi.fn());
  for (const type of ["APPROVAL_REQUEST_CREATED", "APPROVAL_DENIED", "APPROVAL_CANCELLED"])
    events.dispatchEvent(new MessageEvent(type, { data: "private" }));
  leave();
  events.dispatchEvent(new Event("APPROVAL_REQUEST_CREATED"));
  expect(heard).toHaveLength(3);
  expect(heard.every(event => !("data" in event) && !("detail" in event))).toBe(true);
});

test("the frame passes on only the three change types, never account data", () => {
  const events = new EventTarget(), target = new EventTarget(), heard: unknown[] = [];
  vi.stubGlobal("window", target);
  vi.stubGlobal("EventSource", class { constructor() { return Object.assign(events, { close: vi.fn() }); } });
  target.addEventListener("amc-house-changed", event => heard.push((event as CustomEvent).detail));
  const leave = observeStops(vi.fn().mockResolvedValue({ data: clear }), "/events/org", vi.fn());
  const types = ["USERS_CHANGED", "HOUSE_RULES_CHANGED", "SKILLS_CHANGED"];
  for (const type of [...types, "OTHER"]) events.dispatchEvent(new MessageEvent(type, { data: "private" }));
  leave();
  events.dispatchEvent(new Event("USERS_CHANGED"));
  expect(heard).toEqual(types.map(type => ({ type })));
});

import { apiPost } from "../../../src/console/assets/api.js";
import { onReturn } from "../../../src/console/assets/self/reads.js";

test("news of a change this page just saved does not interrupt the next form", async () => {
  const target = Object.assign(new EventTarget(), { location: { pathname: "/console/users" } });
  vi.stubGlobal("window", target);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { querySelector: () => true, getElementById: () => null }));
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ ok: true })));
  const toast = vi.fn();
  const leave = onReturn({ me: { userId: "one", roles: ["OWNER"], issuedTs: 1 }, state: {}, toast }, vi.fn(), ["USERS_CHANGED"]);
  const change = () => target.dispatchEvent(new CustomEvent("amc-house-changed", { detail: { type: "USERS_CHANGED" } }));
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
  const saving = apiPost("/users/full-name", { fullName: "Jo Kay" });
  change();
  await saving;
  change();
  expect(toast).not.toHaveBeenCalled();
  clock.mockReturnValue(7_000);
  change();
  expect(toast).toHaveBeenCalledWith("This changed. Look again.", { stay: true });
  leave?.();
});

test("a form opening during the account read prevents a refresh and a closed page stops listening", async () => {
  const target = Object.assign(new EventTarget(), { location: { pathname: "/console/users" } });
  let editing = false;
  const doc = Object.assign(new EventTarget(), { querySelector: () => editing, getElementById: () => null });
  vi.stubGlobal("window", target);
  vi.stubGlobal("document", doc);
  const me = { userId: "one", roles: ["OWNER"], issuedTs: 1 };
  const request = vi.fn().mockImplementation(async () => Response.json(me));
  vi.stubGlobal("fetch", request);
  const toast = vi.fn(), refresh = vi.fn();
  const leave = onReturn({ me, state: {}, toast }, refresh, ["USERS_CHANGED"]);
  const change = () => target.dispatchEvent(new CustomEvent("amc-house-changed", { detail: { type: "USERS_CHANGED" } }));
  change();
  editing = true;
  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith("This changed. Look again.", { stay: true }));
  expect(refresh).not.toHaveBeenCalled();
  editing = false;
  change();
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  leave?.();
  change();
  expect(request).toHaveBeenCalledTimes(2);
});
