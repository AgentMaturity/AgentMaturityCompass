import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";

test("the offline checker ships the current verifier code", () => {
  execFileSync(process.execPath, ["scripts/build-browser-verifier.mjs", "--check"]);
  expect(readFileSync("website/verify.html", "utf8")).toContain('src="verify/bundle-check.js"');
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("verify the sample offline, reject a changed member and refuse a different pin", async () => {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ offline: true });
    const sent: string[] = [];
    page.on("request", req => { if (/^https?:/.test(req.url())) sent.push(req.url()); });
    await page.goto(pathToFileURL(resolve("website/verify.html")).href);
    const key = page.locator("#bundle-key");
    const sample = readFileSync("website/verify/amc-sample-evidence.amcbundle");
    const check = async (buffer: Buffer, expected: string) => {
      await page.locator("#bundle-file").setInputFiles({ name: "sample.amcbundle", mimeType: "application/gzip", buffer });
      await page.locator("#check-bundle").click();
      await expect.poll(() => page.locator("#bundle-result").textContent()).toContain(expected);
    };
    await check(sample, "Signature and file hashes match");
    const tar = gunzipSync(sample);
    const pos = tar.indexOf(Buffer.from("./target.json"));
    expect(pos).toBeGreaterThanOrEqual(0);
    tar[pos + 512] = tar[pos + 512]! ^ 1;
    await check(gzipSync(tar), "File mismatch");
    await key.fill((await key.inputValue()).replace("iknp", "jknp"));
    await check(sample, "Signature check failed");
    expect(sent).toEqual([]);
  } finally { await browser.close(); }
}, 60_000);
