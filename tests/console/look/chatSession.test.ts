import { afterEach, expect, test, vi } from "vitest";
import { whoami } from "../../../src/console/assets/api.js";
import { draft, keepDraft } from "../../../src/console/assets/chat/bar.js";
import { begin, options, skills, used } from "../../../src/console/assets/chat/server.js";

afterEach(() => vi.unstubAllGlobals());

function tab() {
  const data = new Map<string, string>();
  const path = { pathname: "/console/chat" };
  const win = Object.assign(new EventTarget(), { location: path });
  vi.stubGlobal("window", win);
  vi.stubGlobal("location", path);
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => data.get(k), setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k)
  });
  const person = { userId: "a", createdTs: 1, roles: ["OWNER"], nativeCsrfToken: "a", thisComputer: false };
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    if (url.endsWith("/auth/me")) return Response.json(person);
    if (url.includes("/options")) return Response.json({ ok: true, data: { nativeCsrfToken: person.nativeCsrfToken } });
    return Response.json({ code: "NATIVE_CSRF_REQUIRED" }, { status: 403 });
  });
  return { path, person, calls, win };
}

test("a draft belongs to one workspace, account and chat across sign-ins", async () => {
  const { path, person } = tab();
  await whoami();
  keepDraft("new", "first question");
  keepDraft("other", "other question");
  path.pathname = "/w/second/console/chat";
  expect(draft("new")).toBe("");
  path.pathname = "/console/chat";
  person.userId = "b";
  await whoami();
  expect(draft("new")).toBe("");
  person.userId = "a";
  person.createdTs++;
  await whoami();
  expect(draft("other")).toBe("");
  person.createdTs--;
  person.nativeCsrfToken = "next";
  await whoami();
  expect(draft("new")).toBe("first question");
  expect(draft("other")).toBe("other question");
});

test("a change of session cannot authorize a retry from the open page", async () => {
  const { person, calls, win } = tab();
  const ended = vi.fn();
  win.addEventListener("amc-session-ended", ended);
  await whoami();
  await options();
  person.nativeCsrfToken = "b";
  await expect(begin({ provider: "stub", prompt: "Hello" })).rejects.toBeDefined();
  expect(calls.filter(path => path.endsWith("native-tasks"))).toHaveLength(1);
  expect(ended).toHaveBeenCalledOnce();
});

test("a person without an account makes no request for skills or personal lines", async () => {
  const { person, calls } = tab();
  person.thisComputer = true;
  await whoami();
  expect(await skills()).toEqual([]);
  expect(await used("chat-id", 1)).toEqual([]);
  expect(calls).toEqual(["/auth/me"]);
});

import { acts, suggest } from "../../../src/console/assets/chat/help.js";
import { now } from "../../../src/console/assets/chat/flow.js";

test("a session without personal chat access never requests a private suggestion", async () => {
  const { calls } = tab();
  const task = { taskId: "a".repeat(64), state: "failed", failure: { code: "QUOTA" }, revision: 2, provider: "anthropic" };
  const state = { canCopyChat: false, open: task.taskId, chat: { task, events: [{ kind: "user", text: "Hello" }] }, times: [], fail: { kind: "used" } };
  await suggest({ state, draw: vi.fn(), set: vi.fn() });
  expect(calls).toEqual([]);
});

test("a browser guess appears only after the service has no suggestion", async () => {
  tab();
  const task = { taskId: "a".repeat(64), state: "failed", failure: { code: "QUOTA" }, revision: 2, provider: "anthropic" };
  const other = { provider: "openai", model: "m" };
  const state = { open: task.taskId, chat: { task, events: [{ kind: "user", text: "Hello" }] }, times: [], fail: { kind: "used", other } };
  const set = (patch: object) => Object.assign(state, patch);
  vi.stubGlobal("fetch", () => Response.json({ ok: true, data: null }));
  expect(now(state).fail.other).toBeUndefined();
  const checked = suggest({ state, draw: set, set });
  expect(now(state).fail.other).toBeUndefined();
  await checked;
  expect(now(state).fail.other).toEqual(other);
});

test("a suggestion only reads until pressed and a lost reply keeps both request ids", async () => {
  tab();
  await whoami();
  await options();
  const task = { taskId: "a".repeat(64), state: "failed", failure: { code: "QUOTA" }, revision: 2, agentId: "default",
    provider: "anthropic", history: { status: "authenticated" } };
  const chat = { task, events: [{ kind: "user", text: "Write a note" }] };
  const next = { provider: "openai", model: "m", name: "GPT", online: true, sentence: "It gets the messages." };
  const state = { open: task.taskId, chat, times: [], fail: { kind: "used" } };
  const set = (patch: object) => Object.assign(state, patch);
  const api = { state, draw: set, set, toast: vi.fn() };
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method === "POST") sent.push(JSON.parse(String(init.body)));
    if (url.includes("/turn?")) throw new Error("lost");
    const data = url.includes("/next?") ? next : url.includes("/fork?") ? { taskId: "b".repeat(64), revision: 1, state: "idle" } : chat;
    return Response.json({ ok: true, data });
  });
  await suggest(api);
  expect(state.fail).toMatchObject({ next });
  expect(sent).toHaveLength(0);
  await acts["ask-next"]("", {}, api);
  await acts["ask-next"]("", {}, api);
  expect(sent[0]).toMatchObject({ words: true, upTo: 0, replaces: true, expectedRevision: 2, provider: "openai", model: "m" });
  expect(sent[1]).toMatchObject({ expectedRevision: 1, prompt: "Write a note" });
  expect(sent.slice(2)).toEqual(sent.slice(0, 2));
});

test("an operator does not request the owner's skills", async () => {
  const { person, calls } = tab();
  person.roles = ["OPERATOR"];
  await whoami();
  expect(await skills()).toEqual([]);
  expect(calls).toEqual(["/auth/me"]);
});
