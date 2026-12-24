import { expect, test, vi } from "vitest";
import { whoami } from "../../../src/console/assets/api.js";
import { capture } from "../../../src/console/assets/chat/admission.js";
import { options, read } from "../../../src/console/assets/chat/server.js";
import { readGreeting } from "../../../src/console/assets/home/read.js";
import { bar } from "../../../src/console/assets/chat/bar.js";
import { endedBadly, failCard, kindOf } from "../../../src/console/assets/chat/fails.js";
import { now } from "../../../src/console/assets/chat/flow.js";
import { folderOptions, setupProblem, taskSetup } from "../../../src/console/assets/chat/setup.js";
import { deliver, startOptions } from "../../../src/console/assets/chat/send.js";
import { BUSY_MAC, OWNER, startBrowser, startStandIn } from "./standIn.js";
import { CLAUDE, GPT, clinic, withChat } from "./clinic.js";

const web = { available: true, message: "Anthropic looks things up.", cost: "About a cent per search." };
const off = { available: false, message: "Choose OpenAI Responses to look things up with your key." };
const can = { providers: [{ id: CLAUDE.provider, web }, { id: GPT.provider, web: off }], owner: true,
  scope: { ready: true, tools: [] }, limits: { maxSteps: 256, steps: 64 }, detachedAvailable: true };
const state = { changing: false, pending: null, readOnly: false, chat: null, stale: false,
  open: "new", sent: null, times: [], can, ai: CLAUDE, agent: "default", web: true, folder: false, task: null, files: [], settings: {}, typed: "" };

test("web uses the selected AI's terms, excludes folder work and stays selected on reopening", () => {
  expect(startOptions({ web: true, folder: "old", settings: { detached: true, toolNames: [], validation: {}, acceptanceChecks: [], maxTokens: 400 }, tune: { "chat.steps": 4 } }))
    .toEqual({ tools: "web", maxTokens: 400, settings: { "chat.steps": 4 } });
  expect(String(bar(state, true))).toContain("What it may use: the web");
  expect(String(taskSetup(state))).toContain(web.cost);
  expect(String(folderOptions(state))).not.toMatch(/Only this chat|detached|Check the work with/);
  expect(setupProblem({ ...state, ai: GPT })).toContain(off.message);
  expect(setupProblem({ ...state, can: { ...can, executionBlocked: true, boundary: "Work stopped." } })).toBe("Work stopped.");
  expect(now({ ...state, web: false, chat: { events: [], task: { tools: "web" } } }).web).toBe(true);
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
    const chats = clinic({ web: { anthropic: web, openai: off }, say: () => ({ text: "Done", pace: 0 }) });
    await withChat(browser, async ({ page }) => {
      await page.getByRole("heading", { level: 1, name: "What do you need, mEeRa?" }).waitFor();
      const may = page.locator('[data-act="may"]'), pick = page.locator('[data-act="use"][data-val="web"]');
      await may.click();
      expect(await pick.innerText()).toContain(web.cost);
      await pick.click();
      await page.locator('[data-act="who"]').click();
      await page.locator('[data-act="take"]').filter({ hasText: GPT.name }).click();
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
      await page.locator("#c-in").fill("Unsent");
      await may.click();
      expect(await pick.isDisabled()).toBe(true);
      await page.getByRole("button", { name: "Start a new chat", exact: true }).click();
      await page.locator(".c-start").waitFor();
      expect(await page.locator("#c-in").inputValue()).toBe("Unsent");
      expect(await may.innerText()).toContain("Only this chat");
    }, { at: "?chat=new", chats, answers: { instead: path => path === "/api/v1/about-you"
      ? { status: 200, body: { ok: true, data: { on: true, allowed: true, lines: [{ on: true, kind: "name", text: "Call me mEeRa." }] } } } : false },
      options: { viewport: { width: 720, height: 900 } } });
  } finally { await browser.close(); }
}, BUSY_MAC);

test("the hidden attachment chooser has its own name", () => {
  expect(String(bar(state, true))).toMatch(/<label[^>]*for="c-file">[^<]+<\/label>/);
});
