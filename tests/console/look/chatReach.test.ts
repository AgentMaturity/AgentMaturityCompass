import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { ChatStandIn } from "./chatStandIn.js";
import { HOURS, QWEN, SHORT, clinic, firstDay, withChat } from "./clinic.js";
import { madeUp, type KeyStore } from "./keyStandIn.js";
import { cutOff, faint, outOfReach, tooSmall } from "./measure.js";
import { BUSY_MAC, pageIsThere, startBrowser } from "./standIn.js";

/** Everything that the page Chat can show, for weak eyes, an unsteady hand, a screen reader, wide letters and a low window. */
interface State {
  readonly show: (page: Page) => Promise<unknown>;
  /** A clinic with chats, or (`keys`) an AMC on its first day. */
  readonly chats?: () => ChatStandIn;
  readonly at?: "?chat=new" | "?chat=new&folder=1" | "local";
  readonly keys?: Partial<KeyStore>;
  readonly role?: ChatStandIn["role"];
}
const LAMP = { id: "line-7", kind: "work", text: "Runs a clinic in the north of the town." };
const SKILLS = [{ name: "door-notice", about: "Writes a notice for the door", from: "you", state: "ready", why: null }];
const box = (page: Page) => page.getByRole("dialog");
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }).click();
const ask = async (page: Page) => { await page.locator("#c-in").fill("When can they come?"); await page.locator("#c-in").press("Enter"); };
const more = async (page: Page, name?: RegExp) => { await press(page, "More for answer 2"); if (name) await box(page).getByRole("button", { name }).click(); };
const both = async (page: Page) => { await more(page, /^Ask another AI/); await press(page, /^GPT-5\.5/); };
const CODE = "Use this:\n\n```ts\n// One line for each person\nexport const letters = people.map((person) => `Dear ${person.name}, the clinic is closed.`).filter((letter) => letter.length > 12);\n```\n\n| Day | Letters |\n| --- | ---: |\n| Monday | 12 |";
const failing = () => clinic({ say: () => ({ text: "", end: "error", code: "QUOTA" }) });
// Hold the answer after the first withheld piece for the entire measurement.
const held = () => clinic({ say: () => ({ text: HOURS, heldAt: 60, waitAt: 72, pace: 30 }) });
const quick = () => clinic({ say: () => ({ text: SHORT, pace: 0 }) });

const CHAT: Record<string, State> = {
  "an open chat with what was used": {
    show: (page) => page.getByRole("button", { name: /^Used:/ }).waitFor(),
    chats: () => { const chats = clinic(); chats.about = { used: [{ chat: [...chats.chats.keys()].at(-1)!, turn: 2, lines: [LAMP] }], ask: null }; return chats; }
  },
  "the question to remember something": {
    show: async (page) => { await press(page, "Shorter"); await page.locator(".c-every").waitFor(); },
    chats: () => clinic({ say: () => ({ text: SHORT, pace: 0 }), about: { used: [], ask: { id: "ask-1", kind: "answers", text: "Short answers first.", chats: 3 } } })
  },
  "words that wait": {
    show: async (page) => { await ask(page); await page.locator("#c-held").waitFor(); },
    chats: held
  },
  "two messages that wait, while an answer is written": {
    show: async (page) => {
      await ask(page);
      for (const words of ["And on 24 December?", "Write it as a letter. ".repeat(12)]) { await page.locator("#c-in").fill(words); await page.locator("#c-in").press("Enter"); }
      await page.getByText("2 messages wait").waitFor();
    },
    chats: held
  },
  "code in an answer, and a long question": { show: (page) => page.getByText("Show all of it").waitFor(), chats: () => { const chats = clinic(); chats.add(["One line of a log\n".repeat(20), CODE]); return chats; } },
  "a recap after a break": {
    show: (page) => page.getByRole("button", { name: "Ask the AI for more" }).waitFor(),
    chats: () => { const chats = clinic(); for (const { view } of chats.chats.values()) chats.chats.delete(view.taskId); chats.add(["One", "First.", "Two", "Second.", "Three", "Third."], { at: Date.now() - 9 * 3_600_000 }); return chats; }
  },
  "the files of the folder": { show: async (page) => { await page.locator("#c-in").pressSequentially("Read @"); await box(page).getByText("2 files.").first().waitFor(); }, chats: () => clinic({ folder: true, files: ["src/app.ts", "my notes.md"] }), at: "?chat=new&folder=1" },
  "a failure": { show: async (page) => { await ask(page); await page.locator(".c-fail").waitFor(); }, chats: failing },
  "two answers": { show: async (page) => { await both(page); await page.getByRole("button", { name: "Take GPT's answer" }).waitFor(); }, chats: quick },
  "two answers, and one failed": { show: async (page) => { await both(page); await page.getByRole("button", { name: "Go on with Claude" }).waitFor(); }, chats: failing },
  "a new chat": { show: (page) => page.getByRole("button", { name: "Plan my week" }).waitFor(), at: "?chat=new" },
  "which AI": { show: (page) => press(page, /^Which AI answers/) },
  "all AIs of a company": { show: async (page) => { await press(page, /^Which AI answers/); await press(page, "All AIs of Anthropic"); await box(page).getByRole("button", { name: /Opus/ }).first().waitFor(); } },
  "what it may use": {
    show: async (page) => {
      const own = page.getByRole("button", { name: /^What it may use/ });
      if (await own.isVisible()) return own.click();
      await press(page, "More for your message"); // in a small window the row has no room for it
      return press(page, /What the AI may use in this chat/);
    },
    chats: () => clinic({ folder: true }), at: "?chat=new"
  },
  "add something": { show: (page) => press(page, "Add a file, a picture or a skill"), chats: () => clinic({ skills: SKILLS }) },
  "a file in the message": {
    show: async (page) => {
      const chooser = page.waitForEvent("filechooser");
      await press(page, "Add a file, a picture or a skill");
      await box(page).getByRole("button", { name: /^A file(?! of)/ }).click();
      await (await chooser).setFiles({ name: "prices.csv", mimeType: "text/csv", buffer: Buffer.from("thing,price\ngloves,4") });
      await page.locator(".c-bar").getByText("prices.csv").waitFor();
    }
  },
  "more for an answer": { show: (page) => more(page) },
  "in which language": { show: (page) => more(page, /^In another language/) },
  "an answer as a page": { show: (page) => more(page, /^Open as a page/) },
  "with this chat": { show: (page) => press(page, "Name, save or remove this chat") },
  "another name": { show: async (page) => { await press(page, "Name, save or remove this chat"); await press(page, /^Give it another name/); } },
  "delete this chat": { show: async (page) => { await press(page, "Name, save or remove this chat"); await press(page, /^Delete this chat/); } },
  "a chat of this computer goes to a company": { show: async (page) => { await press(page, /^Which AI answers/); await press(page, /^Claude Opus 5\.6/); await box(page).getByRole("heading", { name: /^The whole chat/ }).waitFor(); }, at: "local" }
};

/** The person wrote something, and the sheet "Which AI should answer?" goes this way. */
const way = (name?: RegExp, then?: (page: Page) => Promise<unknown>) => async (page: Page) => {
  await ask(page);
  await box(page).getByText("Your words are kept.").waitFor();
  if (name) await press(page, name);
  await then?.(page);
};
const key = (company: string, end: "good" | "bad", then: (page: Page) => Promise<unknown>) => way(/^Paste a key/, async (page) => { await page.locator("#u-key").fill(madeUp(company, end)); await then(page); });
const lock = (page: Page) => press(page, /^Lock it in/);
const heading = (name: string) => (page: Page) => box(page).getByRole("heading", { name }).waitFor();
const WAYS: Record<string, State> = {
  "the first page, before there is an account": { show: (page) => page.getByRole("button", { name: "Keep my work" }).waitFor(), keys: {}, role: "FIRST" },
  "the first answer, before there is an account": { show: way(/^Look first, with made-up answers/, (page) => page.locator(".c-meta").waitFor()), keys: {}, role: "FIRST" },
  "the ways": { show: way(), keys: {} },
  "the ways for somebody who is no owner": { show: way(), keys: {}, role: "OPERATOR" },
  "a key, not there yet": { show: way(/^Paste a key/), keys: {} },
  "a key that AMC knows": { show: key("anthropic", "good", async () => undefined), keys: {} },
  "a key that AMC does not know": { show: key("together", "good", (page) => box(page).getByRole("group", { name: "Which company is it from?" }).waitFor()), keys: {} },
  "a refused key": { show: key("anthropic", "bad", async (page) => { await lock(page); await box(page).getByText("Anthropic did not accept this key.").waitFor(); }), keys: {} },
  "a key that was not tested": { show: key("anthropic", "good", async (page) => { await lock(page); await heading("Saved, not tested.")(page); }), keys: { away: ["anthropic"] } },
  "the name of an AI": { show: key("together", "good", async (page) => { await press(page, "Together"); await lock(page); await heading("Which AI of Together?")(page); }), keys: {} },
  "AMC cannot open its keys": { show: way(/^Paste a key/, heading("AMC cannot open your keys.")), keys: { locked: true } },
  "where a key comes from": { show: way(/^Paste a key/, (page) => press(page, "Where do I get one?")), keys: {} },
  "an AI on this computer": { show: way(/^Another AI on this computer/, heading("AMC looked and found Ollama.")), keys: { running: ["ollama", "llamacpp"] } },
  "no AI on this computer": { show: way(/^Use an AI on this computer/, heading("Nothing found.")), keys: {} },
  "OpenRouter": { show: way(/^Connect OpenRouter/), keys: {} },
  "OpenRouter, AMC waits": { show: way(/^Connect OpenRouter/, async (page) => { await press(page, "Connect OpenRouter"); await heading("AMC waits for you.")(page); }), keys: { signIn: { state: "waiting", asks: 99, ends: "connected" } } },
  "OpenRouter, the person said no": { show: way(/^Connect OpenRouter/, async (page) => { await press(page, "Connect OpenRouter"); await heading("Nothing was connected.")(page); }), keys: { signIn: { state: "waiting", asks: 1, ends: "denied" } } },
  "ChatGPT": { show: way(/^Continue with ChatGPT/, heading("You sign in on OpenAI's page.")), keys: {} }
};

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("everybody can use the page Chat", { timeout: BUSY_MAC * 3 }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  /** Opens every state in a window of its own, and collects what is wrong there. */
  async function everywhere(states: Record<string, State>, check: (page: Page) => Promise<string[]>, options: BrowserContextOptions = {}): Promise<string[]> {
    const wrong: string[] = [];
    for (const [name, { show, chats = clinic, at, keys, role }] of Object.entries(states)) {
      const visit = async (page: Page) => {
        const step = await show(page).then(() => null, (error: Error) => error.message.split("\n")[0]!);
        if (step) { wrong.push(`${name}: ${step}`); return; }
        await page.mouse.move(3, 3);
        await page.waitForTimeout(600);
        wrong.push(...(await check(page)).map((one) => `${name}: ${one}`));
      };
      if (keys) await firstDay(browser, keys, ({ page }) => visit(page), { role: role ?? "OWNER" }, options);
      else {
        const all = chats(), local = [...all.chats.values()].find(({ view }) => view.provider === "ollama")!;
        await withChat(browser, ({ page }) => visit(page), { chats: all, at: at === "local" ? `?chat=${local.view.taskId}` : at, options });
      }
    }
    return wrong;
  }

  for (const [group, states] of [["the chat", CHAT], ["the ways to an AI", WAYS]] as const) {
    for (const colorScheme of ["dark", "light"] as const) test(`${group}: words have 4.5 to 1 and edges 3 to 1 on the real pixels, ${colorScheme}`, async () => {
      expect(await everywhere(states, faint, { colorScheme })).toEqual([]);
    });

    test(`${group}: Axe finds nothing, everything is 44 pixels large, and wide letters and lines cut nothing`, async () => {
      const { AxeBuilder } = await import("@axe-core/playwright");
      expect(await everywhere(states, async (page) => {
        const { violations } = await new AxeBuilder({ page }).analyze();
        const small = await tooSmall(page);
        await page.addStyleTag({ content: "* { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important; } p { margin-bottom: 2em !important; }" });
        return [...violations.map((rule) => `${rule.id} ${rule.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(", ")}`), ...small, ...(await cutOff(page)).map((one) => `cut: ${one}`)];
      })).toEqual([]);
    });

    // A low laptop window, the smallest window of the Mac app, and a laptop at 200 percent.
    for (const viewport of [{ width: 1366, height: 640 }, { width: 1024, height: 620 }, { width: 720, height: 450 }]) {
      test(`${group}: every press can be reached in a window of ${viewport.width} x ${viewport.height}`, async () => {
        expect(await everywhere(states, async (page) => [...await cutOff(page), ...await outOfReach(page)], { viewport })).toEqual([]);
      });
    }
  }

  for (const size of [27, 43]) test(`a folder with a thinking level and a ${size}-letter AI name keeps the message controls in reach`, () => {
    const chats = clinic({ folder: true }), name = "W".repeat(size);
    const ai = { ...QWEN, name };
    const { view } = chats.add(["Read this.", "Done."], { provider: "ollama", model: ai.model, tools: "workspace",
      toolsDigest: "f".repeat(64), settings: { "chat.effort": "low" } });
    return withChat(browser, async ({ page }) => {
      const more = page.locator(".c-tools .c-more"), who = page.locator(".c-tools .who");
      await expect.poll(() => who.innerText()).toContain(name);
      expect(await page.locator(".c-tools button:visible").evaluateAll(buttons => buttons.every(button =>
        button.scrollWidth <= button.clientWidth + 1 && button.getBoundingClientRect().right <= innerWidth))).toBe(true);
      if (size === 43) expect(await more.isVisible()).toBe(true);
      if (!await more.isVisible()) return;
      const actions = await page.locator('.c-tools > [data-act]:not(:visible)').evaluateAll(buttons =>
        buttons.map(b => b.getAttribute("data-act")).filter(a => ["tune", "may", "surfaces"].includes(a ?? "")));
      expect(actions).toContain("may");
      for (const action of actions) {
        await more.click();
        await page.locator(`#pop [data-act="${action}"]`).click();
        await expect.poll(() => more.getAttribute("data-near")).toBe("");
        const menu = await page.locator("#pop").boundingBox(), button = await more.boundingBox();
        expect(menu!.x).toBeLessThan(button!.x + button!.width);
        expect(menu!.x + menu!.width).toBeGreaterThan(button!.x);
        await page.keyboard.press("Escape");
        await expect.poll(() => more.evaluate(b => b === document.activeElement)).toBe(true);
      }
    }, { chats, knows: [ai], at: `?chat=${view.taskId}`, options: { viewport: { width: 1440, height: 900 } } });
  });

  const STOPPED = { active: true, unverifiable: 0, kills: [{ signature: "signed", scope: { kind: "workspace", id: "workspace" }, issuedBy: "owner", issuedTs: Date.now(), reason: "A test", mode: "stop_all" }] };
  for (const [width, height] of [[1440, 900], [1024, 620]] as const) {
    test(`a stop of everything stands above the chat, and the message bar stays in sight: ${width} x ${height}`, () => withChat(browser, async ({ page }) => {
      await page.getByText("Everything that AMC controls is stopped.").waitFor();
      const [band, head, bar] = await Promise.all([".stop-band", ".c-head", ".c-bar"].map(async (part) => (await page.locator(part).boundingBox())!));
      expect(band!.y + band!.height).toBeLessThanOrEqual(head!.y);
      expect(bar!.y + bar!.height).toBeLessThanOrEqual(height);
      expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
    }, { options: { viewport: { width, height } }, answers: { instead: (path) => path === "/api/v1/runtime/kill-switch" && { status: 200, body: { ok: true, data: STOPPED } } } }));
  }
});
