import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

function read(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

const standaloneDocs = [
  "website/docs/getting-started.html",
  "website/docs/cli.html",
  "website/docs/adapters.html",
  "website/docs/compliance.html",
  "website/docs/methodology.html"
];

describe("cross-surface AMC brand identity", () => {
  test("website, Studio, docs, and CLI share the canonical palette and typography", () => {
    const identity = read("website/brand.css") + read("website/tokens.css");
    for (const token of ["#0a0a0a", "#4AEF79", "#a0a0a0", "Inter", "Space Mono"]) {
      expect(identity).toContain(token);
    }

    const mappedSources = [
      read("website/style.css"),
      read("website/docs/docs.css"),
      read("website/docs/shared.css")
    ];
    for (const source of mappedSources) {
      expect(source).toContain("brand.css");
      expect(source).toContain("var(--amc-bg)");
      expect(source).toContain("var(--amc-accent)");
    }

    const identityTs = read("src/brand/visualIdentity.ts");
    for (const token of ["#0a0a0a", "#4AEF79", "#a0a0a0", "Inter", "Space Mono"]) expect(identityTs).toContain(token);
    // The Compass Console (studio-ui redesign) has a light and a dark theme on system fonts, so it works offline under
    // its content security policy. Its dark theme keeps the brand green; the light theme uses a darker green that
    // reads at 4.5:1 on every light surface, the grey well included (tests/console/shell.test.ts computes each pair).
    const consoleStyles = read("src/console/assets/styles.css");
    expect(consoleStyles).toContain("--accent: var(--compass-dark-accent);");
    expect(consoleStyles).toContain("--accent: var(--compass-light-accent);");
    expect(identity).toContain("--compass-light-accent: #147A3B;");
    expect(consoleStyles).toContain('--sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;');
    for (const path of ["website/style.css", "website/docs/docs.css"]) {
      expect(read(path), path).not.toMatch(/letter-spacing:\s*-\.?\d/i);
    }
    expect(read("src/console/assets/app.js")).toContain("<strong>Trust mode:</strong>");
  });

  test("GitHub README opens with the same product promise and AMC wordmark", () => {
    const readme = read("README.md");
    const header = readme.slice(0, 2200);

    expect(header).toContain('src="website/og-card.png"');
    expect(header).toContain("Build an AI agent for work that gets audited");
    expect(header).toContain("Build, run and check AI agents for regulated work.");
    expect(header).not.toContain("Run one command");
    expect(header).toContain("Evidence over claims.");
    expect(header).not.toContain("img.shields.io/badge/🧭_AMC");
    const whitepaper = read("whitepaper/AMC_WHITEPAPER_v1.md");
    expect(whitepaper).toContain("Agent Maturity Compass (AMC) Framework");
    expect(whitepaper).not.toContain("Agent Maturity Certification (AMC) Framework");
  });

  test("GitHub Docs front door uses the same wordmark and product promise", () => {
    const docsIndex = read("docs/INDEX.md");
    const header = docsIndex.slice(0, 1200);

    expect(header).toContain('src="https://agentmaturity.co/og-card.png"');
    expect(header).toContain("Build an AI agent for work that gets audited");
    expect(header).toContain("Build, run and check AI agents for regulated work.");
    expect(header).not.toContain("Run one command");
    expect(header).toContain("Evidence over claims.");
  });

  test("dynamic Docs home uses the website adoption promise and terminal treatment", () => {
    const docs = read("website/docs/docs.js");
    const styles = read("website/docs/docs.css");

    expect(docs).toContain("Build an AI agent for work that gets audited");
    expect(docs).toContain("Build, run and check AI agents for regulated work.");
    expect(docs).not.toContain("Run one command");
    expect(docs).toContain("Evidence over claims.");
    // The source install is the current way in; the release installers are shown as the older 1.1.1 release.
    expect(docs).toContain("curl -fsSL https://agentmaturity.co/install-source.sh | sh");
    expect(docs).toContain("install the published 1.1.1 release");
    expect(docs).toContain("curl -fsSL https://agentmaturity.co/install.sh | sh");
    expect(docs).toContain("irm https://agentmaturity.co/install.ps1 | iex");
    expect(styles).toContain(".welcome-hero");
    expect(styles).toContain(".welcome-command");
  });

  test("every dynamically rendered document receives the AMC evidence masthead", () => {
    const docs = read("website/docs/docs.js");
    const styles = read("website/docs/docs.css");

    expect(docs).toContain('class="doc-brandline"');
    expect(docs).not.toContain("artifact valid ≠ evidence ready");
    expect(docs).toContain("Evidence over claims.");
    expect(styles).toContain(".doc-brandline");
    expect(styles).toContain(".doc-brandline-status");
  });

  test("standalone Docs pages use the AMC wordmark and dark surfaces", () => {
    for (const path of standaloneDocs) {
      const html = read(path);
      expect(html).toContain('amc<span class="brand-cursor">_</span> docs');
      expect(html).not.toContain('<span class="logo-icon">A</span>');
      expect(html).not.toMatch(/background:\s*#fff\b/i);
      expect(html).not.toContain("%230D6E6E");
      expect(html).toContain('shared.css?v=20260710c');
    }

    const shared = read("website/docs/shared.css");
    expect(shared).toContain(".brand-cursor");
    expect(shared).toContain("--teal: var(--green)");
    expect(shared).toMatch(/\.main\s*\{[^}]*min-width:\s*0;/s);
    expect(shared).toMatch(/\.step-content\s*\{[^}]*min-width:\s*0;/s);
    expect(shared).toMatch(/\.card\s*\{[^}]*min-width:\s*0;/s);
    expect(shared).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(shared).toMatch(/@media \(max-width: 860px\)[\s\S]*table\s*\{[^}]*overflow-x:\s*auto;/);
    expect(read("website/docs/compliance.html")).toContain("grid-template-columns: minmax(0, 1fr)");
  });

  test("public surfaces advertise the compiled pack registry consistently", () => {
    const sources = ["README.md", "website/index.html", "website/playground.html", "website/executive.html", "src/console/assets/app.js"];
    const publicSources = sources.map(read).join("\n");

    // P0-28: the registered count is a gen-counts marker (check:counts verifies its value), never a typed literal.
    for (const source of sources) expect(read(source), source).toContain("<!-- amc:count:assurancePacksRegistered -->");
    expect(publicSources).not.toMatch(/\b142(?:-pack|\s+(?:adversarial\s+)?(?:attack\s+)?(?:assurance\s+)?packs)\b/i);
    expect(publicSources).not.toMatch(/147\s+(?:adversarial\s+)?(?:attack\s+simulations|assurance packs|test suites)/i);
  });
});
