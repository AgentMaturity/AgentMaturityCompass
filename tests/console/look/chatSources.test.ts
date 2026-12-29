import { describe, expect, test, vi } from "vitest";
import type { WebRecord } from "../../../src/llm/web/webEvidence.js";
import { buildLink, talk } from "../../../src/console/assets/chat/talk.js";
import { turnsOf } from "../../../src/console/assets/chat/turns.js";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, startBrowser } from "./standIn.js";

const web: WebRecord = {
  status: "searched", company: "OpenAI", searches: 2, estimated: true, searchCostUsd: 0.02, more: 0,
  listSha256: "a".repeat(64), label: "Read on the web: 2 pages", notice: "AMC kept the list of pages.",
  pages: [
    { title: "", url: "https://other.invalid/read", cited: false, citations: [] },
    { title: "<img src=x> **Clinic**", url: "https://clinic.invalid/news", cited: true,
      citations: [{ block: 1, start: 0, end: 2 }] }
  ]
};

function render(source: WebRecord, busy = false): string {
  const task = { taskId: "clinic-id", tools: "web", provider: "openai-responses", turnEndReason: "complete" };
  const turns = turnsOf([{ kind: "user", text: "When?" },
    { kind: "assistant", text: "First", web: { ...web, label: "Old list" } },
    { kind: "assistant", text: "🌍a next", web: source }], task);
  expect(turns[0].say).toBe("First\n\n🌍a next");
  return String(talk({ turns, task, used: [], writer: task, busy }));
}

test("the latest list cites the right Unicode block, with escaped titles and uncited pages folded", () => {
  const result = render(web);
  expect(result).toContain(web.label);
  expect(result).toMatch(/🌍a(?:<\/p>)?<sup>.*?href="https:\/\/clinic.invalid\/news".*?1<\/a><\/sup>.*?next/s);
  expect(result).toContain('target="_blank" rel="noreferrer noopener"');
  expect(result).toMatch(/&lt;img src=x&gt; \*\*Clinic\*\*.*?clinic.invalid.*?<summary>Show all.*?https:\/\/other.invalid\/read/s);
  expect(result).toContain("OpenAI · Estimated 2 searches · $0.02");
  expect(result).not.toMatch(/Old list|<img|<iframe|<object|<embed/);
  expect(render(web, true)).not.toMatch(/Searching the web|clinic.invalid/);
});

test("only an active recorded web search gets a search progress label", () => {
  const task = { taskId: "id", tools: "web", provider: "anthropic", state: "running" };
  const show = (status: string) => String(talk({ task, writer: task, busy: true, turns: turnsOf([
    { kind: "user", text: "Find a page" }, { kind: "tool", text: "web_search", status }
  ], task) }));
  expect(show("in_progress")).toContain("Searching the web");
  expect(show("completed")).not.toContain("Searching the web");
});

test("unused, failed and partial searches give the recorded status without loading unsafe addresses", () => {
  expect(render({ ...web, pages: [], status: "unused" })).toContain("No search was needed.");
  for (const status of ["failed", "partial"] as const) {
    const notice = "Could not finish the search.";
    const result = render({ ...web, status, notice, pages: ["javascript:alert(1)", "https://name@bad.invalid/", "data:text/html,body"]
      .map(url => ({ url, title: "Unsafe link", cited: true, citations: [] })) });
    expect(result).toContain(notice);
    expect(result).not.toMatch(/Unsafe link|javascript:|bad.invalid/);
  }
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("opening a recorded answer does not contact a source", async () => {
  const browser = await startBrowser();
  try {
    const chats = clinic(), chat = chats.add(["When?", "🌍a next"], { tools: "web", provider: "openai-responses" });
    chat.events[1] = { ...chat.events[1]!, web: { ...web, pages: web.pages.map(p => ({ ...p,
      citations: p.citations.map(c => ({ ...c, block: 0 })) })) } };
    await withChat(browser, async ({ page }) => {
      const requests: string[] = [];
      await page.context().route(/https:\/\/.*\.invalid\//, route => {
        requests.push(route.request().url());
        return route.abort();
      });
      await page.goto(new URL("?chat=" + chat.view.taskId, page.url()).href);
      const source = page.locator(".c-sources a").first();
      await source.waitFor();
      expect(await page.getByRole("link", { name: "Keep this as a skill" }).getAttribute("href"))
        .toBe("./skills?new=1&chat=" + chat.view.taskId + "&turn=1&agent=default");
      expect(await source.getAttribute("rel")).toBe("noreferrer noopener");
      expect(await page.locator(".c-sources img").count()).toBe(0);
      await page.locator(".c-sources summary").click();
      expect(await page.locator(".c-sources a:visible").count()).toBe(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.AMC_LOOK_PICTURES) for (const width of [1440, 720]) {
        await page.setViewportSize({ width, height: 900 });
        await page.screenshot({ path: `${process.env.AMC_LOOK_PICTURES}/sources-${width}.png` });
      }
      expect(requests).toEqual([]);
    }, { chats, at: "?chat=new", options: { viewport: { width: 720, height: 900 } } });
  } finally { await browser.close(); }
}, BUSY_MAC);

test("only an owner can keep a finished, numbered answer from a real AI as a skill", () => {
  const chats = clinic(), chat = chats.add(["Keep this?", "Yes."], { tools: "web" });
  const show = (patch: object, owner = true) => {
    const task = { ...chat.view, ...patch };
    return String(talk({ task, turns: turnsOf(chat.events, task), can: { owner }, used: [], writer: task }));
  };
  expect(show({})).toContain('./skills?new=1&amp;chat=' + chat.view.taskId + '&amp;turn=1&amp;agent=default');
  expect(show({}, false)).not.toContain("Keep this as a skill");
  for (const patch of [{ trial: {} }, { queue: {} }, { turnEndReason: "max_tokens" }, { turnEndReason: "cancelled" },
    { state: "failed" }, { droppedEvents: 1 }, { provider: "stub" }]) {
    expect(show(patch)).not.toContain("Keep this as a skill");
  }
});

import { acts } from "../../../src/console/assets/chat/answers.js";

test("only a successful copy offers one editable agent brief for the open chat", async () => {
  const chat = clinic().add(["Hello", "World"], { provider: "anthropic" });
  const state = { chat: { task: chat.view, events: chat.events }, open: chat.view.taskId, times: [], used: [], canBuild: true };
  let copied = false;
  // A copy is made in a page. What it holds is tested in a browser, in code.test.ts.
  vi.stubGlobal("document", { createElement: () => ({ content: { querySelectorAll: () => [] } }) });
  const api = { state, copy: () => copied, draw: (patch: object) => Object.assign(state, patch) };
  const view = () => String(talk({ ...state, task: chat.view, turns: turnsOf(chat.events, chat.view), writer: chat.view }));
  await acts.copy("0", {}, api);
  expect(view()).not.toContain("Let an agent do this");
  copied = true;
  await acts.copy("0", {}, api);
  await acts.copy("0", {}, api);
  expect(view().match(/Let an agent do this/g)).toHaveLength(1);
  expect(view()).toContain('data-act="agent-make" data-val="0"');
  expect(buildLink({ ...state, task: chat.view, fail: null }, turnsOf(chat.events, chat.view)[0], true)).toBe("./a4?new=1#chat=" + chat.view.taskId + "&agent=default");
  vi.unstubAllGlobals();
});

describe("the first question in Setup", () => {
  const plan = "You are Reader, an agent being assembled in AMC.\nShow, step by step, how you would do each of these, using only the tools you are given:\n- Read the list.";
  const note = "AMC wrote this message from the plan, as the test in Setup.";
  const show = (...questions: string[]) => {
    const task = { taskId: "clinic-id", title: "Reader", tools: "none", provider: "stub", turnEndReason: "complete" };
    const turns = turnsOf(questions.flatMap(text => [{ kind: "user", text }, { kind: "assistant", text: "Done." }]), task);
    return String(talk({ turns, task, used: [], writer: task, busy: false }));
  };

  test("the message from the plan names AMC as its author and has no question buttons", () => {
    const text = show(plan);
    expect(text).toContain(note);
    expect(text).toContain(plan);
    expect(text).not.toMatch(/You wrote:|class="c-change"/);
  });

  test("a person can begin a question with the same words as Setup", () => {
    const text = show(plan + "\nWhat happens next?");
    expect(text).not.toContain(note);
    expect(text).toContain("You wrote:");
    expect(text).toContain("Change question 1");
  });

  test("the second question belongs to the person even when it repeats the first", () => {
    const text = show(plan, plan);
    expect(text.split(note)).toHaveLength(2);
    expect(text.split("You wrote:")).toHaveLength(2);
    expect(text).toContain("Change question 2");
  });
});
