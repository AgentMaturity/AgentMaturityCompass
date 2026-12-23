import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const read = (path: string): string => readFileSync(join(process.cwd(), path), "utf8");

describe("buyer packages website link", () => {
  test("the home page offers AMC free and the buyer guide remains available in Docs", () => {
    const homepage = read("website/index.html");
    const guides = read("website/docs/index.html");
    const buyerPackages = read("docs/BUYER_PACKAGES.md");
    const audit = read("docs/archive/AUDIT_50_AGENTS_BATCH5.md");

    expect(buyerPackages).toContain("Commercial offers by buyer type");
    expect(homepage).not.toContain("BUYER_PACKAGES");
    expect(homepage).not.toContain("Compare buyer packages");
    expect(homepage).toContain("Free for everyone.");
    expect(homepage).toContain("Nothing to buy. Online checkout is not available.");
    expect(guides).toContain('href="read/BUYER_PACKAGES.html"');
    expect(audit).toContain("Buyer package link — ✅ Resolved 2026-06-16");
    expect(audit).not.toContain("needs to be linked from website pricing page more prominently");
  });
});
