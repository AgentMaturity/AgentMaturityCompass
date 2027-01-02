import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { fileOf, historyOf, madeOf } from "../../../src/console/assets/chat/made.js";
import { madeKind } from "../../../src/console/assets/look/words.js";
import { clinic, withChat, type Chatting } from "./clinic.js";
import type { ChatStandIn } from "./chatStandIn.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** What the AI made stands beside the chat: a page, a drawing or a document, with its versions. */
pageIsThere("chat");
const fenced = (language: string, text: string) => `Here it is.\n\n\`\`\`${language}\n${text}\n\`\`\`\n\nTell me what to change.`;
const sheet = (title: string, body: string) => `<!doctype html>\n<html><head><title>${title}</title></head><body>${body}</body></html>`;
const turn = (say: string, more: object = {}) => ({ n: 1, you: "?", files: [], pictures: [], steps: [], say, provider: "anthropic", model: "Opus", at: Date.UTC(2026, 11, 24, 12), record: "ab12", ...more });

describe("things and versions", () => {
  test("the same kind with the same title is one thing, and an open block is none", () => {
    const things = madeOf([
      turn(fenced("html", sheet("Opening hours", "one"))), turn(fenced("html", sheet("Opening hours", "two")) + fenced("html", sheet("Way to us", "map"))),
      turn(`${fenced("svg", "<svg><circle/></svg>")}\n${fenced("svg", "<svg><rect/></svg>")}`), turn(`${fenced("md", "# Dear *patients*\n\nWe are closed.")}\n\`\`\`html\n<p>not finished`),
      turn(`1. A letter\n\n   \`\`\`markdown\n   ## Dear patients ##\n   Open again.\n   \`\`\``)
    ]);
    expect(things.map(({ name, versions }) => [name, versions.map(({ index }) => index)])).toEqual([
      ["Opening hours", [0, 1]], ["Way to us", [1]], ["A drawing", [2]], ["Drawing 2", [2]], ["Dear patients", [3, 4]]]);
    expect(madeOf([turn(fenced("js", "let a")), turn("no code"), turn(fenced("html", "<p>x</p>"), { helperId: "codex" })])).toEqual([]);
  });

  test("a block without a name of its language is told by its beginning", () => {
    expect([madeKind("Code", "<!DOCTYPE html><p>"), madeKind("xml", '<?xml version="1.0"?>\n<svg viewBox="0 0 1 1">'), madeKind("html", "<svg></svg>"), madeKind("xml", "<note/>"), madeKind("Code", "a < b"), madeKind("tsx", "<svg/>")])
      .toEqual(["page", "drawing", "drawing", "", "", ""]);
  });

  test("a saved file says where it came from, and nothing can end that comment", () => {
    const things = madeOf([turn(fenced("html", sheet("Hours", "one"))), turn(fenced("html", sheet("Hours", "two")), { model: "x--><script>1</script>", record: "cd34" }), turn(fenced("md", "# Hello"))]);
    expect(historyOf(things[0]!, 0)).toBe("Written by Opus on 24 December 2026, version 1 of 2.");
    expect(fileOf(things[0]!, 0)).toMatch(/<\/html>\n<!-- Written by Opus on 24 December 2026, version 1 of 2\. Record ab12 -->\n$/);
    expect(fileOf(things[0]!, 1).match(/-->/g)).toHaveLength(1);
    expect(fileOf(things[1]!, 0)).toContain("# Hello\n\n---\n\nWritten by Opus on");
    expect(historyOf(madeOf([turn(fenced("md", "x"), { provider: "stub", at: null })])[0]!, 0)).toBe("Made-up data. No AI ran, version 1 of 1.");
  });
});

const field = (page: Page) => page.getByRole("textbox", { name: "Your message" });
const panel = (page: Page) => page.locator("aside.c-made");
const inside = (page: Page) => page.frameLocator("aside.c-made iframe");
const show = (page: Page, at = -1) => page.getByRole("button", { name: "Show it" }).nth(at).click();
const HOURS = sheet("Opening hours", "<style>body{font-family:sans-serif;padding:40px}h1{color:darkgreen}</style><h1>Opening hours</h1><p>Monday to Friday, 8:00 to 18:00</p>");
const made = (...talk: string[]) => { const chats = clinic(); chats.add(talk, { provider: "anthropic", model: "claude-opus-5-6", at: Date.now() - 1000 }); return chats; };

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("beside the chat", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());
  const chat = (chats: ChatStandIn, run: (look: Chatting) => Promise<void>, more: Parameters<typeof withChat>[2] = {}) => withChat(browser, run, { chats, ...more });

  test("a diagram goes into a letter and onto paper without the Draw it button", () =>
    chat(made("Draw the route", fenced("mermaid", "graph LR\nA --> B")), async ({ page }) => {
      const draw = page.locator('[data-act="draw-it"]');
      await draw.waitFor();
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { value: {
          async write(items: ClipboardItem[]) {
            document.body.dataset.letter = await (await items[0]!.getType("text/html")).text();
          }
        } });
      });
      await page.getByRole("button", { name: "Copy answer 1" }).click();
      await expect.poll(() => page.locator("body").getAttribute("data-letter")).toContain("graph LR");
      expect(await page.locator("body").getAttribute("data-letter")).not.toContain("draw-it");
      await page.getByRole("button", { name: "More for answer 1" }).click();
      await page.getByText("Open as a page", { exact: true }).click();
      await page.getByRole("button", { name: "Print", exact: true }).waitFor();
      await page.emulateMedia({ media: "print" });
      expect(await page.locator('.c-page [data-act="draw-it"]:visible').count()).toBe(0);
      expect(await page.locator(".c-page").innerText()).toContain("graph LR");
    }, { options: { viewport: { width: 1440, height: 900 } } }));

  for (const [width, colorScheme] of [[1440, "dark"], [1100, "light"], [390, "light"], [390, "dark"]] as const) test(`a page, a change and the version before: ${width} ${colorScheme}`, () => {
    const chats = made("Make a page with our hours", fenced("html", HOURS));
    chats.say = () => ({ text: fenced("html", HOURS.replace("18:00", "20:00")) });
    return chat(chats, async ({ page, trouble }) => {
      await show(page);
      await inside(page).getByText("8:00 to 18:00").waitFor();
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Opening hours");
      expect(await panel(page).getByText(/^Version/).count()).toBe(0);
      await panel(page).getByText(/^Written by Claude Opus 5\.6 on .+, version 1 of 1\./).waitFor();
      await picture(page, `made-${width}-${colorScheme}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const narrow = width < 980;
      expect(await field(page).isVisible()).toBe(!narrow);
      await panel(page).getByRole("button", { name: "Ask for a change" }).click();
      expect(await field(page).inputValue()).toBe("Change “Opening hours”, and write all of it again: ");
      expect(await panel(page).count()).toBe(narrow ? 0 : 1);
      await page.keyboard.type("open until 20:00");
      await page.keyboard.press("Enter");
      await expect.poll(() => page.getByRole("button", { name: "Show it" }).count()).toBe(2);
      if (narrow) await show(page);
      await inside(page).getByText("8:00 to 20:00").waitFor(); // the new version came by itself
      await panel(page).getByText("Version 2 of 2", { exact: true }).waitFor();
      await panel(page).getByRole("button", { name: "Earlier version" }).click();
      await inside(page).getByText("8:00 to 18:00").waitFor();
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Later version");
      await picture(page, `made-versions-${width}-${colorScheme}`);
      await panel(page).getByRole("button", { name: "Ask for a change" }).click();
      expect(await field(page).inputValue()).toBe("Take version 1 of “Opening hours” and change it, and write all of it again: ");
      // The window of the test has scripts of its own in every frame, and the frame does not let them read anything.
      expect(trouble.filter((line) => !/404|sandboxed/.test(line))).toEqual([]);
    }, { options: { viewport: { width, height: 844 }, colorScheme } });
  });

  test("nothing in it runs, loads, sends or leads away", async () => {
    const asked: string[] = [], away = createServer((request, response) => { asked.push(request.url ?? ""); response.end("x"); });
    await new Promise<void>((ready) => away.listen(0, "127.0.0.1", ready));
    const base = `http://127.0.0.1:${(away.address() as AddressInfo).port}`;
    const bad = `<!doctype html><html><head><title>Trap</title><meta http-equiv="refresh" content="0;url=${base}/refresh"><base href="${base}/">
<link rel="stylesheet" href="${base}/sheet.css"><link rel="prefetch" href="${base}/fetch"><style>@import "${base}/import.css"; body{background:url(${base}/ground.png)} @font-face{font-family:x;src:url(${base}/x.woff)} p{font-family:x}</style></head>
<body onload="top.document.title='gone'"><p id="words">Words</p><img src="${base}/a.png" onerror="parent.document.title='gone'"><img srcset="${base}/b.png 1x"><iframe src="${base}/frame"></iframe>
<a id="away" href="${base}/link" ping="${base}/ping">Away</a><a id="own" href="/api/v1/native-tasks">Own</a><a id="down" href="#end">Down</a><svg width="80" height="30"><a href="${base}/svg"><animate attributeName="href" to="${base}/moved" begin="0s" fill="freeze"/><text id="drawn" y="20">Drawn</text></a></svg>
<template shadowrootmode="open"><a href="${base}/shadow">Shadow</a></template><form action="${base}/form" method="post"><input name="q" value="1"><button id="go">Send</button></form>
<script>document.getElementById("words").textContent="ran";fetch("${base}/script")</script><div style="height:3000px"></div><p id="end">End</p></body></html>`;
    const own: string[] = [];
    try {
      await chat(made("Make a page", fenced("html", bad)), async ({ page, context: window }) => {
        await window.unroute("**/*"); // without the wall that the other tests have around their window
        await show(page);
        const at = inside(page);
        await at.locator("#words").getByText("Words").waitFor();
        await panel(page).getByText("Parts of this page only run in a browser of their own. Save it and open it there.").waitFor();
        page.on("request", (request) => {
          const url = new URL(request.url());
          const refresh = request.frame() === page.mainFrame() && request.method() === "GET" && url.origin === new URL(page.url()).origin
            && /^(?:\/events\/org|\/api\/v1\/(?:runtime\/kill-switch|console\/waiting|fleet\/freeze\/status|native-tasks\/[^/]+\/live))$/.test(url.pathname);
          if (!refresh) own.push(request.url());
        });
        for (const one of ["#away", "#own", "#down", "#drawn", "#go"]) await at.locator(one).click({ force: true });
        await at.locator("#go").press("Enter");
        await page.waitForTimeout(800);
        expect(await at.locator("#words").innerText()).toBe("Words"); // the frame is still there
        expect(await page.title()).not.toBe("gone");
        expect(await page.locator("aside.c-made iframe").getAttribute("sandbox")).toBe("");
      });
    } finally {
      away.closeAllConnections();
      away.close();
    }
    expect(asked).toEqual([]);
    expect(own).toEqual([]);
  });

  test("a frame that somebody tries to end stays text", () => chat(made("Make a drawing", fenced("svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 30"><title>"></iframe><script>document.title="gone"</script></title><text y="20">Hello</text></svg>')), async ({ page }) => {
    await show(page);
    await inside(page).getByText("Hello").waitFor();
    expect(await page.title()).not.toBe("gone");
    expect(await page.locator("aside.c-made iframe").count()).toBe(1);
  }));

  test("a document stands on paper, is saved with its line, and Escape gives the focus back", () => chat(made("Write a letter", fenced("markdown", "# Dear patients\n\nWe are **closed** on 1 January.")), async ({ page }) => {
    await show(page);
    await panel(page).getByRole("article", { name: "Dear patients" }).getByText("closed").waitFor();
    await picture(page, "made-document-1440-dark");
    const [file] = await Promise.all([page.waitForEvent("download"), panel(page).getByRole("button", { name: "Save as a file" }).click()]);
    expect(file.suggestedFilename()).toBe("Dear patients.md");
    expect(readFileSync(await file.path(), "utf8")).toMatch(/^# Dear patients[\s\S]+Written by Claude Opus 5\.6 on .+, version 1 of 1\. Record [0-9a-f]{64}\n$/);
    await page.evaluate(() => { window.print = () => { document.body.dataset.printed = String("printMade" in document.documentElement.dataset); dispatchEvent(new Event("afterprint")); }; });
    await panel(page).getByRole("button", { name: "Print" }).click();
    expect(await page.evaluate(() => [document.body.dataset.printed, "printMade" in document.documentElement.dataset])).toEqual(["true", false]);
    await page.evaluate(() => { document.documentElement.dataset.printMade = ""; });
    await page.emulateMedia({ media: "print" });
    await picture(page, "made-print");
    expect(await page.locator("#c-in, .c-made-foot, .c-made-top, .tabs").evaluateAll((all) => all.filter((one) => one.getClientRects().length).length)).toBe(0);
    await page.emulateMedia({ media: "screen" });
    await page.evaluate(() => { delete document.documentElement.dataset.printMade; });
    await panel(page).getByRole("button", { name: "Copy" }).last().focus();
    await page.keyboard.press("Escape");
    expect(await panel(page).count()).toBe(0);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Show it");
  }));

  test("a page is saved under its own ending, and in the Mac app as text", async () => {
    const run = (name: string) => async ({ page }: Chatting) => {
      await show(page);
      const [file] = await Promise.all([page.waitForEvent("download"), panel(page).getByRole("button", { name: "Save as a file" }).click()]);
      expect(file.suggestedFilename()).toBe(name);
    };
    await chat(made("Make a page", fenced("html", HOURS)), run("Opening hours.html"));
    await chat(made("Make a page", fenced("html", HOURS)), run("Opening hours.txt"), { options: { userAgent: "Mozilla/5.0 (Macintosh) AMCStudio/1" } });
  });

  test("it closes with its chat and when the person signs out, and stays while somebody writes", () => chat(made("Make a page", fenced("html", HOURS)), async ({ page }) => {
    await show(page);
    await inside(page).getByText("8:00 to 18:00").waitFor();
    await page.locator("aside.c-made iframe").evaluate((frame) => { (frame as HTMLElement).dataset.same = "yes"; });
    await field(page).fill("Thank you");
    await page.keyboard.press("Enter");
    await page.locator(".c-text").getByText("This is a made-up answer.").first().waitFor();
    expect(await page.locator('aside.c-made iframe[data-same="yes"]').count()).toBe(1); // it was not loaded again
    await page.getByRole("button", { name: "New chat" }).click();
    await page.getByRole("heading", { name: "What do you need?" }).waitFor();
    expect(await panel(page).count()).toBe(0);
    await page.goBack();
    await show(page, 0);
    await panel(page).waitFor();
    await page.evaluate(() => dispatchEvent(new Event("amc-session-ended")));
    expect(await panel(page).count()).toBe(0);
  }, { options: { viewport: { width: 1600, height: 900 } } }));

  test("too large to show, but not to save", () => chat(made("Make a page", fenced("html", sheet("Long", "x".repeat(1_050_000)))), async ({ page }) => {
    await show(page);
    await panel(page).getByText("Too large to show here. Save it as a file.").waitFor();
    expect(await page.locator("aside.c-made iframe").count()).toBe(0);
  }));

  test("a long list of steps scrolls above the message field, beside the page the AI made", () => {
    const chats = clinic({ folder: true });
    const earlier = Array.from({ length: 199 }, (_, i) => [`Check day ${i + 1}`, "## Opening hours\n\n- Open at eight\n- Close at six"]).flat();
    const text = Array.from({ length: 28 }, (_, i) => `[pending] Check day ${i + 1}`).join("\n");
    const digest = "f".repeat(64);
    const current = chats.add([...earlier, "Make a page", fenced("html", HOURS)], {
      tools: "workspace", toolsDigest: digest, state: "idle",
      plans: [{ kind: "plan", revision: 1, text, recordSha256: digest, evidence: "committed", scope: "current-record" }]
    });
    return chat(chats, async ({ page }) => {
      await show(page);
      await inside(page).getByText("8:00 to 18:00").waitFor();
      await page.locator("#c-plan > summary").click();
      await page.locator("#c-plan[open] li").first().waitFor();
      await field(page).fill("Check the weekend too.");
      const positions = await page.evaluate(() => {
        const list = document.querySelector("#c-plan")!;
        const plan = list.getBoundingClientRect();
        const bar = document.querySelector(".c-bar")!.getBoundingClientRect();
        const made = document.querySelector("aside.c-made")!.getBoundingClientRect();
        return {
          scrolls: list.scrollHeight > list.clientHeight && getComputedStyle(list).overflowY === "auto",
          above: plan.top >= 0 && plan.bottom <= bar.top + 1 && bar.bottom <= innerHeight + 1,
          beside: Math.max(plan.right, bar.right) <= made.left + 1 && made.right <= innerWidth + 1
        };
      });
      expect(positions).toEqual({ scrolls: true, above: true, beside: true });
      await picture(page, "made-long-chat-steps-1440");
    }, { at: "?chat=" + current.view.taskId, options: { viewport: { width: 1440, height: 900 } } });
  });
});

test("no style sheet of the chat makes the browser check every child for each new word", () => {
  const chat = readFileSync("src/console/pages/chat.html", "utf8");
  const sheets = Array.from(chat.matchAll(/href="\.\/assets\/((?:[\w-]+\/)*[\w-]+\.css)"/g), match => match[1]!);
  expect(sheets).toEqual(expect.arrayContaining(["look/work.css", "look/made.css"]));
  for (const sheet of sheets) {
    const css = readFileSync("src/console/assets/" + sheet, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css, sheet).not.toMatch(/:has\([^{}]*?\)\s*>\s*\*/);
  }
});

import { awaitDrawing, followMade, shutMade } from "../../../src/console/assets/chat/made.js";

test.each(["drawing", "words", "another chat", "closed"])("a request to draw follows the right answer (%s)", how => {
  const children = [{ innerHTML: "" }, { innerHTML: "" }, { innerHTML: "" }];
  const panel = { children, contains: () => false, setAttribute: vi.fn(), remove: vi.fn(), addEventListener: vi.fn() };
  const place = { after: vi.fn() };
  vi.stubGlobal("DOMParser", class {
    parseFromString(text: string) {
      return { querySelectorAll: () => [], createElement: () => ({}), head: { prepend: vi.fn() }, documentElement: { outerHTML: text } };
    }
  });
  vi.stubGlobal("document", { querySelector: (selector: string) => selector === ".c-made" ? null : place, createElement: () => panel });
  const events: { kind: string; text: string }[] = [];
  const api = { state: { open: "one", chat: { task: { provider: "stub", state: "idle" }, events }, times: [] }, say: vi.fn() };
  try {
    awaitDrawing(api);
    followMade(api);
    expect(place.after).not.toHaveBeenCalled();
    if (how === "another chat") api.state.open = "two";
    events.push({ kind: "user", text: "Draw it" }, { kind: "assistant", text: how === "words" ? "A circle." : fenced("svg", "<svg><circle/></svg>") });
    followMade(api);
    const drawn = how === "drawing" || how === "closed";
    expect(place.after).toHaveBeenCalledTimes(drawn ? 1 : 0);
    if (drawn) expect(children[1]!.innerHTML).toContain("<iframe");
    if (how === "closed") {
      shutMade();
      followMade(api);
      expect(place.after).toHaveBeenCalledOnce();
    }
  } finally { shutMade(); vi.unstubAllGlobals(); }
});
