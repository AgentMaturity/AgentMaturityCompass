import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { AxeBuilder } from "@axe-core/playwright";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { serveConsolePath } from "../../../src/console/consoleServer.js";
import { BUSY_MAC, picture, startBrowser } from "./standIn.js";

/** The page for a person who has a file, a code and no AMC: opened from the disk, without any network. */
const CHECKER = resolve("dist/console/assets/check-evidence.html");
const FILE = resolve("tests/fixtures/station/environment-v1.json");
const KEY = "0a4644d0b9019b0076bc6fd57a3a8168df7272bf7c1c8dbab2edd4d5cdcf3fd2";
const CODE = `AMC1-${KEY}-f1230e80b6473d74b709ad78b4a5ad990f947465b23ee93836618e4715107546`;

test("is one file that may ask nobody for anything", () => {
  const page = readFileSync(CHECKER, "utf8");
  expect(page).toContain("default-src 'none'");
  expect(page.split("<script>")).toHaveLength(2);
  const script = page.split("<script>")[1]!.split("</script>")[0]!;
  expect(page).toContain(`'sha256-${createHash("sha256").update(script).digest("base64")}'`);
  // `use` and `url()` point inside the page only.
  expect([...page.split("<script>")[0]!.matchAll(/(?:href|src)="([^"]*)"|url\(([^)]*)\)/g)].map((hit) => hit[1] ?? hit[2]).filter((to) => !to!.startsWith("#"))).toEqual([]);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("check a file", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  async function open(run: (page: Page) => Promise<void>, options: { colorScheme?: "dark" | "light"; width?: number; height?: number } = {}): Promise<void> {
    const context = await browser.newContext({ colorScheme: options.colorScheme ?? "dark", viewport: { width: options.width ?? 1440, height: options.height ?? 900 } });
    const trouble: string[] = [];
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on("pageerror", (error) => trouble.push(error.message));
      page.on("console", (message) => { if (message.type() === "error") trouble.push(message.text()); });
      page.on("request", (request) => { if (!request.url().startsWith("file:")) trouble.push(request.url()); });
      await page.goto(pathToFileURL(CHECKER).href);
      await run(page);
      expect(trouble).toEqual([]);
    } finally { await context.close(); }
  }
  const put = async (page: Page, file: Parameters<ReturnType<Page["locator"]>["setInputFiles"]>[0], code: string) => {
    await page.getByLabel("Evidence file").setInputFiles(file);
    await page.getByLabel("Run check code").fill(code);
    await page.getByRole("button", { name: "Check the file" }).click();
    await page.locator("#status:not(:empty)").waitFor();
  };
  const barriers = async (page: Page) => (await new AxeBuilder({ page }).analyze()).violations
    .filter(({ id, impact }) => ["serious", "critical"].includes(impact ?? "") || /^(landmark-|heading-order)/.test(id)).map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target.join(" ")).join(", ")}`);
  const json = (name: string, text: string) => ({ name, mimeType: "application/json", buffer: Buffer.from(text) });

  for (const colorScheme of ["dark", "light"] as const) test(`waits, then says that both fit: ${colorScheme}`, () => open(async (page) => {
    expect(await page.locator("h1").innerText()).toBe("Was this file changed?");
    expect(await page.locator("body").getAttribute("data-seal")).toBeNull();
    expect(await barriers(page)).toEqual([]);
    await picture(page, `checker-${colorScheme}`);
    await put(page, FILE, CODE);
    expect(await page.getByRole("status").innerText()).toMatch(/^The file and the code fit\.\s+Nothing changed since it was sealed\. Signature and exercise match your code\.$/);
    expect(await page.locator("body").getAttribute("data-seal")).toBe("fits");
    await page.getByRole("heading", { name: "What the file says" }).waitFor();
    await page.getByText("That no other records are missing.").waitFor();
    await page.waitForTimeout(500);
    expect(await barriers(page)).toEqual([]);
    await picture(page, `checker-fits-${colorScheme}`);
  }, { colorScheme }));

  test("opened in AMC it answers too", async () => {
    const server = createServer((req, res) => { if (!serveConsolePath(new URL(req.url!, "http://a").pathname, res)) res.end(); });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const page = await browser.newPage();
    try {
      await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/console/assets/check-evidence.html`);
      await put(page, FILE, CODE);
      expect(await page.getByRole("status").innerText()).toMatch(/^The file and the code fit\./);
    } finally { await page.close(); server.close(); }
  });

  test("one more letter in the code empties the whole answer", () => open(async (page) => {
    await put(page, FILE, CODE);
    await page.getByLabel("Run check code").press("End");
    await page.getByLabel("Run check code").pressSequentially("0");
    expect(await page.locator("#status").textContent()).toBe("");
    expect(await page.locator("#report").isVisible()).toBe(false);
    expect(await page.locator("body").getAttribute("data-seal")).toBeNull();
    expect(await page.locator("#full").textContent()).toBe("");
  }));

  test("a code that a mail broke into lines, or that came in capitals, is the same code", () => open(async (page) => {
    await put(page, FILE, ` ${CODE.slice(0, 60)}\n   ${CODE.slice(60, 110)}\r\n${CODE.slice(110)}\n\n`);
    expect(await page.locator("body").getAttribute("data-seal")).toBe("fits");
    await put(page, FILE, CODE.toUpperCase());
    expect(await page.locator("body").getAttribute("data-seal")).toBe("fits");
  }));

  test("a code of another file, and a file that was changed, get their own answers and next steps", () => open(async (page) => {
    await put(page, FILE, `AMC1-${"0".repeat(64)}${CODE.slice(69)}`);
    expect(await page.getByRole("status").innerText()).toContain("The code belongs to another file or was typed incorrectly");
    expect(await page.locator("body").getAttribute("data-seal")).toBe("other");
    await page.getByText("Call the sender. Ask for the code again.").waitFor();
    await page.waitForTimeout(500);
    expect(await barriers(page)).toEqual([]);
    await picture(page, "checker-other");
    await put(page, FILE, CODE.slice(0, 70) + "0".repeat(64));
    expect(await page.getByRole("status").innerText()).toContain("The code belongs to another file or was typed incorrectly");
    expect(await page.locator("body").getAttribute("data-seal")).toBe("other");

    const changed = JSON.parse(readFileSync(FILE, "utf8"));
    changed.envelope.signatures[0].sig = `${"A".repeat(86)}==`;
    await put(page, json("changed.json", JSON.stringify(changed)), CODE);
    expect(await page.getByRole("status").innerText()).toMatch(/^Do not rely on this file\.\s+It was changed or damaged\.$/);
    expect(await page.locator("body").getAttribute("data-seal")).toBe("broken");
    await page.getByText("Ask the sender for the original file.").waitFor();
    expect(await page.locator("#report").isVisible()).toBe(false);
    await page.waitForTimeout(500);
    expect(await barriers(page)).toEqual([]);
    await picture(page, "checker-broken");
  }));

  test("says what is missing: the code of a case file, a file of an early AMC, half a code, nothing at all", () => open(async (page) => {
    await page.getByRole("button", { name: "Check the file" }).click();
    expect(await page.getByRole("status").innerText()).toContain("Choose the file and paste the whole code.");
    await put(page, FILE, CODE.slice(0, 80));
    expect(await page.getByRole("status").innerText()).toContain("paste the whole code.");
    await put(page, { name: "claims.amcaudit", mimeType: "application/octet-stream", buffer: Buffer.from([31, 139, 8, 0]) }, CODE);
    expect(await page.getByRole("status").innerText()).toContain("Paste all thirteen groups of the AMC2 code.");
    expect(await page.locator("body").getAttribute("data-seal")).toBeNull();
    await put(page, json("old.json", '{"kind":"amc.signed-run/v1"}'), CODE);
    expect(await page.getByRole("status").innerText()).toContain("This file comes from an early AMC");
    await put(page, json("<img src=x onerror=alert(1)>.json", '{"a":"<img src=x onerror=alert(1)>"}'), CODE);
    expect(await page.locator("body").getAttribute("data-seal")).toBe("broken");
    expect(await page.locator("img").count()).toBe(0);
  }));

  for (const [width, height] of [[1366, 768], [1920, 1080], [1024, 768], [720, 450]] as const) test(`everything can be read, reached and pressed at ${width} px`, () => open(async (page) => {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement!.id)).toBe("evidence");
    await put(page, FILE, CODE);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    const status = (await page.locator("#status").boundingBox())!;
    expect(status.y).toBeGreaterThanOrEqual(0);
    expect(status.y).toBeLessThan(height);
    expect(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("main :is(a, button, input, textarea, summary)")]
      .filter((element) => element.getClientRects().length && element.offsetHeight < 44).map((element) => element.outerHTML.slice(0, 80)))).toEqual([]);
    await page.waitForTimeout(500);
    await picture(page, `checker-${width}`);
  }, { width, height }));
});
