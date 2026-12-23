import { beforeAll, test, expect } from "vitest";
import { readCaseFile } from "../packages/verifier/src/caseReader.js";
import { randomUUID } from "node:crypto";
import { createGzip, gunzipSync, gzipSync } from "node:zlib";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { initWorkspace } from "../src/workspace.js";
import { previewCase, sealCase } from "../src/audit/caseReview.js";

let outFile: string, checkCode: string;
beforeAll(async () => {
  const workspace = mkdtempSync(join(tmpdir(), "offline-case-"));
  process.env.AMC_VAULT_PASSPHRASE = randomUUID();
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const actor = { id: "author", name: "Mira" };
  const review = await previewCase(workspace, actor, {
    scopeType: "WORKSPACE",
    scopeId: "workspace",
    externalShare: false,
    reader: { name: "<b>Inspector</b>", kind: "auditor" },
    omit: ["decisions"]
  });
  ({ outFile, checkCode } = await sealCase(
    workspace,
    actor,
    { reviewId: review.reviewId, digest: review.digest, externalShare: false },
    {}
  ));
}, 90000);

test("the offline reader checks the saved case and refuses a different code in Node", async () => {
  const file = new Blob([Uint8Array.from(readFileSync(outFile))]);
  const result = await readCaseFile(file, checkCode.toLowerCase().replaceAll("-", ""));
  expect(result.checked?.papers).toContainEqual(expect.objectContaining({ kind: "decisions", state: "omitted" }));
  const wrong = await readCaseFile(file, "AMC2-" + "A".repeat(52));
  expect(wrong.checked).toBeUndefined();
  expect(wrong.message).toContain("does not fit");
}, 90000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
  test("reader works from a saved file, has no network and clears papers on input", checkInBrowser, 90000);
}

async function checkInBrowser() {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const browser = await (process.env.AMC_DRAFT_WEBKIT === "1" ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    const requests: string[] = [];
    await page.route(/^https?:/, (route) => {
      requests.push(route.request().url());
      return route.abort();
    });
    await page.goto(pathToFileURL(resolve("dist/console/assets/check-evidence.html")).href);
    await page.locator("#evidence").setInputFiles(outFile);
    await page.locator("#code").fill(checkCode.toLowerCase().replaceAll("-", ""));
    await check(page.locator("#groups")).toContainText("13 of 13");
    await page.locator("#check").click();
    await check(page.locator("#status")).toContainText("The file and the code fit. Nothing in this file was changed");
    await check(page.locator("body")).toHaveAttribute("data-seal", "fits");
    // A mail breaks the code into lines.
    await page.locator("#code").fill(checkCode.slice(0, 30) + "\n  " + checkCode.slice(30));
    await check(page.locator("#groups")).toContainText("13 of 13");
    await page.locator("#check").click();
    await check(page.locator("body")).toHaveAttribute("data-seal", "fits");
    await check(page.locator("#facts")).toContainText("<b>Inspector</b>");
    expect(await page.locator("#facts b").count()).toBe(0);
    for (const width of [720, 1024, 1366, 1440, 1920]) {
      await page.setViewportSize({ width, height: 768 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    }
    await page.locator("#code").fill("AMC2-" + "A".repeat(52));
    await check(page.locator("#facts")).toBeEmpty();
    await page.locator("#check").click();
    await check(page.locator("#status")).toContainText("does not fit");
    await check(page.locator("body")).toHaveAttribute("data-seal", "other");
    await check(page.locator("#report")).toBeHidden();
    const fallback = async (bytes: Buffer) => {
      await page.locator("#evidence").setInputFiles({ name: "test.amcaudit", mimeType: "application/gzip", buffer: bytes });
      await page.locator("#check").click();
      await check(page.locator("#status")).toContainText("Use the terminal checker");
      expect(await page.locator("body").getAttribute("data-seal")).toBeNull();
      await check(page.locator("#report")).toBeHidden();
    };
    const changed = gunzipSync(readFileSync(outFile));
    const name = changed.indexOf("Inspector");
    expect(name).toBeGreaterThan(0);
    changed.write("Inspectar", name);
    await page.locator("#evidence").setInputFiles({ name: "changed.amcaudit", mimeType: "application/gzip", buffer: gzipSync(changed) });
    await page.locator("#check").click();
    await check(page.locator("#status")).toContainText("Do not rely on this file.");
    await check(page.locator("body")).toHaveAttribute("data-seal", "broken");
    await check(page.locator("#report")).toBeHidden();
    const unsupported = gunzipSync(readFileSync(outFile));
    const algorithm = unsupported.indexOf('"alg":"ed25519"');
    expect(algorithm).toBeGreaterThan(0);
    unsupported.write('"alg":"unknown"', algorithm);
    await fallback(gzipSync(unsupported));
    // Reuse one block. Neither the fixture nor the reader allocates a GiB.
    const block = Buffer.alloc(1024 * 1024);
    const stream = Readable.from(Array<Buffer>(1024).fill(block)).pipe(createGzip({ level: 1 }));
    await fallback(await buffer(stream));
    expect(requests).toEqual([]);
  } finally {
    await browser.close();
  }
}
