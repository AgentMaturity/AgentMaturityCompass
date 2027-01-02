import { afterEach, expect, test, vi } from "vitest";
import { goal, goOnActs, goOnLine, goOnWithList } from "../../../src/console/assets/chat/goOn.js";
vi.mock("../../../src/console/assets/chat/every.js", async original => ({ ...await original<object>(), everyLine: (state: { repeating?: boolean }) => state.repeating }));

const { ask, refuse, get, beside, box, draft } = vi.hoisted(() => ({
  ask: vi.fn(), refuse: vi.fn(), get: vi.fn(), beside: vi.fn(), box: { value: "" }, draft: vi.fn()
}));
vi.mock("../../../src/console/assets/api.js", async original => ({ ...await original<object>(), apiGet: get }));
vi.mock("../../../src/console/assets/chat/ask.js", async original => ({ ...await original<object>(), ask, refuse }));
vi.mock("../../../src/console/assets/chat/background.js", async original => ({ ...await original<object>(), runsBeside: beside }));
vi.mock("../../../src/console/assets/chat/bar.js", async original => ({
  ...await original<object>(), field: () => box, write: (text: string) => { box.value = text; }, keepDraft: draft
}));
vi.mock("../../../src/console/assets/chat/flow.js", async original => ({ ...await original<object>(), now: (state: object) => state }));
vi.mock("../../../src/console/assets/chat/setup.js", async original => ({ ...await original<object>(), setupProblem: () => "" }));
vi.mock("../../../src/console/assets/look/cover.js", async original => ({ ...await original<object>(), coverActs: {}, coverPerson: vi.fn(), startCover: vi.fn(), coverLine: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

const run = { goal: "build", id: "q", sent: 2, most: 3 };
function page(change: object = {}, more: object = {}) {
  const task = { provider: "stub", lastClientRequestId: "q", turnEndReason: "complete", tools: "workspace", ...change };
  const state = { task, chat: { task }, ai: { provider: "stub" }, files: [], turns: [], open: "one", folder: true,
    busy: false, goOn: null as typeof run | null, ...more };
  const set = (patch: object) => Object.assign(state, patch);
  box.value = "/goal build";
  beside.mockResolvedValue(false);
  ask.mockResolvedValue(true);
  return { state, set, draw: set, me: { roles: [] as string[] }, say: vi.fn(), show: vi.fn(), shut: vi.fn(), toast: vi.fn() };
}

async function afterRound(change: object, more: object = {}) {
  const api = page(change, { goOn: run, ...more });
  goOnWithList(api);
  await new Promise<void>(resolve => setImmediate(resolve));
  return api;
}

test.each([
  ["checks-passed", "The goal is reached"], ["editable-check", "The goal is reached"],
  ["check-approval-not-given", "did not get a yes"], ["check-timed-out", "took too long"],
  ["check-cancelled", "check was stopped"], ["check-refused-before-run", "did not let a check run"],
  ["check-before-last-change", "changed after"], ["background-work-running", "still runs"],
  ["day-limit", "limit for today"], ["no-changes", "changed no file"], ["unknown", "no check ran to its end"]
])("the goal explains the final check result %s", async (reason, words) => {
  const api = await afterRound({ completion: { status: reason, reason, check: { status: reason, reason } } });
  expect(api.say).toHaveBeenCalledWith(expect.stringContaining(words));
  expect(ask).not.toHaveBeenCalled();
});

test.each(["complete", "cancelled", "failed"])("a change to watched files ends the goal when the answer is %s", async turnEndReason => {
  const api = await afterRound({ turnEndReason, completion: { check: { testsChanged: true } } }, { fail: turnEndReason === "failed" });
  expect(api.say).toHaveBeenCalledWith(expect.stringContaining("changed files that the checks use"));
  expect(ask).not.toHaveBeenCalled();
});

test.each([["complete", "Repair the work"], ["max_steps", "Go on until"]])("round three follows %s with work left", async (turnEndReason, words) => {
  await afterRound({ turnEndReason, completion: { reason: "checks-failed" } });
  expect(ask.mock.calls[0]?.[1]).toContain(words);
  expect(ask.mock.calls[0]?.[1]).toContain("3 of 3");
  expect(ask.mock.calls[0]?.[5]).toBe(true);
});

test.each([
  [{ lastClientRequestId: "other" }, "another message"],
  [{ completion: { reason: "checks-failed" } }, "all rounds are used"],
  [{ stop: { condition: "max-cost-usd", holds: true, at: 4 } }, "4.00 dollars"],
  [{ stop: { condition: "max-tokens", holds: true, at: 4000 } }, "4,000 tokens"]
] as const)("the goal stops at %s", async (change, words) => {
  const api = await afterRound(change, { goOn: { ...run, sent: 3 } });
  expect(api.say).toHaveBeenCalledWith(expect.stringContaining(words));
  expect(ask).not.toHaveBeenCalled();
});

test.each([
  [{ ai: { helperId: "codex" } }, "not with a program"], [{ folder: false }, "Start a new chat"],
  [{ folder: false, task: null }, "Choose “A folder”"], [{ way: "read" }, "changes nothing"],
  [{ way: "plan" }, "changes nothing"], [{ setup: { asking: "plan" } }, "changes nothing"],
  [{ files: [{}] }, "Take the file out"], [{ task: { handed: {} } }, "waits for your answer"],
  [{ busy: true }, "Wait until"], [{ goOn: run }, "Wait until"], [{ ai: null }, "Choose an AI"]
] as const)("a goal explains why it cannot start for %s", async (more, words) => {
  const api = page({}, more);
  await goal(api, box.value);
  expect(refuse).toHaveBeenCalledWith(api, expect.stringContaining(words));
  expect(api.show).not.toHaveBeenCalled();
});

test.each([true, false])("a folder copy works without commands on a new or open chat (%s)", async fresh => {
  const api = page({}, { folderCopy: "copy", ...(fresh && { task: null }) });
  await goal(api, box.value);
  expect(String(api.show.mock.calls[0]?.[0])).toContain("works without commands");
  expect(get).not.toHaveBeenCalled();
});

test.each([[true, true], [true, false], [false, true], [false, false]])("the goal shows watched files for owner %s with watch %s", async (owner, watch) => {
  const api = page();
  if (owner) api.me.roles.push("OWNER");
  get.mockResolvedValue({ data: { checks: { checks: [{ title: "unit tests", allowed: true }], tells: true, watch: watch ? ["tests/**"] : [] } } });
  await goal(api, box.value);
  expect(get).toHaveBeenCalledWith("/api/v1/policy/ai-rules");
  const text = String(api.show.mock.calls[0]?.[0]);
  expect(text).toContain("unit tests");
  expect(text.includes("does not watch")).toBe(!watch);
  expect(text.includes("Let AMC watch")).toBe(owner && !watch);
});

const begin = (api: ReturnType<typeof page>) => goOnActs["goal-start"]('[3,"build"]', undefined, api);
test.each(["busy", "offline", "unsent"])("the goal draft returns when the message stays here (%s)", async why => {
  const api = page();
  if (why === "offline") beside.mockRejectedValueOnce(new Error("offline"));
  if (why === "busy") beside.mockResolvedValueOnce(true);
  if (why === "unsent") ask.mockResolvedValueOnce(false);
  await begin(api);
  expect(box.value).toBe("/goal build");
  expect(draft).toHaveBeenLastCalledWith("one", box.value);
  expect(api.state.goOn).toBeNull();
  expect(ask).toHaveBeenCalledTimes(why === "unsent" ? 1 : 0);
});

test("the first round accepts instructions for the whole chat after the question", async () => {
  const api = page({}, { chat: null, task: null });
  await begin(api);
  api.set({ sent: { id: "first", text: ask.mock.calls[0]![1] + "\nUse plain English." } });
  goOnWithList(api);
  expect(api.state.goOn).toMatchObject({ sending: false, sent: 1, id: "first" });
});

test("goal off describes a running answer only until it ends", async () => {
  const api = page({}, { goOn: run, busy: true });
  await goal(api, "/goal off");
  expect(String(goOnLine(api.state))).toContain("goes on to its end");
  api.set({ busy: false });
  expect(String(goOnLine(api.state))).not.toContain("goes on to its end");
});

test("a new Codex chat has no goal notice", () => {
  expect(goOnLine({ ai: { helperId: "codex" } })).toBeFalsy();
});

test("a repeating question must end before a goal starts", async () => {
  const api = page({}, { repeating: true });
  await goal(api, "/goal build");
  expect(refuse).toHaveBeenCalledWith(api, expect.stringContaining("Stop asking"));
});

test("the goal action selects the example after the command", () => {
  const api = page(), select = vi.fn();
  Object.assign(box, { focus: vi.fn(), setSelectionRange: select });
  goOnActs.goal("", {}, api);
  expect(box.value).toBe("/goal the checks pass");
  expect(select).toHaveBeenCalledWith(6, box.value.length);
  expect(draft).toHaveBeenCalledWith("one", box.value);
});
