import { describe, expect, it } from "vitest";
import { signatureRequirementText } from "../../src/console/assets/approvalSign.js";

describe("approval signature requirements", () => {
  it("shows the API's built-in and organisation meaning labels and IDs", () => {
    expect(signatureRequirementText({ meanings: [
      { id: "approval", label: "Approval" },
      { id: "org:qa-release", label: "Release review" }
    ] })).toBe("This request needs a signature with one of these meanings: Approval (approval), Release review (org:qa-release).");
  });

  it("distinguishes an optional signature from a requirement without readable meanings", () => {
    expect(signatureRequirementText(null)).toBe("This request does not require a signature; signing records one anyway.");
    expect(signatureRequirementText({ meanings: [null, {}] })).toBe("This request needs a signature.");
  });
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") it("a plain network origin never offers or sends a signing password even if a statement is returned", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const { build } = await import("esbuild");
  const bundle = await build({ entryPoints: ["dist/console/assets/approvalSign.js"], bundle: true, format: "iife", globalName: "Signing", write: false });
  const browser = await (process.env.AMC_SOURCE_WEBKIT === "1" ? webkit : chromium).launch({ headless: true });
  const sent: string[] = [];
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    await page.route("**/*", route => {
      const req = route.request();
      if (req.method() !== "GET") sent.push(req.method());
      if (req.url() === "http://review.invalid/") return route.fulfill({ contentType: "text/html",
        body: '<div data-agent="default"><button data-sign="example" data-sign-approve="1">Review</button></div>' });
      if (req.url().includes("/signing-statement?")) return route.fulfill({ json: { statement: "Example", statementSha256: "1".repeat(64),
        requestBindingDigest: "2".repeat(64) } });
      return route.abort("blockedbyclient");
    });
    await page.goto("http://review.invalid/");
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text + "\nSigning.bindSignButtons(document.body);" });
    await page.getByText("Review", { exact: true }).click({ timeout: 4_000 });
    await page.locator('input[name="reason"]').fill("Review", { timeout: 4_000 });
    await page.getByRole("button", { name: "Show what I will sign" }).click();
    await check(page.locator("[data-sign-status]")).toContainText("HTTPS", { timeout: 3_000 });
    await check(page.locator('input[type="password"]')).toHaveCount(0);
    expect(sent).toEqual([]);
  } finally { await browser.close(); }
}, 60_000);
