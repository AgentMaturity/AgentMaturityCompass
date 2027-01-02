import { existsSync, readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { describe, expect, test } from "vitest";

const docsScript = readFileSync(resolve(process.cwd(), "website/docs/docs.js"), "utf8");
const docsRoot = resolve(process.cwd(), "docs");

function declaredSet(name: string): Set<string> {
  const block = docsScript.match(new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\);`))?.[1] ?? "";
  return new Set(Array.from(block.matchAll(/'([^']+)'/g), match => match[1]));
}

const publicDocs = declaredSet("PUBLIC_DOC_IDS");
const internalDocs = declaredSet("INTERNAL_DOCS");
const publicRecords = declaredSet("SOURCE_RECORDS");
const allDocs = new Set(Array.from(
  (docsScript.match(/const ALL_DOCS = \[([\s\S]*?)\];/)?.[1] ?? "").matchAll(/'([^']+)'/g),
  match => match[1],
));

function localMarkdownLinks(markdown: string): string[] {
  const inline = Array.from(markdown.matchAll(/(?<!!)\[[^\]]+\]\(([^)]+)\)/g), match => match[1]);
  const references = Array.from(markdown.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm), match => match[1]);
  const html = Array.from(markdown.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["']/gi), match => match[1]);
  return [...inline, ...references, ...html]
    .map(value => value.trim().replace(/^<|>$/g, "").split(/\s+["']/u, 1)[0])
    .filter(Boolean);
}

function resolveGuideLink(sourceDoc: string, href: string): string | null {
  if (/^(?:https?:|mailto:|tel:|data:)/i.test(href) || href.startsWith("#")) return null;
  // This generated site entry is verified by publicDocsArtifact, including its
  // real index and declarations. Other relative non-guide paths still fail.
  if (href === "../api/") return null;
  const path = decodeURIComponent(href.split("#", 1)[0].split("?", 1)[0]).replaceAll("\\", "/");
  if (!path) return null;
  const resolved = posix.normalize(posix.join(posix.dirname(`${sourceDoc}.md`), path));
  if (publicRecords.has(posix.normalize("docs/" + resolved))) return null;
  if (resolved.startsWith("../") || !resolved.endsWith(".md")) return `INVALID:${resolved}`;
  return resolved.slice(0, -3);
}

describe("AMC public Docs graph", () => {
  test("allows the generated API entry without admitting arbitrary non-guide paths", () => {
    expect(resolveGuideLink("PACKAGE_API_REFERENCE", "../api/")).toBeNull();
    for (const path of ["../private/", "../api/private.md", "../api/../private/", "../API/"])
      expect(resolveGuideLink("PACKAGE_API_REFERENCE", path)).toMatch(/^INVALID:/);
  });
  test("published references identify real source files and stay outside the guide catalog", () => {
    expect(publicRecords.size).toBeGreaterThan(0);
    for (const path of publicRecords) {
      expect(path).toMatch(/^(?:docs\/deploy\/reference\/BACKUP_RESTORE\.md$|docs\/(?:adr|adapters|security|checks)\/|examples\/|sdk\/python\/README\.md$|tests\/(?:fixtures\/|integrationRecipes\.test\.ts$)|README\.md$)/);
      expect(path).not.toMatch(/\.\.|\\|[?#%]/);
      expect(existsSync(resolve(process.cwd(), path)), path).toBe(true);
      const id = path.replace(/^docs\//, "").replace(/\.md$/, "");
      expect(publicDocs.has(id) || internalDocs.has(id), id).toBe(false);
    }
    expect(resolveGuideLink("A4_FORGE", "adr/030-separate-reply-checker.md")).toBeNull();
    expect(resolveGuideLink("A4_FORGE", "adr/unknown.md")).not.toBeNull();
    expect(resolveGuideLink("A4_FORGE", "deploy/reference/BACKUP_RESTORE.md")).toBeNull();
    expect(resolveGuideLink("A4_FORGE", "deploy/reference/untested.md")).not.toBeNull();
    expect(resolveGuideLink("EVAL_SUITES", "../tests/fixtures/private.json")).toMatch(/^INVALID:/);
  });

  test("the public SDK shows the same paths and grants as the installed Python guide", () => {
    const table = (text: string) => text.match(/\| Task \| Python method \|[^\n]+(?:\n\|[^\n]+)+/)?.[0];
    const client = table(readFileSync(resolve("sdk/python/BRIDGE.md"), "utf8"));
    expect(client).toContain("/openai/v1/images/generations");
    expect(table(readFileSync(resolve(docsRoot, "SDK.md"), "utf8"))).toBe(client);
    for (const source of ["LEASES", "PROMPT_POLICY"]) {
      expect(readFileSync(resolve(docsRoot, source + ".md"), "utf8")).toContain("(SDK.md#speech-image-and-embedding-requests)");
    }
  });

  test("every promoted guide has a repository Markdown source", () => {
    expect(Array.from(publicDocs).filter(doc => !allDocs.has(doc))).toEqual([]);
    expect(Array.from(publicDocs).filter(doc => internalDocs.has(doc))).toEqual([]);
    const missing = Array.from(publicDocs)
      .filter(doc => !existsSync(resolve(docsRoot, `${doc}.md`)))
      .sort();

    expect(missing).toEqual([]);
  });

  test("every table row of a guide has the cells of its header", () => {
    // A bar inside a cell starts a new cell, also inside `code`, unless a backslash stands before it. The page drops the rest.
    const cells = (row: string) => row.trim().replace(/\\\|/g, "").replace(/^\||\|$/g, "").split("|").length;
    const broken: string[] = [];
    for (const source of [...publicDocs, "../README"]) {
      const markdown = readFileSync(resolve(docsRoot, `${source}.md`), "utf8");
      const lines = markdown.replace(/^( *)(```|~~~)[\s\S]*?^\1\2/gm, block => block.replace(/[^\n]/g, "")).split("\n");
      lines.forEach((line, rule) => {
        const header = lines[rule - 1];
        if (!header?.includes("|") || !/^ *\|? *:?-{2,}:? *(?:\| *:?-{2,}:? *)+\|? *$/.test(line)) return;
        for (let row = rule + 1; lines[row]?.includes("|"); row++) {
          if (cells(lines[row]!) !== cells(header)) broken.push(`${source}.md:${row + 1}`);
        }
      });
    }
    expect(broken).toEqual([]);
  });

  test("every local guide edge resolves to another promoted guide", () => {
    const defects: Array<{ source: string; href: string; target: string }> = [];

    for (const source of publicDocs) {
      const sourcePath = resolve(docsRoot, `${source}.md`);
      if (!existsSync(sourcePath)) continue;
      const markdown = readFileSync(sourcePath, "utf8");
      for (const href of localMarkdownLinks(markdown)) {
        const target = resolveGuideLink(source, href);
        if (target !== null && !publicDocs.has(target)) defects.push({ source, href, target });
      }
    }

    expect(defects).toEqual([]);
  });

  test("intentionally internal planning docs have no incoming public edges", () => {
    const inbound: Array<{ source: string; target: string }> = [];

    for (const source of publicDocs) {
      const sourcePath = resolve(docsRoot, `${source}.md`);
      if (!existsSync(sourcePath)) continue;
      for (const href of localMarkdownLinks(readFileSync(sourcePath, "utf8"))) {
        const target = resolveGuideLink(source, href);
        if (target && internalDocs.has(target)) inbound.push({ source, target });
      }
    }

    expect(inbound).toEqual([]);
  });

  test("linked user workflow guides are promoted instead of becoming dead ends", () => {
    const expected = [
      "AGENT_GUIDE",
      "ASSURANCE_LAB",
      "CLI_COMMAND_INVENTORY",
      "CONTROL_PROJECTION",
      "CONTROL_SIMULATION",
      "CUSTOM_ADAPTER",
      "DEPLOYMENT_OPTIONS",
      "DOMAIN_PROOF_LANE",
      "EXAMPLES_INDEX",
      "EXECUTIVE_OVERVIEW",
      "KEY_HISTORY",
      "PLATFORM_ENGINEER_QUICKSTART",
      "QUESTION_BANK",
      "SCORING_METHODOLOGY",
      "source-reviews/TRACE_EVALUATION_ARCHIVE",
      "SECURITY_COMPLIANCE_QUICKSTART",
      "SOLO_DEV_QUICKSTART",
    ];

    expect(expected.filter(doc => !publicDocs.has(doc))).toEqual([]);
  });

  test("every promoted guide appears in one category and the open category stays bounded", () => {
    const categoriesBlock = docsScript.match(/const CATEGORIES = \[([\s\S]*?)\n\];/)?.[1] ?? "";
    const categories = Array.from(
      categoriesBlock.matchAll(/name:\s*'([^']+)'[\s\S]*?docs:\s*\[([^\]]*)\]/g),
      match => ({
        name: match[1],
        docs: Array.from(match[2].matchAll(/'([^']+)'/g), docMatch => docMatch[1]),
      }),
    );
    const memberships = new Map(Array.from(publicDocs, doc => [doc, [] as string[]]));
    for (const category of categories) {
      for (const doc of category.docs) {
        if (publicDocs.has(doc)) memberships.get(doc)?.push(category.name);
      }
    }

    expect(Array.from(memberships).filter(([, groups]) => groups.length !== 1)).toEqual([]);
    expect(categories[0]?.docs.filter(doc => publicDocs.has(doc))).toHaveLength(10);
  });
  test("P2-08 key-provider navigation adds no unresolved public edge", () => {
    expect(publicDocs.has("KEY_PROVIDERS")).toBe(true);
    expect(allDocs.has("KEY_PROVIDERS")).toBe(true);
    expect(internalDocs.has("KEY_PROVIDERS")).toBe(false);
    expect(existsSync(resolve(docsRoot, "KEY_PROVIDERS.md"))).toBe(true);
    for (const source of ["HARDWARE_TRUST", "NOTARY", "VAULT"]) {
      expect(publicDocs.has(source), source).toBe(true);
      const links = localMarkdownLinks(readFileSync(resolve(docsRoot, `${source}.md`), "utf8"));
      expect(links.map(href => resolveGuideLink(source, href)), source).toContain("KEY_PROVIDERS");
    }
    const defects: Array<{ source: string; href: string; target: string }> = [];
    for (const source of publicDocs) {
      const path = resolve(docsRoot, `${source}.md`);
      if (!existsSync(path)) continue;
      for (const href of localMarkdownLinks(readFileSync(path, "utf8"))) {
        const target = resolveGuideLink(source, href);
        if (target !== null && !publicDocs.has(target)) defects.push({ source, href, target });
      }
    }
    // An existing MCP edge belongs to another item. Do not ignore any other source, href or target.
    expect(defects.filter(edge => !(edge.source === "MCP_SERVER"
      && edge.href === "MCP_INDUSTRY_PACKS.md" && edge.target === "MCP_INDUSTRY_PACKS"))).toEqual([]);
  });
});
