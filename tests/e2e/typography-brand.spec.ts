import { createServer, type Server } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, test } from "@playwright/test";

const root = process.cwd();
const artifact = mkdtempSync(join(tmpdir(), "amc-typography-e2e-"));
let server: Server;
let baseUrl = "";

const mimeTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

test.beforeAll(async () => {
  const result = spawnSync(process.execPath, [resolve(root, "scripts/build-pages-site.mjs"), "--out", artifact], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GITHUB_SHA: "fedcba9876543210fedcba9876543210fedcba98" },
  });
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);

  server = createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    const relativePath = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
    const path = resolve(artifact, relativePath);
    if (!path.startsWith(`${artifact}/`)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    try {
      const file = statSync(path).isDirectory() ? resolve(path, "index.html") : path;
      response.writeHead(200, { "content-type": mimeTypes[extname(file)] || "application/octet-stream" });
      response.end(readFileSync(file));
    } catch {
      response.writeHead(404).end("Not found");
    }
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Typography test server did not bind");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  rmSync(artifact, { recursive: true, force: true });
});

test("public surfaces load canonical typography only from the AMC artifact", async ({ page }) => {
  const requests = new Set<string>();
  page.on("request", request => requests.add(request.url()));
  const surfaces = [
    "/",
    "/docs/#PLAYGROUND",
    "/playground.html",
    "/compare.html",
    "/blog/",
    "/station-health.html",
    "/docs/getting-started.html",
    "/vs-promptfoo.html",
    "/methodology.html",
    "/404.html",
  ];

  for (const surface of surfaces) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${baseUrl}${surface}`, { waitUntil: "load" });
    const state = await page.evaluate(async () => {
      await document.fonts.ready;
      const body = getComputedStyle(document.body);
      const mono = await document.fonts.load('16px "JetBrains Mono"');
      return {
        bodyFont: body.fontFamily,
        documentWidth: document.documentElement.scrollWidth,
        monoFont: body.getPropertyValue("--mono"),
        loaded: mono.length,
        viewportWidth: window.innerWidth,
      };
    });
    expect(state.documentWidth, surface).toBeLessThanOrEqual(state.viewportWidth);
    expect(state.loaded, surface).toBeGreaterThan(0);
    expect(state.bodyFont, surface).toContain("system-ui");
    expect(state.monoFont, surface).toContain("JetBrains Mono");
  }
  expect([...requests].filter(url => /^https?:/.test(url) && !url.startsWith(baseUrl + "/"))).toEqual([]);
  expect(requests.has(baseUrl + "/look/fonts/jbmono-latin.woff2")).toBe(true);
});

test("edits invalidate the local example until the exact signed value returns", async ({ page }) => {
  await page.goto(baseUrl);
  const field = page.locator("#o-line");
  await expect(field).toBeEditable();
  const value = await field.inputValue();
  await field.fill(value + " ");
  await expect(page.locator(".o-record .seal")).toHaveClass(/broken/);
  await expect(page.locator(".o-sealed")).toContainText("does not match");
  await page.locator(".o-undo").click();
  await expect(field).toHaveValue(value);
  await expect(page.locator(".o-sealed")).toContainText("signature matches");
  await expect(page.locator(".o-record .seal")).not.toHaveClass(/broken/);
});

test("install lines remain selectable with the clipboard blocked", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await page.goto(baseUrl + "/get.html#mac");
  await page.locator("[data-copy]:visible").first().click();
  await expect(page.getByText("Select the line above and copy it.")).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".install-command").first()).toBeVisible();
});

test.describe("plain HTML", () => {
  test.use({ javaScriptEnabled: false });
  test("all pages at 200% zoom and the main paths at desktop sizes", async ({ page }) => {
    test.setTimeout(240_000);
    const pages = readdirSync(artifact, { recursive: true, encoding: "utf8" }).filter(file => file.endsWith(".html"));
    for (const width of [720, 1024, 1366, 1440, 1920]) {
      await page.setViewportSize({ width, height: width === 720 ? 450 : width === 1366 ? 768 : 900 });
      for (const file of width === 720 ? pages : ["index.html", "docs/index.html", "get.html", "open.html", "station-health.html", "playground.html"]) {
        const url = baseUrl + "/" + file;
        const response = await page.goto(url);
        expect(response?.ok(), url).toBe(true);
        await expect(page.locator("h1").first(), url).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth), url).toBeLessThanOrEqual(width + 1);
        const header = page.locator(".o-top");
        await expect(header, url).toBeVisible();
        if (file === "get.html") {
          for (const line of (await page.locator(".install-command").all()).slice(0, 3)) {
            await expect(line).toBeVisible();
          }
        }
      }
    }
  });
});

test("a table keeps its words in one piece, and a link in a sentence looks like a link", async ({ page }) => {
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const file of ["methodology.html", "docs/getting-started.html", "docs/cli.html", "docs/adapters.html", "station-health.html", "vs-promptfoo.html", "blog/eu-ai-act-agents.html", "docs/read/STANDALONE_VERIFIER.html", "docs/read/API_SURFACES.html", "docs/read/CLI_COMMAND_INVENTORY.html"]) {
      await page.goto(`${baseUrl}/${file}`);
      const seen = await page.evaluate(() => {
        const cut: string[] = [];
        for (const cell of document.querySelectorAll("main :is(td, th), .o-article :is(td, th), .timeline-text")) {
          const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
          for (let text = texts.nextNode() as Text | null; text; text = texts.nextNode() as Text | null) {
            // The first column names the row, so there a name of code stays whole as well.
            if (text.parentElement?.closest("code") && !cell.matches(":first-child")) continue;
            for (const word of text.data.matchAll(/[A-Za-z]{3,}/g)) {
              const range = document.createRange();
              range.setStart(text, word.index); range.setEnd(text, word.index + word[0].length);
              if (new Set([...range.getClientRects()].map(box => Math.round(box.top))).size > 1) cut.push(word[0]);
            }
          }
        }
        const plain = [...document.querySelectorAll("main :is(p, li, td, .doc-next) a:not([class])")]
          .filter(link => !getComputedStyle(link).textDecorationLine.includes("underline")).map(link => link.textContent);
        const hidden = [...document.querySelectorAll(".o-article table")].filter(table => table.scrollWidth > table.clientWidth).map(table => table.textContent!.trim().slice(0, 40));
        return { cut, plain, hidden, tooWide: document.documentElement.scrollWidth > innerWidth };
      });
      expect(seen, `${file} at ${width} px`).toEqual({ cut: [], plain: [], hidden: [], tooWide: false });
    }
    const lines = await page.locator("tr", { has: page.getByText("amc approvals approve", { exact: true }) }).locator("td").nth(2).locator("code")
      .evaluateAll(options => options.map(option => option.getClientRects().length));
    expect(lines.length).toBeGreaterThan(5);
    expect(lines.every(count => count === 1), `each option stands in one line at ${width} px`).toBe(true);
  }
});

test("the note of the blog stands in the column of its posts, and a badge carries no bullet", async ({ page }) => {
  await page.goto(`${baseUrl}/blog.html`);
  const edges = (selector: string) => page.locator(selector).first().evaluate(box => [box.getBoundingClientRect().left, box.getBoundingClientRect().right]);
  expect(await edges(".editor-note")).toEqual(await edges(".blog-card"));
  await page.goto(`${baseUrl}/a4.html`);
  await expect(page.locator(".labels li").first()).toHaveCSS("list-style-type", "none");
});

test("with less motion the demo shows its whole recording at once and stays still", async ({ browser }) => {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.goto(`${baseUrl}/demo.html`);
  const lines = page.locator("#term .line");
  await expect(lines.last()).toHaveText("$ ", { timeout: 1000 });
  const shown = await lines.allTextContents();
  expect(shown.length).toBeGreaterThan(25);
  await page.waitForTimeout(500);
  expect(await lines.allTextContents()).toEqual(shown);
  await page.close();
});

test("a guide opens from search with the keyboard", async ({ page }) => {
  await page.goto(baseUrl + "/docs/");
  const input = page.getByRole("combobox", { name: "Search documentation" });
  await input.fill("Getting started");
  await expect(input).toHaveAttribute("aria-expanded", "true");
  await input.press("ArrowDown");
  await expect(input).toHaveAttribute("aria-activedescendant", "guide-choice-0");
  await input.press("Enter");
  await expect(page.locator(".doc-article")).toBeVisible();
  await expect(input).toHaveAttribute("aria-expanded", "false");
});

test("glass, installer help, checker choices and inventory bars at desktop and zoom widths", async ({ page }) => {
  for (const width of [720, 1024, 1366, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.goto(baseUrl);
    const appearance = page.locator("#o-theme");
    const pane = page.locator(".o-hall .hall-pane");
    for (const mode of ["auto", "dark", "light"]) {
      await appearance.selectOption(mode);
      if (mode === "dark") await expect(pane).toHaveCSS("color", "rgb(243, 247, 244)");
      else {
        await expect(pane).toHaveCSS("color", "rgb(10, 16, 12)");
        await expect(pane).toHaveCSS("background-color", /rgba\(255, 255, 255, 0\.7[12]/);
      }
    }
    await appearance.selectOption("auto");
    await page.goto(baseUrl + "/get.html#mac");
    await expect(page.locator("#mac")).toContainText("At the end it asks if AMC should start. Press Return.");
    for (const id of ["mac", "win", "linux"]) {
      await page.locator(`.seg a[href="#${id}"]`).click();
      const panel = await page.locator("#" + id).boundingBox();
      const help = await page.locator(".o-terminal-help").boundingBox();
      expect(help!.x).toBeCloseTo(panel!.x, 0);
      expect(help!.y - panel!.y - panel!.height).toBeCloseTo(18, 0);
    }
    await page.goto(baseUrl + "/verify.html");
    await expect(page.locator("h1")).toHaveText("Was this file changed?");
    await expect(page.locator("#bundle-form input[type=file]")).toHaveCount(2);
    await expect(page.locator("#bundle-form button")).toHaveCount(1);
    await page.goto(baseUrl + "/open.html");
    const gaps = await page.locator(".o-comb p").evaluateAll(rows => rows.map(row => {
      const bars = row.querySelector("i")!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(row.querySelector("strong")!);
      const number = range.getBoundingClientRect();
      return { lines: range.getClientRects().length, gap: Math.max(bars.top - number.bottom, number.top - bars.bottom) };
    }));
    expect(gaps).toHaveLength(2);
    for (const row of gaps) {
      expect(row.lines).toBe(1);
      expect(row.gap).toBeGreaterThanOrEqual(12);
    }
  }
});
