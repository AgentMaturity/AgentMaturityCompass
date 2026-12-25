import { readdirSync, readFileSync } from "node:fs";
import { test, expect } from "vitest";

test("the website and console use the same palette, including the packaged console", () => {
  const tokens = readFileSync("website/tokens.css", "utf8");
  expect(tokens).toContain("--compass-dark-accent: #4AEF79");
  expect(readFileSync("dist/console/assets/tokens.css", "utf8")).toBe(tokens);
  for (const file of ["website/brand.css", "src/console/assets/styles.css"]) {
    const css = readFileSync(file, "utf8");
    expect(css).toContain('@import url("./tokens.css")');
    expect(css).toContain("var(--compass-dark-accent)");
  }
  const root = "src/console/assets";
  const offenders = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter(name => /\.(?:js|css|json|svg)$/.test(name))
    .filter(name => /(?<!&)#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})\b/i.test(readFileSync(root + "/" + name, "utf8")));
  expect(offenders).toEqual([]);
});

test("public guides keep the playground language selector separate from English product output", () => {
  expect(readFileSync("docs/ACCESSIBILITY.md", "utf8")).toContain("console, offline report and CLI use English");
  for (const file of readdirSync("docs").filter(file => file.endsWith(".md"))) {
    expect(readFileSync("docs/" + file, "utf8"), file).not.toMatch(/(?:CLI|console|dashboard).{0,50}(?:supports?|ships? in) (?:20|twenty) (?:languages|locales)/i);
  }
});
