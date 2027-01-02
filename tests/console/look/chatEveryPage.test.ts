import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { every, everyActs, everyKeys, everyLine, goAgain, moveEvery, stopEvery } from "../../../src/console/assets/chat/every.js";
import { later } from "../../../src/console/assets/chat/later.js";
import { goOnWithList } from "../../../src/console/assets/chat/goOn.js";
import { goOnStudy, studyActs } from "../../../src/console/assets/chat/study.js";
import { partAsk, planAsk } from "../../../src/console/assets/chat/studyWords.js";
import { refusal } from "../../../src/console/assets/look/coverRule.js";

const io = vi.hoisted(() => ({ ask: vi.fn(), write: vi.fn(), waits: vi.fn(), problem: vi.fn(), field: { value: "", focus: vi.fn() } }));
vi.mock("../../../src/console/assets/chat/ask.js", () => ({ ask: io.ask, clean: (text: string) => text.trim(), refuse: vi.fn() }));
vi.mock("../../../src/console/assets/chat/bar.js", () => ({ field: () => io.field, write: io.write, keepDraft: vi.fn() }));
vi.mock("../../../src/console/assets/chat/turns.js", () => ({ moment: () => "at noon", over: () => false }));
vi.mock("../../../src/console/assets/chat/flow.js", () => ({ now: (state: object) => state }));
vi.mock("../../../src/console/assets/chat/waiting.js", () => ({ waitsIn: io.waits }));
vi.mock("../../../src/console/assets/chat/setup.js", () => ({ RESTS: "This chat rests.", setupProblem: io.problem }));

vi.mock("../../../src/console/assets/chat/menus.js", () => ({}));

vi.mock("../../../src/console/assets/chat/connect.js", () => ({}));
vi.mock("../../../src/console/assets/chat/list.js", () => ({}));
vi.mock("../../../src/console/assets/chat/private.js", () => ({}));
vi.mock("../../../src/console/assets/chat/save.js", () => ({}));

const minute = 60000;
function page() {
  const state = { open: "new", ai: { provider: "stub" }, files: [], chat: { task: {} as Record<string, unknown> }, busy: false };
  return { state, set: vi.fn(), draw: vi.fn(), say: vi.fn(), toast: vi.fn() };
}
const closer = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { querySelector: closer });
  io.ask.mockResolvedValue(true);
  io.problem.mockReturnValue("");
});
afterEach(() => { stopEvery(); vi.useRealTimers(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

test.each([false, true])("a resting chat takes the first question from the person and the next one by itself (hidden %s)", async hidden => {
  vi.stubGlobal("document", { hidden, visibilityState: hidden ? "hidden" : "visible", querySelector: closer });
  const api = page();
  io.problem.mockReturnValue("This chat rests.");
  await every(api, "/every 20m 2 times check");
  expect(io.ask).toHaveBeenCalledWith(api, "check", [], undefined, false, false);
  moveEvery("new", "number"); moveEvery("unrelated", "new"); moveEvery("number", "number"); moveEvery("number", "copy");
  api.state.open = "copy";
  expect(String(everyLine(api.state))).toContain("once more");
  await vi.advanceTimersByTimeAsync(20 * minute);
  expect(io.ask).toHaveBeenLastCalledWith(api, "check", [], undefined, false, true);
  expect(api.toast).toHaveBeenCalledWith("That was the last time, so AMC does not ask again.", { stay: true });
  expect(everyLine(api.state)).toBeFalsy();
});

test.each(["busy", "pending", "stale", "changing", "steering", "two", "handed", "waiting"])("a due question waits through %s", async reason => {
  const api = page();
  await every(api, "/every 1m check");
  if (reason === "waiting") io.waits.mockReturnValue(1);
  else if (reason === "handed") api.state.chat.task.handed = { answered: false };
  else Object.assign(api.state, { [reason]: true });
  await vi.advanceTimersByTimeAsync(minute);
  expect(io.ask).toHaveBeenCalledTimes(1);
  Object.assign(api.state, { [reason]: false });
  io.waits.mockReturnValue(0); api.state.chat.task.handed = null;
  goAgain(api); goAgain(api);
  expect(io.ask).toHaveBeenCalledTimes(2);
});

test.each(["pause", "server", "refused", "time", "stopped", "rules", "key", "closed"])("leaves the reason on the page after %s", async why => {
  const api = page();
  await every(api, "/every 1m for 1m check");
  let reason = "This chat needs a look from you";
  if (why === "pause" || why === "server") {
    reason = "You paused this chat";
    if (why === "server") io.ask.mockImplementationOnce(async () => { api.state.chat.task.pausedByPerson = true; return false; });
    else api.state.chat.task.pausedByPerson = true;
  } else if (why === "refused") { Object.assign(api.state, { fail: {} }); reason = "The last answer did not come"; }
  else if (why === "time") { vi.setSystemTime(Date.now() + 2 * minute); reason = "The time is over"; }
  else if (why === "stopped") { api.state.chat.task.turnEndReason = "cancelled"; reason = "The last answer was stopped"; }
  else io.problem.mockReturnValue(why);
  await vi.advanceTimersByTimeAsync(minute);
  expect(io.ask).toHaveBeenCalledTimes(why === "server" ? 2 : 1);
  expect(api.toast).toHaveBeenCalledWith(reason + ", so AMC does not ask again.", { stay: true });
  expect(everyLine(api.state)).toBeFalsy();
});

test.each(["off", "button", "key", "new", "other"])("stops without a lasting note on %s", async how => {
  const api = page();
  await every(api, "/every 1m check");
  if (how === "off") await every(api, "/every off");
  if (how === "button") everyActs["every-off"](null, null, api);
  if (how === "key") everyKeys({ key: "Escape" }, api);
  if (how === "new") { moveEvery("new", "one"); moveEvery("one", "new"); }
  if (how === "other") { api.state.open = "other"; goAgain(api); }
  await vi.advanceTimersByTimeAsync(minute);
  expect(io.ask).toHaveBeenCalledTimes(1);
  expect(api.toast).not.toHaveBeenCalled();
  if (how !== "new" && how !== "other") expect(api.say).toHaveBeenCalledWith("AMC does not ask again.");
});

test("returns a refused first question without replacing its explanation", async () => {
  const api = page();
  io.ask.mockResolvedValueOnce(false);
  await every(api, "/every 1m check");
  expect(io.write).toHaveBeenLastCalledWith("/every 1m check");
  expect(api.toast).not.toHaveBeenCalled();
  expect(everyLine(api.state)).toBeFalsy();
});

test.each([true, false])("preserves only a note from the last question (fresh %s)", async fresh => {
  const api = page(), old = {};
  closer.mockReturnValue(old);
  await every(api, "/every 1m 2 times check");
  io.ask.mockImplementationOnce(async () => { if (fresh) closer.mockReturnValue({}); return true; });
  await vi.advanceTimersByTimeAsync(minute);
  expect(api.toast).toHaveBeenCalledTimes(fresh ? 0 : 1);
  expect(api.say).toHaveBeenCalledTimes(fresh ? 1 : 0);
});

test("a covered screen allows rest and keeps the end of a permission for an uncovered screen", () => {
  vi.stubGlobal("document", { documentElement: { dataset: { covered: "" } } });
  const release = (intent: string) => {
    const options = { method: "POST", body: { expectedRevision: 1, intent } };
    return refusal("/api/v1/native-tasks/test/release", options);
  };
  expect(release("rest")).toBeNull();
  expect(release("end-permission")).toContain("Uncover");
});

test("a pause stops the list and keeps the reason beside the message box", async () => {
  const api = page(), task = { pausedByPerson: true, lastClientRequestId: "message" };
  Object.assign(api.state, { goOn: { id: "message", most: 3, done: 1, sent: 1 }, task, chat: { task } });
  goOnWithList(api);
  await Promise.resolve();
  const why = "AMC stopped going on, because you paused this chat.";
  expect(api.draw).toHaveBeenCalledWith({ goOn: null, goOnEnd: expect.objectContaining({ why, id: "message" }) });
  expect(api.say).toHaveBeenCalledWith(why);
  expect(io.ask).not.toHaveBeenCalled();
});

test("a paused chat leaves the choice of when to try again to its person", () => {
  const view = { task: { taskId: "one", revision: 1 }, turns: [], readOnly: false, fail: { kind: "fault", returnsAt: Date.now() + minute } };
  expect(String(later(view))).toContain("Go on when it is free again");
  expect(later({ ...view, task: { ...view.task, pausedByPerson: true } })).toBe("");
});

test("research sends each next part and the report by itself and waits after a refusal", async () => {
  vi.stubGlobal("addEventListener", vi.fn());
  const api = page(), parts = ["Weather", "Rainfall", "Heat"];
  const answer = (you: string) => ({ you, say: "Details", steps: [] });
  const turns = [answer(planAsk("Climate")), answer(partAsk(parts, 0, "folder"))];
  Object.assign(api.state, { fresh: true, folder: true, task: { turnEndReason: "complete", lastClientRequestId: "one" },
    turns, can: { limits: { maxPromptBytes: 100000 } } });
  await studyActs["study-go"](null, null, api);
  expect(io.ask).toHaveBeenLastCalledWith(api, partAsk(parts, 1, "folder"), [], undefined, false, false);
  turns.push(answer(partAsk(parts, 1, "folder")));
  io.ask.mockResolvedValueOnce(false);
  goOnStudy(api);
  await Promise.resolve();
  expect(io.ask).toHaveBeenLastCalledWith(api, partAsk(parts, 2, "folder"), [], undefined, false, true);
  goOnStudy(api);
  expect(io.ask).toHaveBeenCalledTimes(2);
  await studyActs["study-go"](null, null, api);
  expect(io.ask).toHaveBeenLastCalledWith(api, partAsk(parts, 2, "folder"), [], undefined, false, false);
  turns.push(answer(partAsk(parts, 2, "folder")));
  goOnStudy(api);
  expect(io.ask.mock.lastCall?.[1]).toMatch(/^Write the report now,/);
  expect(io.ask.mock.lastCall?.[5]).toBe(true);
});

test("a list with another step sends the next question by itself when AMC let the chat rest", async () => {
  const api = page();
  const task = { ...api.state.ai, state: "released", lastClientRequestId: "one", turnEndReason: "complete",
    history: { status: "authenticated" }, plans: [{ kind: "todo", text: "[done] Read\n[pending] Summarise" }] };
  io.problem.mockReturnValue("This chat rests.");
  Object.assign(api.state, { goOn: { id: "one", most: 3, done: 0, sent: 1 }, task, chat: { task }, turns: [{ steps: [] }] });
  api.set.mockImplementation((part: object) => Object.assign(api.state, part));
  goOnWithList(api);
  await vi.waitFor(() => { expect(io.ask).toHaveBeenCalled(); });
  expect(io.ask).toHaveBeenCalledExactlyOnceWith(api, "Go on with your list. (AMC sent this for you, 2 of 3.)", [], undefined, false, true);
});

test("a covered screen lets the person search old chats with words alone", () => {
  vi.stubGlobal("document", { documentElement: { dataset: { covered: "" } } });
  const path = "/api/v1/chats/brought";
  const post = (where: string, body: object) => {
    const request = { method: "POST", body };
    return refusal(path + where, request);
  };
  expect(post("/search", { words: "delivery" })).toBeNull();
  expect(post("/search", { words: "delivery", confirmed: true })).toContain("Uncover");
  expect(post("", { chats: [{ title: "Delivery" }] })).toContain("Uncover");
  expect(post("/delete", { confirmed: true, chats: ["delivery"] })).toContain("Uncover");
});
