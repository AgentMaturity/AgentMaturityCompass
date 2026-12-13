import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

const read = (path: string): string => readFileSync(resolve(process.cwd(), path), "utf8");

const generator = resolve("scripts/gen-changelog-page.mjs");
const generate = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [generator, ...args], { cwd, encoding: "utf8" });

describe("AMC public changelog identity", () => {
  test("uses the canonical AMC editorial shell and brand tokens", () => {
    const html = read("website/changelog.html");
    const css = read("website/changelog.css");

    expect(html).toContain('href="changelog.css?v=1"');
    expect(html).toContain('class="editorial-topbar"');
    expect(html).toContain('class="editorial-wordmark"');
    expect(html).toContain('class="editorial-tagline">Evidence over claims.</span>');
    expect(html).toContain('amc<span class="brand-cursor">_</span><span class="editorial-surface">releases</span>');
    expect(css).toContain('@import url("./blog/editorial.css")');
    for (const token of ["var(--amc-bg)", "var(--amc-text)", "var(--amc-muted)", "var(--amc-accent)", "var(--amc-font-sans)", "var(--amc-font-mono)"]) {
      expect(css).toContain(token);
    }
  });

  test("removes the unsafe remote markdown runtime and retired visual shell", () => {
    const html = read("website/changelog.html");
    const css = read("website/changelog.css");

    expect(html).not.toContain("<script");
    expect(html).not.toContain("raw.githubusercontent.com");
    expect(html).not.toContain("innerHTML");
    expect(html).not.toContain("<style");
    expect(`${html}\n${css}`).not.toMatch(/JetBrains|#00ff41|#00cc33|#006622/i);
    expect(html).not.toMatch(/<(?:a|h1|h2|button)[^>]*>[^<]*\p{Extended_Pictographic}/u);
  });

  test("publishes the exact latest source-controlled release and links full history", () => {
    const html = read("website/changelog.html");
    const check = generate(process.cwd(), "--check");
    expect(check.status, check.stderr).toBe(0);
    expect(html).toContain("https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/CHANGELOG.md");
    expect(html).toContain("https://github.com/AgentMaturity/AgentMaturityCompass/releases");
  });

  test("renders inline code without adding spaces and rejects missing latest bullets", () => {
    const cwd = mkdtempSync(resolve(tmpdir(), "amc-changelog-"));
    const page = resolve(cwd, "website/changelog.html");
    const older = '    <article class="release-entry"><h2 id="release-1-2-3">1.2.3</h2><li>Do not edit: <code>use &lt;id&gt;</code>.</li></article>\n';
    try {
      mkdirSync(resolve(cwd, "website"));
      writeFileSync(page, older);
      writeFileSync(resolve(cwd, "website/publication-status.json"), '{"channels":{"githubRelease":{"version":"1.2.3"}}}');
      writeFileSync(resolve(cwd, "package.json"), '{"version":"2.0.0"}');
      writeFileSync(resolve(cwd, "CHANGELOG.md"), "## 2.0.0\n\n### Major Changes\n\n- Read (`<id>`), then `` use `$` ``.\n- Do not edit: `use <id>`.\n");
      const rendered = generate(cwd);
      expect(rendered.status, rendered.stderr).toBe(0);
      const html = readFileSync(page, "utf8");
      expect(html).toContain("<li>Read (<code>&lt;id&gt;</code>), then <code>use `$`</code>.</li>");
      expect(html.endsWith(older)).toBe(true);
      const valid = generate(cwd, "--check");
      expect(valid.status, valid.stderr).toBe(0);
      writeFileSync(page, html.replace("<li>Do not edit: <code>use &lt;id&gt;</code>.</li>", "<li>Different text.</li>"));
      const invalid = generate(cwd, "--check");
      expect(invalid.status).toBe(1);
      expect(invalid.stderr).toContain("bullet not on the page: Do not edit:");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("uses semantic landmarks and bounded responsive primitives", () => {
    const html = read("website/changelog.html");
    const css = read("website/changelog.css");

    expect(html).toContain('<a href="#main-content" class="skip-link">Skip to content</a>');
    expect(html).toContain('<nav class="editorial-topbar" aria-label="Primary">');
    expect(html).toContain('<main id="main-content" tabindex="-1">');
    expect(html).toContain('<footer class="editorial-footer">');
    expect(html).toContain('href="changelog.html" aria-current="page"');
    expect(html).toMatch(/target="_blank" rel="noopener"/);
    expect(css).toContain("overflow-wrap: anywhere");
    expect(css).toContain("@media (max-width: 760px)");
    expect(css).toMatch(/\.release-entry\s*\{[^}]*border-radius:\s*8px/s);
  });
});
