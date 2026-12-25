import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { classifyDocs, renderCounts } from "../scripts/check-docs-surface.mjs";

const root = process.cwd();
const BANNER = "> **Archived — historical, not current behaviour.**";
const G18_ARCHIVED = [
  "ECOSYSTEM_VIEW", "PAIRING_LAN_PWA", "COMPATIBILITY_OVERVIEW",
  "HOMEPAGE_TRUST_SIGNALS", "CONTENT_CALENDAR", "BENCHMARK_VULNERABLE_VS_HARDENED"
];

describe("docs surface register (G18)", () => {
  test("every Markdown file under docs/ has exactly one tier", async () => {
    const result = await classifyDocs(root);
    expect(result.errors).toEqual([]);
    expect(result.total).toBeGreaterThan(0);
  });

  test("DOCS_SURFACE.md carries the current tier counts", async () => {
    const result = await classifyDocs(root);
    expect(readFileSync(join(root, "docs/DOCS_SURFACE.md"), "utf8")).toContain(renderCounts(result));
  });

  test("consolidated duplicates live only in the archive, behind the banner", () => {
    const archiveIndex = readFileSync(join(root, "docs/archive/README.md"), "utf8");
    for (const id of G18_ARCHIVED) {
      expect(existsSync(join(root, `docs/${id}.md`)), id).toBe(false);
      expect(readFileSync(join(root, `docs/archive/${id}.md`), "utf8").startsWith(BANNER), id).toBe(true);
      expect(archiveIndex, id).toContain(`\`${id}.md\``);
    }
  });

  test("PAIRING.md carries the merged LAN and PWA guidance with the registered flag", () => {
    const pairing = readFileSync(join(root, "docs/PAIRING.md"), "utf8");
    expect(pairing).toContain("## LAN Mode");
    expect(pairing).toContain('<a id="installable-console-pwa"></a>\n\n## Installable app (PWA)');
    // `--ttl 10m` makes a code for a person; a code for a program takes `--ttl-min`.
    expect(pairing).toContain('amc pair create --agent-name "my-agent" --ttl-min 10');
    expect(pairing).not.toMatch(/--agent-name[^\n]*--ttl 10m/);
  });

  test("the docs process documents the local preview build step", () => {
    const process = readFileSync(join(root, "docs/DOCS_PROCESS.md"), "utf8");
    expect(process).toContain("npm run build:pages");
    expect(process).toContain("docs/content-manifest.json");
  });
});
