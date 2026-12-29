import { afterEach, expect, test, vi } from "vitest";
import { whoami } from "../../../src/console/assets/api.js";
import { draft, keepDraft } from "../../../src/console/assets/chat/bar.js";
import { begin, options, skills, tookAnswer, used } from "../../../src/console/assets/chat/server.js";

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

test.each([true, false])("Chat counts an answer choice only for an account (this computer %s)", async thisComputer => {
  const { person } = tab();
  if (thisComputer) Object.assign(person, { thisComputer, account: false, roles: ["OPERATOR"] });
  await whoami();
  await options();
  const send = vi.fn(async () => Response.json({ ok: true, data: { counted: true } }));
  vi.stubGlobal("fetch", send);
  const took = "a".repeat(64), left = "b".repeat(64);
  await tookAnswer(took, left);
  expect(send).toHaveBeenCalledTimes(thisComputer ? 0 : 1);
  if (!thisComputer) expect(send).toHaveBeenCalledWith("/api/v1/about-you/ais", expect.objectContaining({
    method: "POST", body: JSON.stringify({ took, left })
  }));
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
  const health = vi.fn(() => Response.json({ ok: true }));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === "/healthz") return health();
    if (init.method === "POST") sent.push(JSON.parse(String(init.body)));
    if (url.includes("/turn?")) throw new Error("lost");
    const data = url.includes("/next?") ? next : url.includes("/fork?") ? { taskId: "b".repeat(64), revision: 1, state: "idle" } : chat;
    return Response.json({ ok: true, data });
  });
  await suggest(api);
  expect(state.fail).toMatchObject({ next });
  expect(sent).toHaveLength(0);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await acts["ask-next"]("", {}, api);
    await acts["ask-next"]("", {}, api);
    // Both lost replies share one health check in this tab.
    await vi.runOnlyPendingTimersAsync();
    expect(health).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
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

import { aiFor, stateFor } from "../../../src/console/assets/chat/flow.js";
import { dropChoices, keepChoices, keptChoices, staying } from "../../../src/console/assets/chat/kept.js";

test("a reload keeps what the person chose for a new chat, and never work after leaving", async () => {
  tab();
  await whoami();
  const digest = "f".repeat(64), web = { available: true, message: "" };
  const can = { providers: [{ id: "ollama", local: true, web }, { id: "openai", web, credential: { configured: true } }, { id: "anthropic", credential: { configured: true } }],
    scope: { ready: true, digest }, limits: { maxPromptBytes: 16384 } };
  const usual = aiFor(can, null), gpt = { provider: "openai", model: "m" }, state = { can, chats: [] };
  const keep = (more: object) => keepChoices({ ...stateFor(state, null), can, ...more }, usual);
  expect(usual).not.toMatchObject(gpt);
  const validation = { configSha256: "a".repeat(64), checkIds: ["a"] };
  keep({ ai: gpt, folder: digest, settings: { maxSteps: 5, maxTokens: 900, detached: true, validation }, tune: { thinking: "high" } });
  expect(stateFor(state, null)).toMatchObject({ ai: gpt, folder: digest, work: true, web: false, settings: { maxSteps: 5, maxTokens: 900 }, tune: { thinking: "high" }, notice: "" });
  expect(stateFor(state, null).settings).toEqual({ maxSteps: 5, maxTokens: 900 });
  const matching = { ...can, validation: { ready: true, configSha256: validation.configSha256 } };
  expect(stateFor({ ...state, can: matching }, null).settings).toEqual({ maxSteps: 5, maxTokens: 900, validation });
  // The rules of the folder changed meanwhile: it stays the place, and the person reads that the new rules count.
  const changed = stateFor({ ...state, can: { ...can, scope: { ready: true, digest: "e".repeat(64) } } }, null);
  expect(changed).toMatchObject({ folder: "e".repeat(64), notice: "The rules of the folder changed since you chose it. Your chat begins with the new ones." });
  // The AI is gone, and with it the choices that were made for it.
  expect(stateFor({ ...state, can: { ...can, providers: [can.providers[0]] } }, null)).toMatchObject({ tune: {}, settings: { maxSteps: 5 } });
  keep({ ai: gpt, web: true, folder: null });
  expect(stateFor(state, null)).toMatchObject({ web: true, folder: null });
  expect(stateFor({ ...state, can: { ...can, providers: [can.providers[2]] } }, null).web).toBeNull();
  expect(stateFor(state, null).web).toBe(true);
  keep({ ai: usual, web: false, settings: {}, tune: {} }); // nothing chosen: a later usual AI counts
  expect(keptChoices()).toEqual({});
  keep({ ai: gpt });
  dropChoices();
  expect(stateFor(state, null).ai).toEqual(usual);
});

test("the limits stay with another AI and another access. Checks and work after leaving go with the folder", () => {
  const all = { maxSteps: 5, maxTokens: 900, detached: true, validation: { checkIds: ["a"] } };
  expect(staying(all, "digest")).toEqual(all);
  expect(staying(all, null)).toEqual({ maxSteps: 5, maxTokens: 900 });
  expect(staying({}, "digest")).toEqual({});
});

test("a reload keeps the folder copy chosen for a first question", async () => {
  tab();
  await whoami();
  const digest = "d".repeat(64);
  const can = { providers: [{ id: "stub", model: "fixed" }], scope: { ready: true, digest }, limits: { maxPromptBytes: 16384 } };
  const state = { can, chats: [] };
  keepChoices({ ...stateFor(state, null), can, ai: { provider: "stub" }, folder: digest, settings: { folderCopy: "garden" } }, null);
  expect(stateFor(state, null)).toMatchObject({ folder: digest, settings: { folderCopy: "garden" } });
});

test.each(["workspace", "none"])("a reloaded copy follows a set-up with tools %s", async tools => {
  tab();
  await whoami();
  const server = await import("../../../src/console/assets/chat/server.js");
  const { fromAddress, setupLines } = await import("../../../src/console/assets/chat/setups.js");
  const setup = { name: "Reports", tools, provider: "ollama", model: "desk", about: "Reports" };
  const digest = "f".repeat(64), can = { providers: [{ id: "ollama", local: true }], scope: { ready: true, digest } };
  const state = { can, chats: [] }, settings = { folderCopy: "garden" };
  keepChoices({ ...stateFor(state, null), can, folder: digest, ai: setup, settings }, null);
  const view = { ...stateFor(state, null), can };
  const offered = vi.spyOn(server, "setups").mockResolvedValue([setup]);
  try {
    const next = await fromAddress(view, setup.name);
    expect(next).toMatchObject({ setup, settings: tools === "workspace" ? settings : {}, folder: tools === "workspace" ? digest : null });
    if (tools === "none") expect(next.notice).toContain("The copy stays as it is");
    else expect(String(setupLines([setup], { ...view, folderCopy: "garden" }))).toContain("in the copy garden");
  } finally { offered.mockRestore(); }
});

test.each(["some", "none", "unavailable", "usual", "agent"])("a reloaded copy follows the folder and tools for %s", async scenario => {
  const { path } = tab();
  await whoami();
  const choices = await import("../../../src/console/assets/choices.js");
  const choice = vi.spyOn(choices, "chosen").mockImplementation(id => id === "start.folder" && scenario === "usual");
  const digest = "a".repeat(64), fresh = "b".repeat(64), ai = { provider: "stub" };
  const can = { providers: [{ id: "stub", model: "fixed" }], scope: { ready: true, digest, chatTools: ["fs.read", "bash"] } };
  const state = { can, chats: [] }, settings = { folderCopy: "garden", toolNames: ["fs.read", "bash"] };
  try {
    keepChoices({ ...stateFor(state, null), can, folder: digest, ai, settings }, null);
    if (scenario === "agent") {
      Object.assign(path, { search: "?agent=reports" });
      expect(keptChoices()).toEqual({});
      Object.assign(path, { search: "" });
      expect(stateFor(state, null).settings).toEqual(settings);
      return;
    }
    const scope = { ready: scenario !== "unavailable", digest: fresh, chatTools: scenario === "none" ? [] : ["fs.read"] };
    const next = stateFor({ ...state, can: { ...can, scope } }, null);
    if (scenario === "none" || scenario === "unavailable") {
      expect(next).toMatchObject({ folder: null, work: false, notice: "The rules of the folder changed. Choose the folder again." });
      expect(next.settings).toEqual({});
    } else {
      expect(next).toMatchObject({ folder: fresh, work: true, settings: { folderCopy: "garden", toolNames: ["fs.read"] } });
      if (scenario === "some") expect(next.notice).toContain("Your chat begins with the new ones.");
    }
  } finally { choice.mockRestore(); }
});

test.each(["some", "none", "new checks", "no storage", "none without storage", "none in set-up", "stale without storage"])("a new chat with a set-up keeps personal limits when folder rules change (%s)", async scenario => {
  const { person } = tab();
  await whoami();
  const { rulesAgain } = await import("../../../src/console/assets/chat/record.js");
  const { startOptions } = await import("../../../src/console/assets/chat/send.js");
  const stale = scenario === "stale without storage";
  const setup = { name: "Reports", fingerprint: "a".repeat(64), provider: "ollama", model: "desk", tools: "workspace",
    ...(stale && { toolNames: ["fs.read", "ls", "fs.write"], toolsDigest: "old" }) };
  const validation = { configSha256: "b".repeat(64), checkIds: ["notes"] };
  const can = { providers: [{ id: "ollama", local: true }], scope: { ready: true, digest: "old", chatTools: ["fs.read", "ls", "fs.write"] }, validation };
  const limits = { maxSteps: 5, maxTokens: 900 }, tune = { "chat.steps": 5, "chat.max-tokens": "short" };
  const state = { ...stateFor({ can }, null), can, chats: [], ai: setup, setup, tune, folder: "old", work: true, settings: { ...limits, validation, toolNames: ["fs.read", "ls"] } };
  const set = (patch: object) => Object.assign(state, patch);
  if (scenario.endsWith("storage")) vi.stubGlobal("sessionStorage", undefined);
  keepChoices(state, null);
  const none = scenario.startsWith("none"), chatTools = none && scenario !== "none in set-up" ? ["fs.write"] : ["fs.read", "fs.write"];
  const signed = scenario === "none in set-up" ? { ...setup, toolsDigest: "new", toolNames: ["fs.write"] } : setup;
  const next = { ...can, nativeCsrfToken: person.nativeCsrfToken, scope: { ready: true, digest: "new", chatTools },
    validation: scenario === "new checks" ? { configSha256: "c".repeat(64) } : validation };
  vi.stubGlobal("document", { getElementById: () => null });
  vi.stubGlobal("history", { replaceState: vi.fn() });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const list = { chats: [], notes: [], readFolders: { reports: "docs" } };
  vi.stubGlobal("fetch", async (url: string) => Response.json({ ok: true,
    data: url.includes("/options") ? next : url.includes("/chats/terminal?") ? list : { setups: [signed] } }));
  await rulesAgain({ state, draw: set, set });
  await vi.waitFor(() => expect(state).toHaveProperty("readFolders", list.readFolders));
  const sent = startOptions(state);
  if (none) {
    expect(state).toMatchObject({ setup: null, folder: null, work: false, notice: "The rules of the folder changed. Choose the folder again." });
    expect(sent).toEqual({ tools: "none", ...limits, settings: tune });
  } else {
    if (stale) expect(state.notice).toContain("starts without the set-up");
    expect(sent).toEqual({ tools: "workspace", ...(!stale && { setup: { name: setup.name, fingerprint: setup.fingerprint } }), toolsDigest: "new",
      toolNames: ["fs.read"], ...limits, settings: tune, ...(scenario !== "new checks" && { validation }) });
  }
});
