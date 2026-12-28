import { expect, test, vi } from "vitest";
import { whoami } from "../../../src/console/assets/api.js";
import { capture } from "../../../src/console/assets/chat/admission.js";
import { useChoices } from "../../../src/console/assets/choices.js";
import { options, read } from "../../../src/console/assets/chat/server.js";
import { readGreeting } from "../../../src/console/assets/home/read.js";
import { bar } from "../../../src/console/assets/chat/bar.js";
import { endedBadly, failCard, kindOf } from "../../../src/console/assets/chat/fails.js";
import { now, stateFor } from "../../../src/console/assets/chat/flow.js";
import { checkWeb, folderOptions, setupProblem, taskSetup } from "../../../src/console/assets/chat/setup.js";
import { deliver, startOptions, webMoves } from "../../../src/console/assets/chat/send.js";
import { BUSY_MAC, OWNER, startBrowser, startStandIn } from "./standIn.js";
import { CLAUDE, GPT, clinic, withChat } from "./clinic.js";

const web = { available: true, message: "Anthropic looks things up.", cost: "About a cent per search." };
const off = { available: false, message: "Choose OpenAI Responses to look things up with your key." };
const can = { providers: [{ id: CLAUDE.provider, web }, { id: GPT.provider, web: off }], owner: true,
  scope: { ready: true, tools: [] }, limits: { maxSteps: 256, steps: 64 }, detachedAvailable: true };
const state = { changing: false, pending: null, readOnly: false, chat: null, stale: false,
  open: "new", sent: null, times: [], can, ai: CLAUDE, agent: "default", web: true, folder: false, task: null, files: [], settings: {}, typed: "" };

test("web uses the selected AI's terms, excludes folder work and stays selected on reopening", () => {
  expect(startOptions({ web: true, folder: "old", settings: { detached: true, toolNames: [], validation: {}, acceptanceChecks: [], maxTokens: 400 }, tune: { "chat.max-tokens": "short" } }))
    .toEqual({ tools: "web", settings: { "chat.max-tokens": "short" } });
  expect(String(bar(state, true))).toContain("What it may use: the web");
  expect(String(taskSetup(state))).toContain(web.cost);
  expect(String(folderOptions(state))).not.toMatch(/Only this chat|detached|Check the work with/);
  expect(setupProblem({ ...state, ai: GPT })).toContain(off.message);
  expect(setupProblem({ ...state, can: { ...can, executionBlocked: true, boundary: "Work stopped." } })).toBe("Work stopped.");
  const running = { events: [], task: { tools: "web" } };
  expect(stateFor({ can, chats: [] }, running).web).toBe(true);
  expect([now({ ...state, web: true, chat: running }).web, now({ ...state, web: false, chat: running }).web]).toEqual([true, false]);
  expect(setupProblem({ ...state, web: undefined, ai: GPT, chat: running })).toContain(off.message);
});

test("the usual web counts only where the AI can search, waits for one that can, and never undoes a choice", () => {
  const usual = (more: object) => stateFor({ can, chats: [], ...more }, null).web;
  expect(usual({})).toBe(false);
  vi.stubGlobal("document", { documentElement: {} });
  useChoices({ "ai.web": true });
  try {
    const gpt = { can: { ...can, start: { ais: [GPT] } } }, api = { state: { ...state, web: usual(gpt) as boolean | null }, set: (more: object) => Object.assign(api.state, more), toast: vi.fn() };
    expect([usual({ can: { ...can, start: { ais: [CLAUDE] } } }), api.state.web]).toEqual([true, null]);
    checkWeb(api, CLAUDE);
    expect(api.state.web).toBe(true);
    checkWeb(api, GPT);
    expect([api.state.web, api.toast.mock.calls.length]).toEqual([null, 1]);
    api.state.web = false;
    checkWeb(api, CLAUDE);
    expect(api.state.web).toBe(false);
  } finally { useChoices({ "ai.web": null }); vi.unstubAllGlobals(); }
});

test("only a change of the web makes a copy of a chat", () => {
  expect([webMoves(true, { tools: "none" }), webMoves(false, { tools: "web" }), webMoves(true, { tools: "web" }), webMoves(false, { tools: "none" }),
    webMoves(null, { tools: "web" }), webMoves(undefined, { tools: "web" }), webMoves(true, { tools: "workspace" })]).toEqual([true, true, false, false, false, false, false]);
});

test("a denied or refused web request gives a way to ask without search", () => {
  const kinds = [kindOf({ status: 400, code: "NATIVE_WEB_UNAVAILABLE" }, CLAUDE),
    kindOf({ status: 403, code: "NATIVE_WEB_BLOCKED" }, CLAUDE), endedBadly({ failure: { code: "WEB_REFUSED" } }, null)];
  for (const kind of kinds) {
    expect(String(failCard({ kind, ai: CLAUDE }))).toContain('data-act="ask-plain"');
  }
});

test("a web start and the task submission preview agree with Studio over HTTP", async () => {
  const chat = clinic({ web: { anthropic: web }, say: () => ({ text: "An answer", pace: 0 }) });
  const server = await startStandIn({ me: OWNER, waiting: 0, chat, instead: path => path === "/api/v1/about-you"
    ? { status: 200, body: { ok: true, data: { on: true, allowed: true, lines: [{ on: true, kind: "name", text: "Call me mEeRa." }] } } } : false });
  const location = new URL("/console/chat", server.base), send = fetch;
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location }));
  vi.stubGlobal("location", location);
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => send(new URL(path, server.base), init));
  try {
    await whoami();
    expect(await readGreeting(OWNER)).toBe("mEeRa");
    const setup = await options();
    expect(setup.providers.find((p: { id: string }) => p.id === "anthropic").web).toEqual(web);
    const id = crypto.randomUUID(), words = { prompt: "Search now" };
    const sent = { id, copy: crypto.randomUUID(), words, ai: CLAUDE, web: true,
      settings: { validation: {}, acceptanceChecks: [], detached: true, toolNames: ["fs.read"] } };
    const task = await deliver(sent, null);
    const expected = { agentId: "default", clientRequestId: id, provider: CLAUDE.provider, model: CLAUDE.model, ...words, tools: "web" };
    expect(chat.sent[0]?.body).toEqual(expected);
    expect(capture({ ...sent, body: words, text: words.prompt, files: [] }, CLAUDE, null).body).toEqual(expected);
    const first = await read(task.taskId);
    expect(first.task.tools).toBe("web");
    await deliver({ ...sent, id: crypto.randomUUID(), words: { prompt: "More" } }, first.task);
    expect(chat.sent.at(-1)?.body).toEqual({ prompt: "More", expectedRevision: first.task.revision, clientRequestId: expect.any(String) });
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("switching AI and starting a web chat", async () => {
  const browser = await startBrowser();
  try {
    const older = { ...GPT, model: "gpt-4o", name: "GPT-4o" };
    const chats = clinic({ web: { anthropic: web, openai: off }, say: () => ({ text: "Done", pace: 0 }) });
    await withChat(browser, async ({ page }) => {
      await page.getByRole("heading", { level: 1, name: "What do you need, mEeRa?" }).waitFor();
      const may = page.locator('[data-act="may"]'), pick = page.locator('[data-act="use"][data-val="web"]');
      await may.click();
      expect(await pick.innerText()).toContain(web.cost);
      await pick.click();
      await page.locator('[data-act="who"]').click();
      await page.locator('[data-act="take"]').filter({ hasText: older.name }).click();
      expect(await may.innerText()).toContain("Only this chat");
      await may.click();
      expect(await pick.isDisabled()).toBe(true);
      expect(await pick.innerText()).toContain(off.message);
      await page.keyboard.press("Escape");
      await page.locator('[data-act="who"]').click();
      await page.locator('[data-act="take"]').filter({ hasText: CLAUDE.name }).click();
      await may.click();
      await pick.click();
      await page.locator("#c-in").fill("Search now");
      await page.locator("#c-in").press("Enter");
      await page.getByText("Done", { exact: true }).waitFor();
      expect(chats.sent[0]?.body).toEqual({ agentId: "default", clientRequestId: expect.any(String), provider: CLAUDE.provider,
        model: CLAUDE.model, prompt: "Search now", tools: "web" });
      const plain = page.locator('[data-act="use"][data-val="chat"]');
      await may.click();
      await plain.click();
      expect(await may.innerText()).toContain("Only this chat");
      await page.getByText("From your next message on, the web is off in this chat.").waitFor();
      await page.locator("#c-in").fill("Without it");
      await page.locator("#c-in").press("Enter");
      await vi.waitFor(() => expect(chats.sent.filter(({ path }) => path.endsWith("/turn"))).toHaveLength(1), BUSY_MAC);
      expect(chats.sent.find(({ path }) => path.endsWith("/fork"))?.body).toMatchObject({ words: true, replaces: true, tools: "none", provider: CLAUDE.provider });
      await page.locator('[data-act="stop"]').waitFor({ state: "detached" });
      await may.click();
      await pick.click();
      await page.getByText("Anthropic can then look things up on the web for this chat. It chooses the search words from what you wrote.").waitFor();
      await page.getByRole("button", { name: "Use the web", exact: true }).click();
      expect(await may.innerText()).toContain("The web");
      await page.locator("#c-in").fill("Unsent");
      await may.click();
      expect([await plain.isDisabled(), await page.locator('[data-act="use"][data-val="folder"]').isDisabled()]).toEqual([false, true]);
      await page.getByRole("button", { name: "Start a new chat", exact: true }).click();
      await page.locator(".c-start").waitFor();
      expect(await page.locator("#c-in").inputValue()).toBe("Unsent");
      expect(await may.innerText()).toContain("Only this chat");
    }, { at: "?chat=new", chats, knows: [CLAUDE, older], answers: { instead: path => path === "/api/v1/about-you"
      ? { status: 200, body: { ok: true, data: { on: true, allowed: true, lines: [{ on: true, kind: "name", text: "Call me mEeRa." }] } } } : false },
      options: { viewport: { width: 1440, height: 900 } } });
  } finally { await browser.close(); }
}, BUSY_MAC);

test("the hidden attachment chooser has its own name", () => {
  expect(String(bar(state, true))).toMatch(/<label[^>]*for="c-file">[^<]+<\/label>/);
});

test("a question from the page wakes a resting chat and leaves a paused one for its person", async () => {
  const chat = clinic({ say: () => ({ text: "Answer", pace: 0 }) });
  const server = await startStandIn({ me: OWNER, waiting: 0, chat });
  const location = new URL("/console/chat", server.base), send = fetch;
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location }));
  vi.stubGlobal("location", location);
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => send(new URL(path, server.base), init));
  try {
    await whoami();
    const sent = () => ({ id: crypto.randomUUID(), copy: crypto.randomUUID(), words: { prompt: "More" }, ai: CLAUDE, byItself: true });
    const resting = chat.add(["One", "First"], { model: CLAUDE.model });
    await deliver(sent(), resting.view);
    expect(chat.sent.slice(-2).map(({ path, body }) => [path.split("/").at(-1), body.byItself])).toEqual([["resume", true], ["turn", true]]);
    const paused = chat.add(["Two", "Second"], { model: CLAUDE.model, pausedByPerson: true });
    const message = sent();
    await expect(deliver(message, paused.view)).rejects.toMatchObject({ code: "NATIVE_CHAT_PAUSED" });
    expect(chat.sent.at(-1)?.path).toMatch(/\/resume$/);
    expect(paused.view.pausedByPerson).toBe(true);
    await expect(deliver({ ...sent(), ai: GPT, takeOver: true }, paused.view)).rejects.toMatchObject({ code: "NATIVE_CHAT_PAUSED" });
    expect(chat.sent.at(-1)?.body).toMatchObject({ byItself: true, takeOver: true });
    await deliver({ ...message, byItself: false }, paused.view);
    expect(chat.sent.slice(-2).map(({ path, body }) => [path.split("/").at(-1), body.byItself])).toEqual([["resume", undefined], ["turn", undefined]]);
    expect(paused.view.pausedByPerson).toBeUndefined();
  } finally { vi.unstubAllGlobals(); await server.close(); }
});
