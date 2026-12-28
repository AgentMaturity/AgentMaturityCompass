import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { known, nameOf, recall, remember } from "../../../src/console/assets/chat/ais.js";
import { turnsOf } from "../../../src/console/assets/chat/turns.js";
import { now, put, stateFor, usable } from "../../../src/console/assets/chat/flow.js";
import { talk } from "../../../src/console/assets/chat/talk.js";
import { list } from "../../../src/console/assets/chat/list.js";
import { bar } from "../../../src/console/assets/chat/bar.js";

// These render checks run without the page observer.
vi.mock("../../../src/console/assets/look/cover.js", async original => ({ ...await original<object>(), coverActs: {}, coverPerson: vi.fn(), startCover: vi.fn(), coverLine: vi.fn() }));

const id = "a".repeat(64);
const task = { taskId: "program:" + id, helperId: "codex", revision: 1, state: "ready", updatedAt: Date.now() };
const can = { providers: [{ id: "codex" }, { id: "stub" }] };
const events = [
  { cursor: 1, turn: 1, kind: "question", text: "Hello", recordId: "q" },
  { cursor: 2, turn: 1, kind: "answer", text: "**Hi** <b>", recordId: "a" }
];

afterEach(() => vi.unstubAllGlobals());

test("a helper never joins the order, even from stale storage", () => {
  let saved = JSON.stringify([{ provider: "codex", model: null }, { provider: "stub" }]);
  vi.stubGlobal("localStorage", { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } });
  expect(nameOf(known(task))).toBe("Codex");
  remember(known(task));
  expect(recall().map(row => row.provider)).toEqual(["stub"]);
  expect(usable(can)).toEqual(recall());
});

test("one list keeps the two ID spaces separate and a helper gives plain answers with a record", () => {
  const native = { taskId: id, provider: "stub", state: "idle", updatedAt: task.updatedAt - 10 };
  const chats = put([native], task);
  expect(chats).toEqual([task, native]);
  const state = { can, chats, names: {}, archived: false, programs: { words: { answer: "Only the exchange." } }, ...stateFor({ can }, { task, events }) };
  const view = now(state);
  expect(String(list(state))).toContain("Helper");
  expect(turnsOf(events, task)).toMatchObject([{ you: "Hello", say: "**Hi** <b>", record: "a" }]);
  const answer = String(talk(view));
  for (const word of ["**Hi** &lt;b&gt;", "Recorded", "Only the exchange.", "Copy", "Shorter", "Simpler", "As steps"]) {
    expect(answer).toContain(word);
  }
  expect(answer).not.toMatch(/<b>|\$|undefined|NaN|\[object|token/i);
  expect(String(bar({ ...view, skilled: true }, false))).not.toMatch(/type="file"|data-act="may"|data-act="who"|skill/i);
});

import { helperGroup, programProblem, reviewSheet } from "../../../src/console/assets/chat/programView.js";
import { discover } from "../../../src/console/assets/chat/server.js";
import { helperFailures } from "../../../src/llm/aiFailures.js";

test("each route code and recorded failure has a sentence", () => {
  const sources = ["acp/client/helpers", "acp/client/helperProcess", "api/programTasksRouter", "studio/programAdmission",
    "studio/programHistory", "studio/programTasks", "studio/programTurn"].map(file => readFileSync("src/" + file + ".ts", "utf8")).join("\n");
  const codes = new Set([...sources.matchAll(/new ProgramError\(\s*\d+,\s*"([A-Z_]+)"|apiError\(res,\s*\d+,[^;]*?,\s*"([A-Z_]+)"\)/g)]
    .map(match => match[1] ?? match[2]));
  expect(codes.size).toBeGreaterThanOrEqual(14);
  for (const code of codes) {
    const sentence = programProblem({ code });
    expect(sentence, code).not.toBe(programProblem({}));
    expect(sentence).toMatch(/\.$/);
  }
  expect(programProblem({ code: "POLICY_BLOCKED", message: "Stop for this workspace." })).toBe("Stop for this workspace.");
  const reasons = sources.match(/readonly reason: ([^)]*)\)/)?.[1]?.match(/[A-Z_]{3,}/g);
  expect(reasons?.sort()).toEqual(Object.keys(helperFailures).sort());
  for (const text of Object.values(helperFailures)) {
    const chat = { task: { ...task, state: "stopped" }, events: [events[0], { turn: 1, kind: "failure", text }] };
    const page = String(talk(now(stateFor({ can }, chat))));
    expect(page).toContain(text);
    expect(page).toContain("Go on with Codex");
    expect(page).not.toContain("instead");
  }
});

test("the chooser explains account and role limits, escapes long rows and never starts disabled helpers", async () => {
  const programs = await discover({ thisComputer: true, account: false });
  expect(String(helperGroup({ programs }))).toMatch(/A helper needs an account on this computer\..*data-act="amc-account" data-val="Use a helper".*Make an account/);
  expect(String(helperGroup({ programs: await discover({ roles: ["VIEWER"] }) }))).toContain("owner");
  const words = { group: "Helpers that work by themselves", payer: "Cost", history: "History", scope: "Scope", warning: "Warning" };
  const row = { id: "codex", name: "Codex", enabled: true, digest: id, company: "<b>", path: "/Mac" };
  const helpers = [row, ...Array.from({ length: 99 }, () => ({ id: "off", name: "<b>" + "a".repeat(1000), enabled: false, reason: "Wait." }))];
  const data = { helpers, words };
  const group = String(helperGroup({ programs: data }));
  expect(group.match(/<button/g)).toHaveLength(1);
  expect(group.match(/Wait\./g)).toHaveLength(99);
  expect(group).not.toContain("<b>");
  expect(String(helperGroup({ programs: data, fail: {} }))).toBe("");
  expect(String(helperGroup({ programs: data, files: [{}] }))).not.toContain("<button");
  const review = String(reviewSheet(data, { prompt: "<script>" }));
  for (const word of ["Warning", "History", "Scope", "Cost", "/Mac", id, "&lt;b&gt;", "Ask Codex", "Not now"]) expect(review).toContain(word);
  expect(review).not.toContain("<script>");
  expect(review.match(/class="btn go"/g)).toHaveLength(1);
});

import { whoami } from "../../../src/console/assets/api.js";
import { options } from "../../../src/console/assets/chat/server.js";
import { ask } from "../../../src/console/assets/chat/ask.js";
import { catchUp } from "../../../src/console/assets/chat/flow.js";
import { helper, leaveProgram, programActs } from "../../../src/console/assets/chat/program.js";
import { ChatStandIn } from "./chatStandIn.js";
import { OWNER, startStandIn } from "./standIn.js";

test("the page spends each decision once, keeps the question through sign-in and leaves the chat open", async () => {
  const chat = new ChatStandIn(), program = chat.programs;
  program.enabled = true;
  program.signedIn = false;
  const { base, close } = await startStandIn({ me: OWNER, chat, waiting: 0 });
  const request = fetch, location = { pathname: "/console/chat", search: "" };
  const field = { value: "First", focus() {} };
  try {
    vi.stubGlobal("location", location);
    vi.stubGlobal("window", { location });
    vi.stubGlobal("CSS", { supports: () => true });
    vi.stubGlobal("history", { replaceState: vi.fn() });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      headers.set("origin", base);
      return request(base + url, { ...init, headers });
    });
    await whoami();
    const can = await options(), programs = await discover(OWNER);
    vi.stubGlobal("document", { getElementById: () => field });
    const state = { ...stateFor({ can }, null), ai: helper, can, programs, chats: [], names: {} };
    const set = (patch: object) => Object.assign(state, patch);
    const api = { state, me: OWNER, set, draw: set, show: vi.fn(), shut: vi.fn(), ask: vi.fn(), say: vi.fn(), toast: vi.fn() };
    const welcome = String(bar(now(state), true));
    expect(welcome).toContain("Codex");
    expect(welcome).not.toMatch(/A long answer costs|An answer costs|You pay .* for each answer|Your ChatGPT plan pays/);
    const confirm = (step: string) => programActs["confirm-helper"](step, { isConnected: true, closest: () => true }, api);
    await ask(api, field.value);
    expect(program.calls).toEqual([]);
    await Promise.all([confirm("ask"), confirm("ask")]);
    await confirm("login");
    expect(field.value).toBe("First");
    expect(program.prompts).toEqual([]);
    await confirm("check");
    expect(field.value).toBe("");
    expect(program.calls).toEqual(["review", "status", "review", "login", "review", "status", "review", "start"]);
    const ready = vi.fn();
    vi.stubGlobal("dispatchEvent", ready);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await catchUp(api);
    set({ goOn: { sending: true } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(ready).not.toHaveBeenCalled();
    set({ goOn: null, sent: { id: "second", ai: helper, open: state.open, files: [], before: 1, text: "Next" } });
    await vi.advanceTimersByTimeAsync(500);
    expect(ready).not.toHaveBeenCalled();
    set({ sent: null });
    vi.useRealTimers();
    expect(now(state).turns[0]?.say).toBe("Answer 1");
    field.value = "Next draft";
    await ask(api, "Make it shorter.");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await catchUp(api);
    await vi.advanceTimersByTimeAsync(500);
    expect(ready).toHaveBeenCalledWith(expect.objectContaining({ type: "amc-answer-ready" }));
    vi.useRealTimers();
    expect(program.prompts).toEqual(["First", "Make it shorter."]);
    expect(field.value).toBe("Next draft");
    expect(now(state).turns[1]?.say).toBe("Answer 2");
    leaveProgram(api);
    expect(program.calls.at(-1)).toBe("turn");
    expect(program.chat.state).toBe("ready");
  } finally { vi.useRealTimers(); await close(); }
});

test.each([
  [{ status: 500 }, "AMC could not read your helper chats."],
  [{ status: 403 }, ""],
  [{ code: "HISTORY_UNAVAILABLE" }, "AMC could not check the record. Start a new chat."]
])("the helper list explains a failed read (%j)", async (failure, words) => {
  const { unreadHelpers } = await import("../../../src/console/assets/chat/server.js");
  expect(unreadHelpers(failure)).toBe(words);
});

test.each(["success", "timeout", "left"])("after the first helper list times out the next look ends in %s", async outcome => {
  const { refresh } = await import("../../../src/console/assets/chat/flow.js");
  const server = await import("../../../src/console/assets/chat/server.js");
  const state = { open: null, chat: null, chats: [], late: true, listNotice: "", can, signedOut: false };
  const change = vi.fn((patch: object) => Object.assign(state, patch));
  const look = vi.spyOn(server, "allChats").mockResolvedValue(outcome === "timeout"
    ? { tasks: [], error: { name: "TimeoutError" } } : { tasks: [task], error: undefined });
  try {
    const pending = refresh({ state, draw: change, set: change });
    state.signedOut = outcome === "left";
    await pending;
    if (outcome === "left") expect(change).not.toHaveBeenCalled();
    else expect(state).toMatchObject({ late: false, chats: outcome === "success" ? [task] : [],
      listNotice: outcome === "timeout" ? "AMC could not read your helper chats." : "" });
  } finally { look.mockRestore(); }
});

test("the page names the helpers left out of the price of an answer", () => {
  const paid = { taskId: id, agentId: "default", provider: "openai", state: "idle", revision: 1, usage: { apiCost: { usd: 0.25, basis: "provider-reported" } } };
  const step = { cursor: 2, turn: 1, kind: "tool", text: "delegate reports", toolCallId: "reports", status: "completed" };
  const chat = { task: paid, events: [{ ...events[0], kind: "user" }, step, { ...events[1], kind: "assistant", cursor: 3 }] };
  const view = now({ can, ...stateFor({ can }, chat) });
  expect(String(talk(view))).toContain("$0.25 without its helpers");
});
