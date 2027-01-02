import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { clearAgentMarkersForTest } from "../../helpers/agentMarkers.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "../../helpers/publicTaskHttpFixture.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser, withWindow, type Window } from "./standIn.js";

/**
 * The page Chat on the real server: the built Studio, a real sign-in, chats with their signed records, and a model server
 * on this machine that writes only when the test says so. The stand-in of the other tests has to say what this one says.
 */
const PORT = 9931; // the fixed address of the local provider "llamacpp"
const asked: ServerResponse[] = [];
const model = createServer((request, response) => {
  if (request.method === "GET") {
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "made-up-model", object: "model" }] }));
    return;
  }
  request.resume().on("end", () => { response.writeHead(200, { "content-type": "text/event-stream" }); asked.push(response); });
});
const frame = (to: ServerResponse, value: object): void => { to.write(`data: ${JSON.stringify({ model: "made-up-model", ...value })}\n\n`); };
const write = (to: ServerResponse, content: string): void => { frame(to, { choices: [{ index: 0, delta: { content } }] }); };
const finish = (to: ServerResponse): void => {
  frame(to, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
  frame(to, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
  to.end("data: [DONE]\n\n");
};
/** The next request to the model, after `work` made the page ask. */
async function next(work: () => Promise<unknown>): Promise<ServerResponse> {
  const before = asked.length;
  await work();
  return vi.waitFor(() => { expect(asked.length).toBeGreaterThan(before); return asked[before]!; }, { timeout: 60_000, interval: 20 });
}

const field = (page: Page) => page.getByRole("textbox", { name: "Your message" });
const last = (page: Page) => page.locator(".c-turn.is-last");
const live = (page: Page) => expect.poll(() => page.locator("#c-live").innerText(), { timeout: 30_000 });
const complete = (page: Page) => page.locator(".c-turn.is-last:not(.is-busy)").waitFor({ timeout: 60_000 });
/** An AMC without the lines about a person or without skills says 404 once, and the page goes on without them. The page finds
 *  the programs on this computer by asking each one: AMC answers 409 for a program that does not run. */
const NOT_RUNNING = /^409 \/api\/v1\/a4\/connections\/keys$|status of 409 \(Conflict\)$/;
const other = (trouble: string[]) => trouble.filter((one) => !/\b404\b/.test(one) && !NOT_RUNNING.test(one));
/** Takes the AI of this test, also on a computer where Ollama or LM Studio runs beside it. */
async function takeLocal(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^(?:Use an|Another) AI on this computer/ }).click();
  const use = page.getByRole("button", { name: "Use llama.cpp" }), one = page.getByRole("button", { name: /^llama\.cpp/ });
  await use.or(one).first().waitFor();
  if (!await use.isVisible()) await one.click();
  await page.getByRole("heading", { name: "AMC looked and found llama.cpp." }).waitFor();
  await picture(page, "studio-ways-1440-dark");
  await use.click();
}

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Chat on a real Studio", { timeout: BUSY_MAC * 2 }, () => {
  let browser: Browser, studio: PublicTaskFixture;
  beforeAll(async () => {
    model.listen({ host: "127.0.0.1", port: PORT, exclusive: true });
    await once(model, "listening");
    clearAgentMarkersForTest();
    studio = await publicTaskHttpFixture();
    browser = await startBrowser();
  }, BUSY_MAC * 2);
  afterAll(async () => {
    try { await browser?.close(); await studio?.close(); }
    finally { vi.unstubAllEnvs(); model.closeAllConnections(); model.close(); }
  }, BUSY_MAC);

  /** The page as the owner of the workspace sees it. */
  const open = (run: (window: Window) => Promise<void>, at = "") => withWindow(browser, studio.base, async (window) => {
    const { cookie } = studio.identities.owner!, cut = cookie.indexOf("=");
    await window.context.addCookies([{ name: cookie.slice(0, cut), value: cookie.slice(cut + 1), url: studio.base }]);
    await window.page.goto(`${studio.base}/console/chat${at}`);
    await window.page.locator("#c-in").waitFor();
    await run(window);
  }, { locale: "en-GB" });

  test("from the first words to the answer of an AI on this computer, then Shorter, Stop and Go on", () => open(async ({ page, trouble }) => {
    await field(page).fill("Say two words.");
    await field(page).press("Enter");
    const first = await next(() => takeLocal(page));
    write(first, "Two ");
    await live(page).toBe("Two");
    write(first, "words.");
    finish(first);
    await complete(page);
    expect(await last(page).locator(".c-text").innerText()).toBe("Two words.");
    expect(await last(page).getByRole("link", { name: "Keep this as a skill" }).getAttribute("href"))
      .toContain("&turn=1&agent=default");
    await page.locator('[data-act="may"]').click();
    const web = page.getByRole("link", { name: /^The web\b.*Nobody searches the web for the AIs here/ });
    expect(await web.getAttribute("href")).toBe("./integrations?view=ais#web-search");
    expect(await page.locator('[data-act="use"][data-val="web"]').count()).toBe(0);
    await page.keyboard.press("Escape");
    const record = page.locator(".is-last .c-meta a");
    expect(await record.innerText()).toBe("Recorded");
    expect(await record.getAttribute("href")).toMatch(/^\.\/evidence\?agent=default&record=[0-9a-f-]+$/);

    const second = await next(() => page.getByRole("button", { name: "Shorter" }).click());
    write(second, "Two");
    await live(page).toBe("Two");
    await page.getByRole("button", { name: "Stop" }).click();
    await last(page).getByText("You stopped it here.", { exact: true }).waitFor({ timeout: 60_000 });
    const third = await next(() => page.getByRole("button", { name: "Go on" }).click());
    write(third, "All of it.");
    finish(third);
    await complete(page);
    await picture(page, "studio-chat-1440-dark");
    expect(await page.locator(".c-you").allInnerTexts()).toEqual(["Say two words.", "Make it shorter.", "Go on where you stopped."].map((text) => expect.stringContaining(text)));
    await page.reload();
    await last(page).getByText("All of it.").waitFor();
    expect(await page.locator(".c-open[aria-current] strong").innerText()).toBe("Say two words.");
    expect(other(trouble)).toEqual([]);
  }));

  test("a task bookmark opens Chat and runs only after an explicit send", () => open(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("amc-depth", "pro"));
    await page.goto(studio.base + "/console/native-tasks?agent=default");
    await page.locator("#nativeTaskSettingsMore summary").click();
    await page.locator("#nativeTaskProvider").selectOption("stub");
    await field(page).fill("A fictional review");
    const request = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/native-tasks"));
    await field(page).press("Enter");
    expect((await request).postDataJSON()).toMatchObject({ agentId: "default", provider: "stub", prompt: "A fictional review" });
    await complete(page);
    expect(new URL(page.url()).searchParams.get("chat")).toMatch(/^[a-f0-9]{64}$/);
    await page.getByText("Recorded", { exact: true }).first().waitFor();
  }, "?chat=new"));

  test("made-up answers come from AMC itself, and say so", () => open(async ({ page, trouble }) => {
    await field(page).fill("Plan my week");
    await field(page).press("Enter");
    const look = page.getByRole("button", { name: /^Look first, with made-up answers/ });
    expect(await look.innerText()).toContain("AMC makes up the answers."); // and that is what stands in the answer below
    await look.click();
    await complete(page);
    expect(await last(page).innerText()).toContain("Made-up data. No AI ran.");
    expect(await last(page).locator(".c-text").innerText()).toContain("These words are prepared. No AI read yours.");
    await picture(page, "studio-madeup-1440-dark");
    expect(other(trouble)).toEqual([]);
  }, "?chat=new"));

  test("AMC stops in the middle of an answer: the page waits, says what happened, and the question goes out again", () => open(async ({ page }) => {
    await field(page).fill("Write a long text.");
    const first = await next(async () => {
      await field(page).press("Enter");
      await takeLocal(page);
    });
    write(first, "Once upon a time");
    await live(page).toBe("Once upon a time");
    await studio.restart();
    await page.locator(".c-fail h2").waitFor({ timeout: 90_000 });
    await picture(page, "studio-restarted-1440-dark");
    expect(await page.locator(".c-fail h2").innerText()).toBe("AMC stopped before the answer was complete.");
    const again = await next(() => page.getByRole("button", { name: "Try again" }).click());
    write(again, "Once more.");
    finish(again);
    await complete(page);
    expect(await last(page).locator(".c-text").innerText()).toBe("Once more.");
  }, "?chat=new"));

  test("the page names the line about a person that went along, forgets it, and asks once about a habit", () => open(async ({ page, trouble }) => {
    /** Asks AMC the way the page does, with its sign-in and its proof. A string, because Vitest rewrites an import. */
    const aboutYou = (path = "", options = {}) => page.evaluate<{ lines: { text: string }[] }>(`import("/console/assets/api.js").then(async ({ apiNativeRequest }) => {
      const { nativeCsrfToken } = await apiNativeRequest("/api/v1/native-tasks/options?agentId=default");
      return apiNativeRequest("/api/v1/about-you${path}", { ...${JSON.stringify(options)}, nativeCsrfToken });
    })`);
    const answer = async (work: () => Promise<unknown>): Promise<void> => {
      const to = await next(work);
      write(to, "Yes.");
      finish(to);
      await complete(page);
      await page.locator(".is-last .c-meta a").waitFor(); // the page reads the record and the lines together
    };
    const ask = async (words: string): Promise<void> => { await field(page).fill(words); await field(page).press("Enter"); };
    await aboutYou("/lines", { method: "POST", body: { kind: "answers", text: "Answer in short sentences." } });
    await answer(async () => {
      const choose = await page.getByRole("button", { name: "Which AI answers: none yet" }).isVisible();
      await ask("Explain gloves.");
      if (choose) await takeLocal(page);
    });
    await page.getByRole("button", { name: "Used: how you like answers" }).click();
    const box = page.getByRole("dialog", { name: "What the AI knew about you" });
    expect(await box.innerText()).toContain("Answer in short sentences.");
    await picture(page, "studio-used-1440-dark");
    await box.getByRole("button", { name: "Forget" }).click();
    await page.locator("#toast").getByText("Forgotten. This chat keeps the words it was given.", { exact: true }).waitFor();
    expect((await aboutYou()).lines).toEqual([]);

    const simpler = () => page.getByRole("button", { name: "Simpler" }).click();
    await answer(simpler);
    expect(await page.locator(".c-used, .c-every").count()).toBe(0);
    await page.getByRole("button", { name: "New chat" }).click();
    await answer(() => ask("Explain hats."));
    await answer(simpler);
    await last(page).getByText("Every time?", { exact: true }).waitFor();
    await picture(page, "studio-every-time-1440-dark");
    await page.getByRole("button", { name: "Yes, remember it" }).click();
    await page.locator("#toast").getByText("Remembered. It stands in About you.", { exact: true }).waitFor();
    expect((await aboutYou()).lines.map(({ text }) => text)).toEqual(["Simple words, no expert words."]);
    expect(other(trouble)).toEqual([]);
  }, "?chat=new"));
});
