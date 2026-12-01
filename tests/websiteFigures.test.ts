import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const root = process.cwd();

describe("the home page's figures", () => {
  test("website/figures is what scripts/website-figures.mjs builds (npm run gen-website-figures)", () => {
    // Exits 1 and names the fix when a figure file is stale.
    execFileSync(process.execPath, ["scripts/website-figures.mjs", "--check"], { cwd: root, stdio: "pipe" });
  });

  test("every figure the page asks for exists, has a driver, and carries an accessible name", () => {
    const page = readFileSync(join(root, "website/index.html"), "utf8");
    const script = readFileSync(join(root, "website/anatomy.js"), "utf8");
    const slots = [...page.matchAll(/<div class="figure-slot[^"]*" data-figure-src="figures\/([a-z]+)\.json\?v=\d+" role="img" aria-label="[^"]+">/g)].map((m) => m[1]);
    expect(slots).toEqual(["recorder", "gauge", "cabinet"]);
    for (const name of slots) {
      const figure = JSON.parse(readFileSync(join(root, "website/figures", `${name}.json`), "utf8")) as { name: string; html: string };
      expect(figure.name).toBe(name);
      expect(figure.html).toMatch(/<svg[^>]* role="img" aria-label="[^"]{40,}"/);
      expect(figure.html).not.toMatch(/<script|\son[a-z]+=/i);
      expect(script).toContain(`DRIVERS.${name} = function`);
    }
  });

  test("the bench never shows a level above L2, the highest level the methodology gives today", () => {
    const page = readFileSync(join(root, "website/index.html"), "utf8");
    const methodology = readFileSync(join(root, "website/methodology.html"), "utf8");
    expect(methodology).toContain("Highest level today: L2");
    expect(page).toContain("Highest level today: L2. Levels L3 to L5 are not evaluated yet.");
    // The needle's far stop is the pin, and the pin is on the L2 mark: 2/5 of the dial's sweep.
    const { html } = JSON.parse(readFileSync(join(root, "website/figures/recorder.json"), "utf8")) as { html: string };
    const model = JSON.parse((html.match(/data-model='([^']+)'/)?.[1] ?? "{}").replace(/&amp;/g, "&")) as { a0: number; aPin: number };
    const sweep = 1.5 * Math.PI;
    expect((model.aPin - model.a0) / sweep).toBeLessThanOrEqual(2 / 5);
    expect((model.aPin - model.a0) / sweep).toBeGreaterThan(0.35);
  });
});
