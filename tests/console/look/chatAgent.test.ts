/** A chat with an agent that has a job of its own, and a chat that is finished. */
import { chromium, type Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { nameOfChat } from "../../../src/console/assets/chat/list.js";
import { startTitle } from "../../../src/console/assets/chat/setup.js";
import { agentLabel } from "../../../src/console/assets/chat/taskAddress.js";
import { withChat, clinic, CLAUDE, drafts } from "./clinic.js";
import { BUSY_MAC, picture } from "./standIn.js";

const AGENTS = [{ agentId: "default", agentName: "Default Agent" },
  { agentId: "reminder-writer-a4", agentName: "Reminder writer", primaryTask: "Write a short reminder about a visit" }];

test("an agent is asked by its name, and its test in Setup is not called a chat", () => {
  expect(startTitle({ agent: "default", agents: AGENTS }, "Meera")).toBe("What do you need, Meera?");
  expect(startTitle({ agent: "reminder-writer-a4", agents: AGENTS }, "Meera")).toBe("What should Reminder writer do?");
  expect(startTitle({ agent: "reminder-writer-a4" }, "Meera")).toBe("What should reminder-writer-a4 do?");
  const chat = (title: string) => nameOfChat({ title, taskId: "t", provider: "stub", model: null }, {});
  expect(chat("You are Reminder writer, an agent being assembled in AMC.")).toBe("Reminder writer: its test in Setup");
  expect(chat("You are kind, please help me")).toBe("You are kind, please help me");
  expect(agentLabel("default", AGENTS, "Plan my week")).toBe("");
  expect(agentLabel("reminder-writer-a4", AGENTS, "Plan my week")).toBe("Reminder writer · ");
  expect(agentLabel("reminder-writer-a4", AGENTS, "Reminder writer: its test in Setup")).toBe("");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("in the browser", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser.close(); });

  test("its name, its job and two questions about it stand on the first page", () => withChat(browser, async ({ page }) => {
    await page.getByRole("heading", { level: 1, name: "What should Reminder writer do?" }).waitFor();
    const ideas = page.getByRole("group", { name: "Ideas to start with" }).getByRole("button");
    expect(await ideas.allInnerTexts()).toEqual(["Write a short reminder about a visit", "What is your job?", "What must you never do?"]);
    await picture(page, "chat-agent-1440-dark");
  }, { chats: clinic({ agent: "reminder-writer-a4" }), at: "?agent=reminder-writer-a4&chat=new", answers: { instead: path =>
    path === "/api/v1/fleet/inventory" && { status: 200, body: { ok: true, data: { agents: AGENTS, unregistered: [], lastSeenKnown: true } } } } }));

  test("a chat with a folder that rests goes on when the person sends", () => {
    const chats = clinic({ folder: true }), { view } = chats.add(["What is in this folder?", "Two files."],
      { provider: "ollama", model: "qwen3:4b", tools: "workspace", toolsDigest: "f".repeat(64) });
    return withChat(browser, async ({ page }) => {
      await page.locator("#c-in").fill("Read the first one.");
      await page.getByText("This chat rests. When you send, AMC checks its record first.").waitFor();
      await picture(page, "chat-rests-1440-dark");
      await page.locator(".c-send").click();
      await page.locator("#main").getByText("This is a made-up answer.").first().waitFor();
      expect(chats.sent.filter(({ path }) => path.includes(view.taskId)).map(({ path }) => path.split("/").at(-1))).toEqual(["resume", "turn"]);
      expect(await page.getByText("This chat rests.").count()).toBe(0);
      expect(await page.locator("#c-in").inputValue()).toBe("");
    }, { chats, at: `?chat=${view.taskId}` });
  });

  test("a finished chat says so and leads to a new one", () => {
    const chats = clinic(), { view } = chats.add(["Write a short reminder.", "Please come on Monday at 9."], { state: "closed" });
    return withChat(browser, async ({ page, console: at }) => {
      await page.goto(`${at}/chat?chat=${view.taskId}`);
      await page.getByText("This chat is finished. What was said stays here.").waitFor();
      expect(await page.locator("#c-in").count()).toBe(0);
      expect(await page.locator("#main").getByRole("button", { name: "Shorter" }).count()).toBe(0);
      await picture(page, "chat-finished-1440-dark");
      await page.locator(".c-over").getByRole("button", { name: "New chat", exact: true }).click();
      await page.getByRole("heading", { level: 1, name: /^What do you need/ }).waitFor();
    }, { chats, at: "?chat=new" });
  });

  test.each([false, true])("unsent words go along when a finished chat goes on in a new one (with steps: %s)", steps => {
    const chats = clinic({ folder: steps }), { view: { taskId: id } } = chats.add(["Write a short reminder.", "Please come on Monday at 9."], { state: "idle", ...(steps && { tools: "workspace", toolsDigest: "f".repeat(64) }) }), chat = chats.chats.get(id)!;
    if (steps) {
      chat.events.splice(1, 0, { cursor: 2, kind: "tool", text: "fs.read", toolCallId: "call_1", status: "completed", evidence: "committed" });
      chat.events.forEach((event, index) => Object.assign(event, { cursor: index + 1 }));
      chat.view = { ...chat.view, nextCursor: chat.events.length };
    }
    return withChat(browser, async ({ page }) => {
      const field = page.locator("#c-in");
      await field.fill("And one for Friday.");
      chat.view = { ...chat.view, state: "closed", revision: chat.view.revision + 1, updatedAt: Date.now() };
      await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
      await page.locator(".c-over").getByRole("button", { name: "Go on in a new chat", exact: true }).click();
      await expect.poll(() => field.inputValue()).toBe("And one for Friday.");
      const copy = new URL(page.url()).searchParams.get("chat")!;
      expect(chats.sent.map(({ path, body }) => [path.split("/").at(-1), body.whole, body.words])).toEqual([["fork", steps || undefined, steps ? undefined : true]]);
      expect(await drafts(page, id, copy)).toEqual(["", "And one for Friday."]);
    }, { chats, at: "?chat=" + id, options: { viewport: { width: 1440, height: 900 } } });
  }, BUSY_MAC);

  test.each(["a finished chat", "a chat with other access", "a chat without a set-up", "an earlier question", "a deleted chat"])("words from %s come after the draft that waits in the new chat", from => {
    const question = "Write a short reminder.", waiting = "First the flyer.\n\nIt needs two pages.", ended = from === "an earlier question", words = ended ? question : "And one for Friday.";
    const chats = clinic(), { view: { taskId: id } } = chats.add([question, "Please come on Monday at 9."], { state: ended ? "closed" : "idle" }), chat = chats.chats.get(id)!;
    return withChat(browser, async ({ page }) => {
      const field = page.locator("#c-in"), press = (name: string) => page.getByRole("button", { name, exact: true });
      const row = page.locator(`.c-list .c-open[data-native-task-id="${id}"]`), look = () => page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
      await field.fill(waiting);
      await row.click();
      await page.getByText("Please come on Monday at 9.").waitFor();
      if (!ended) await field.fill(words);
      if (from === "a finished chat") {
        chat.view = { ...chat.view, state: "closed", revision: chat.view.revision + 1, updatedAt: Date.now() };
        await look();
        await page.locator(".c-over").getByRole("button", { name: "New chat", exact: true }).click();
      } else if (from === "a chat with other access") {
        await page.locator('.c-bar [data-act="may"]').click();
        await press("Start a new chat").click();
      } else if (from === "a chat without a set-up") {
        await page.locator('.c-bar [data-act="who"]').click();
        await page.getByRole("dialog").getByRole("button", { name: /^Letters/ }).click();
      } else if (ended) await press("Change question 1").click();
      else {
        chats.chats.delete(id);
        await look();
        await page.locator("#toast").getByText("This chat was deleted in another window.").waitFor();
      }
      const both = `${waiting}\n\n${words}`;
      await expect.poll(() => field.inputValue()).toBe(both);
      expect(await drafts(page, "new", id)).toEqual([both, ""]);
      if (from !== "a finished chat" && !ended) return;
      await row.click(); // the same way once more brings the words no second time
      await (ended ? press("Change question 1") : page.locator(".c-over").getByRole("button", { name: "New chat", exact: true })).click();
      await expect.poll(() => field.inputValue()).toBe(both);
    }, { chats, at: "?chat=new", options: { viewport: { width: 1440, height: 900 } }, answers: { instead: path => path === "/api/v1/setups"
      ? { status: 200, body: { ok: true, data: { seen: "", damaged: null, terminal: [], setups: [{ name: "Letters", about: "Writes letters", provider: CLAUDE.provider, model: CLAUDE.model, tools: "none" }] } } } : false } });
  }, BUSY_MAC);

  test.each([
    ["default", "anthropic", "claude-opus-5-6", "amc chat"],
    ["reminder-writer-a4", "anthropic", "claude-opus-5-6", "amc chat --agent reminder-writer-a4"],
    ["default", "openai", "gpt-5.5", "amc chat --ai openai/gpt-5.5"],
    ["default", "ollama", "desk model", "amc chat --ai 'ollama/desk model'"],
    ["default", "ollama", "writer's", "amc chat --ai 'ollama/writer'\\''s'"],
    ["default", "stub", "stub", "amc chat"]
  ] as const)("the terminal command follows the open chat of %s with %s and %s", (agent, provider, model, command) => {
    const chats = clinic({ agent, order: [{ provider: "anthropic", model: "claude-opus-5-6" }] });
    const { view } = chats.add(["What time?", "Nine."], { agentId: agent, provider, model, state: "idle" });
    return withChat(browser, async ({ page }) => {
      const line = page.locator(".cmd").filter({ hasText: "The same in the terminal" });
      expect(await line.locator("code").textContent()).toBe(command);
      expect(await line.locator("[data-act=amc-copy]").getAttribute("data-val")).toBe(command);
    }, { chats, at: `?agent=${agent}&chat=${view.taskId}`, options: { viewport: { width: 1440, height: 900 } } });
  });
});
