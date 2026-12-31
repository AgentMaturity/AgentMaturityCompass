import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { afterAll, describe, expect, test } from "vitest";
import { pnpmIntegrityFor } from "./helpers/pnpmLock.js";

const root = process.cwd();
const docsScript = readFileSync(resolve(root, "website/docs/docs.js"), "utf8");
const publicBlock = docsScript.match(/const PUBLIC_DOC_IDS = new Set\(\[([\s\S]*?)\]\);/)?.[1] ?? "";
const publicDocs = Array.from(publicBlock.matchAll(/'([^']+)'/g), match => match[1]).sort();
const buildScript = resolve(root, "scripts/build-pages-site.mjs");
const temporaryRoots: string[] = [];
const revision = "0123456789abcdef0123456789abcdef01234567";
const expectedFontAssets = [
  "inter-latin-400-normal.woff2",
  "inter-latin-500-normal.woff2",
  "inter-latin-600-normal.woff2",
  "inter-latin-700-normal.woff2",
  "inter-latin-800-normal.woff2",
  "inter-OFL-1.1.txt",
  "space-mono-latin-400-normal.woff2",
  "space-mono-latin-700-normal.woff2",
  "space-mono-OFL-1.1.txt",
];

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function filesUnder(directory: string): string[] {
  if (!existsSync(directory)) return [];
  const files: string[] = [];
  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = resolve(current, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) files.push(relative(directory, path).replaceAll("\\", "/"));
    }
  };
  visit(directory);
  return files.sort();
}

function buildArtifact(env: Record<string, string> = {}): string {
  const output = mkdtempSync(join(tmpdir(), "amc-pages-artifact-"));
  temporaryRoots.push(output);
  const { AMC_PAGES_API_REFERENCE: _unset, ...inherited } = process.env;
  const result = spawnSync(process.execPath, [buildScript, "--out", output], {
    cwd: root,
    encoding: "utf8",
    env: { ...inherited, GITHUB_SHA: revision, ...env },
  });
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  return output;
}

afterAll(() => {
  for (const directory of temporaryRoots) rmSync(directory, { recursive: true, force: true });
}, 120_000);

describe("public Docs Pages artifact", () => {
  test("all guides have one menu entry and body search works before opening a guide", async () => {
    const output = buildArtifact();
    const requests: string[] = [];
    const fetch = async (url: string) => {
      requests.push(url);
      return new Response(readFileSync(join(output, "docs", url)));
    };
    const api = runInNewContext(docsScript + `
      ({ menu: PUBLIC_CATEGORIES.flatMap(c => c.docs), warm: preloadSearchIndex,
        matches: term => searchIndex.filter(row => row.content.includes(term)).map(row => row.doc),
        opened: () => Object.keys(docCache) })`, { fetch, crypto: globalThis.crypto, TextDecoder });
    expect([...api.menu].sort()).toEqual(publicDocs);
    await api.warm();
    expect([...api.matches("revocation list signature")]).toContain("CONSOLE");
    expect([...api.matches("watch tool calls")]).toContain("CONNECT");
    expect(api.opened()).toHaveLength(0);
    expect(requests).toEqual(["./content-manifest.json", "./content/search.json"]);
    writeFileSync(join(output, "docs/content/search.json"), "{}");
    await expect(runInNewContext(docsScript + "\npreloadSearchIndex()", { fetch, crypto: globalThis.crypto, TextDecoder })).rejects.toThrow(/integrity/);
  }, 120000);

  test("points source records to this build's revision, or names the file for an unversioned preview", () => {
    const render = runInNewContext(docsScript + `
      ((revision, href) => {
        sourceRevision = revision;
        const link = { href, dataset: {}, textContent: "Source", getAttribute: () => href,
          replaceWith(...parts) { this.parts = parts.map(value => value.textContent || value); },
          removeAttribute(name) { delete this[name]; }, setAttribute(name, value) { this[name] = value; } };
        rewriteRenderedGuideLinks({ querySelectorAll: () => [link] }, "adapters/pi");
        return link;
      })`, { URL, document: { createElement: () => ({}) } });
    const base = "https://github.com/AgentMaturity/AgentMaturityCompass/";
    expect(render(revision, "./manifests/pi.json#schema").href)
      .toBe(base + "blob/" + revision + "/docs/adapters/manifests/pi.json#schema");
    expect(render(revision, "./manifests").href).toBe(base + "tree/" + revision + "/docs/adapters/manifests");
    expect(render(revision, base + "blob/main/examples/frameworks/README.md#case").href)
      .toBe(base + "blob/" + revision + "/examples/frameworks/README.md#case");
    expect(render(revision, base + "blob/previous/examples/frameworks/README.md").href)
      .toBe(base + "blob/previous/examples/frameworks/README.md");
    expect(render(null, "./manifests/pi.json").parts.join("")).toBe("Source (local source file docs/adapters/manifests/pi.json)");
    expect(render(revision, "./manifests/internal.json").href).toBeUndefined();
    expect(render(revision, "./manifests/pi.json?other=1").href).toBeUndefined();
  });

  test("uses only same-origin runtime inputs and a lockfile-pinned renderer", () => {
    const html = readFileSync(resolve(root, "website/docs/index.html"), "utf8");
    const script = readFileSync(resolve(root, "website/docs/docs.js"), "utf8");
    const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));


    expect(html).toContain('href="read/INDEX.html">AMC documentation</a>');
    expect(html).toContain('href="read/RUNTIME_SDK.html">Runtime SDK</a>');
    expect(html).toContain('href="read/START_HERE.html">Start with AMC</a>');
    expect(html).toContain('href="read/FIRST_FIVE_MINUTES.html">Your first five minutes with AMC</a>');
    expect([...html.matchAll(/<summary><h3>([^<]+) <span class="sidebar-count">/g)].map(m => m[1]))
      .toEqual(["Start", "Chat", "Work in a folder", "Connect AIs and tools", "Give rules", "Build an agent", "Show an auditor", "Run AMC for a firm", "Everything else"]);
    expect([...html.matchAll(/<a id="[^"]+" data-doc="([^"]+)"/g)].map(m => m[1]).sort()).toEqual(publicDocs);
    expect(html).not.toMatch(/>\w+\.md — |<summary><h3>\d\d /);
    expect(html).toContain('src="vendor/marked.min.js"');
    expect(html).toContain('src="docs.js?v=17"');
    expect(html).not.toContain("cdn.jsdelivr.net");
    expect(script).toContain("./content/");
    expect(script).toContain("./content-manifest.json");
    expect(script).not.toContain("raw.githubusercontent.com");
    expect(pkg.devDependencies.marked).toMatch(/^\d+\.\d+\.\d+$/);
    // The bundled renderer stays pinned to the exact declared version with an
    // integrity hash, so a swapped marked build fails here.
    expect(
      pnpmIntegrityFor("marked", String(pkg.devDependencies.marked), root),
      `marked@${pkg.devDependencies.marked} pinned with an integrity hash`
    ).not.toBeNull();
  });

  test("builds a deterministic allowlisted artifact with source, renderer, and font hashes", () => {
    expect(existsSync(buildScript)).toBe(true);
    const first = buildArtifact();
    const second = buildArtifact();
    const firstManifestPath = resolve(first, "docs/content-manifest.json");
    const secondManifestPath = resolve(second, "docs/content-manifest.json");
    const firstManifestRaw = readFileSync(firstManifestPath, "utf8");
    const secondManifestRaw = readFileSync(secondManifestPath, "utf8");
    const manifest = JSON.parse(firstManifestRaw);

    expect(firstManifestRaw).toBe(secondManifestRaw);
    expect(manifest.schemaVersion).toBe("2026-07-10");
    expect(manifest.sourceRevision).toBe(revision);
    // The promotion allowlist owns the count; exact IDs and bytes remain checked.
    expect(publicDocs.length).toBeGreaterThan(0);
    expect(new Set(publicDocs).size).toBe(publicDocs.length);
    expect(manifest.guideCount).toBe(publicDocs.length);
    expect(manifest.guides.map((guide: { id: string }) => guide.id)).toEqual(publicDocs);
    expect(new Set(manifest.guides.map((guide: { id: string }) => guide.id)).size).toBe(publicDocs.length);

    for (const guide of manifest.guides as Array<{ id: string; source: string; asset: string; bytes: number; sha256: string }>) {
      const sourcePath = resolve(root, guide.source);
      const assetPath = resolve(first, "docs", guide.asset);
      const source = readFileSync(sourcePath);
      const asset = readFileSync(assetPath);
      expect(asset.equals(source), guide.id).toBe(true);
      expect(guide.bytes, guide.id).toBe(source.byteLength);
      expect(guide.sha256, guide.id).toBe(sha256(source));
    }

    const rendererPath = resolve(first, "docs", manifest.renderer.asset);
    const renderer = readFileSync(rendererPath);
    expect(manifest.renderer.package).toBe("marked");
    expect(manifest.renderer.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.renderer.bytes).toBe(renderer.byteLength);
    expect(manifest.renderer.sha256).toBe(sha256(renderer));
    expect(statSync(rendererPath).isFile()).toBe(true);

    const deployedMarkdown = filesUnder(resolve(first, "docs/content")).filter(path => path.endsWith(".md"));
    expect(deployedMarkdown).toHaveLength(publicDocs.length);
    expect(deployedMarkdown).not.toContain("FULL_MODULE_ROADMAP.md");
    expect(deployedMarkdown).not.toContain("IMPLEMENTATION_REALITY_MAP.md");
    expect(deployedMarkdown).not.toContain("OSS_ADOPTION_ROADMAP.md");
    expect(existsSync(resolve(first, "docs/competitive-analysis.md"))).toBe(false);
    const scoringMethodology = readFileSync(resolve(first, "docs/content/SCORING_METHODOLOGY.md"), "utf8");
    expect(scoringMethodology).toMatch(/\[G5 qualification receipt on GitHub\]\(https:\/\/github\.com\/AgentMaturity\/AgentMaturityCompass\/blob\/[\da-f]{40}\/qualification\/2026-12-01-P1-07\/README\.md\)/);
    // Nothing internal reaches the public site: no internal classification marker, no maintainer-local path.
    for (const file of filesUnder(first).filter(path => /\.(?:html|md|js|json|txt|xml|yaml|css)$/.test(path))) {
      const text = readFileSync(resolve(first, file), "utf8");
      expect(text, file).not.toMatch(/\/Users\/[A-Za-z]/);
      expect(text, file).not.toMatch(/Classification:\**\s*Internal/i);
    }
    // The options of a command stand one below the other: a line break in a table is a break, not text.
    const inventory = readFileSync(resolve(first, "docs/read/CLI_COMMAND_INVENTORY.html"), "utf8");
    expect(inventory).toContain("</code><br><code>");
    expect(inventory).not.toContain("&lt;br&gt;");
    expect(inventory).toContain(" AMC_<wbr>PACK_<wbr>PUBLISH_<wbr>TOKEN ");
    // A link to a page of this site stays on this site, and a long name in a table may break after its underscores.
    const surfaces = readFileSync(resolve(first, "docs/read/API_SURFACES.html"), "utf8");
    expect(surfaces).toContain('<a href="../../openapi.yaml">downloadable contract</a>');
    expect(surfaces).toContain("<code>AMC_<wbr>RECORDS_<wbr>BUSY</code>");
    expect(readFileSync(resolve(first, "docs/read/STANDALONE_VERIFIER.html"), "utf8")).toContain('<a href="../../verify.html">');
    expect(existsSync(resolve(root, "website/docs/content"))).toBe(false);
    expect(existsSync(resolve(root, "website/docs/vendor"))).toBe(false);

    const checked = spawnSync(process.execPath, ["scripts/check-website.mjs", first], { cwd: root, encoding: "utf8" });
    expect(checked.status, checked.stderr).toBe(0);
    expect(existsSync(resolve(first, "look/later.md"))).toBe(false);
    const sitemap = readFileSync(resolve(first, "sitemap.xml"), "utf8");
    for (const id of publicDocs) {
      expect(sitemap).toContain("/docs/read/" + id + ".html</loc>");
      expect(existsSync(resolve(first, "docs/read/" + id + ".html"))).toBe(true);
    }
    const builtHtml = readFileSync(resolve(first, "docs/index.html"), "utf8");
    const builtScript = readFileSync(resolve(first, "docs/docs.js"), "utf8");
    expect(builtHtml).not.toContain("cdn.jsdelivr.net");
    expect(builtScript).not.toContain("raw.githubusercontent.com");
    // D-12: the unreviewed TypeDoc reference is left out and unlinked unless AMC_PAGES_API_REFERENCE=1.
    expect(builtHtml).not.toContain('href="../api/"');
    expect(existsSync(resolve(first, "api"))).toBe(false);
    expect(readFileSync(resolve(first, "docs/content/PACKAGE_API_REFERENCE.md"), "utf8")).not.toContain("](../api/)");
    const withApi = buildArtifact({ AMC_PAGES_API_REFERENCE: "1" });
    const apiHtml = readFileSync(resolve(withApi, "api/index.html"), "utf8");
    expect(apiHtml).toContain("Agent Maturity Compass API");
    expect(apiHtml).toContain("Find exported functions, classes and types");
    expect(apiHtml).not.toContain('href="media/api"');
    // TypeDoc's aggregate summary omits these exported provider interfaces.
    // Keep useful inline inheritance and avoid links to missing summary anchors.
    for (const provider of ["AnthropicMessages", "GeminiGenerateContent", "LocalChat", "OpenAIAudioSpeech",
      "OpenAIChat", "OpenAIEmbeddings", "OpenAIImages", "OpenAIResponses", "OpenRouterChat", "XAIChat"]) {
      const page = readFileSync(resolve(withApi, `api/interfaces/index.${provider}Payload.html`), "utf8");
      expect(page).toContain('class="tsd-hierarchy"');
      expect(page).not.toContain("hierarchy.html#");
    }
    const reflection = JSON.parse(readFileSync(resolve(withApi, "api/reflection.json"), "utf8"));
    expect(reflection.children.length).toBeGreaterThan(0);
    const entryPoints = JSON.parse(readFileSync(resolve(root, "typedoc.json"), "utf8")).entryPoints as string[];
    const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
    const publicSources = Object.values(pkg.exports as Record<string, { types: string }>).map(entry =>
      entry.types.replace(/^\.\/dist\//, "src/").replace(/\.d\.ts$/, ".ts"));
    expect([...entryPoints].sort()).toEqual(publicSources.sort());
    const serialized = JSON.stringify(reflection);
    for (const symbol of ["initWorkspace", "InitWorkspaceOptions", "AMCNativeClient"]) expect(serialized).toContain(`"name":"${symbol}"`);
    expect(serialized).toContain(`/blob/${revision}/`);
    const sourceUrls = [...serialized.matchAll(/"url":"([^"]+)"/g)].map(match => match[1]!);
    for (const source of ["src/workspace.ts", "src/adapters/pi/amcPiExtension.ts"]) {
      expect(sourceUrls.some(url => url.startsWith(`https://github.com/AgentMaturity/AgentMaturityCompass/blob/${revision}/${source}#L`)), source).toBe(true);
    }
    expect(pnpmIntegrityFor("typedoc", String(pkg.devDependencies.typedoc), root)).not.toBeNull();
    const initPage = readFileSync(resolve(withApi, "api/functions/index.initWorkspace.html"), "utf8");
    expect(initPage).toContain("interfaces/index.InitWorkspaceOptions.html");
    expect(initPage).not.toContain("This barrel is the contract");

    // The same pair of complete builds owns both Docs and font artifact checks.
    const firstBrandRaw = readFileSync(resolve(first, "brand-assets.json"));
    const secondBrandRaw = readFileSync(resolve(second, "brand-assets.json"));
    const brandManifest = JSON.parse(firstBrandRaw.toString("utf8"));

    expect(firstBrandRaw.equals(secondBrandRaw)).toBe(true);
    expect(brandManifest.schemaVersion).toBe("2026-07-10");
    expect(brandManifest.sourceRevision).toBe(revision);
    expect(brandManifest.assetCount).toBe(9);
    expect(brandManifest.assets.map((asset: { asset: string }) => asset.asset)).toEqual(
      expectedFontAssets.map(asset => `fonts/${asset}`),
    );

    for (const asset of brandManifest.assets as Array<{
      asset: string;
      bytes: number;
      kind: "font" | "license";
      package: string;
      sha256: string;
      source: string;
      version: string;
    }>) {
      const source = readFileSync(resolve(root, asset.source));
      const staged = readFileSync(resolve(first, asset.asset));
      expect(staged.equals(source), asset.asset).toBe(true);
      expect(asset.bytes, asset.asset).toBe(source.byteLength);
      expect(asset.sha256, asset.asset).toBe(sha256(source));
      expect(asset.package).toMatch(/^@fontsource\/(?:inter|space-mono)$/);
      expect(asset.version).toMatch(/^5\.2\.(?:8|9)$/);
      expect(asset.kind).toBe(asset.asset.endsWith(".woff2") ? "font" : "license");
    }

    expect(readdirSync(resolve(first, "fonts")).sort()).toEqual([...expectedFontAssets].sort());
    expect(existsSync(resolve(root, "website/fonts"))).toBe(false);
    expect(readFileSync(resolve(first, "brand.css"), "utf8")).not.toMatch(/fonts\.(?:googleapis|gstatic)\.com/);
  }, 300_000);

  test("rejects unsafe, duplicate, internal, and destructive build inputs", async () => {
    const { validateGuideSets } = await import("../scripts/build-pages-site.mjs") as {
      validateGuideSets(publicDocs: string[], internalDocs: string[]): void;
    };
    expect(() => validateGuideSets(["../private"], [])).toThrow("Unsafe public Docs guide id");
    expect(() => validateGuideSets(["INDEX", "INDEX"], [])).toThrow("Duplicate public Docs guide id");
    expect(() => validateGuideSets(["FULL_MODULE_ROADMAP"], ["FULL_MODULE_ROADMAP"])).toThrow("Internal guide cannot be public");

    const output = mkdtempSync(join(tmpdir(), "amc-pages-nonempty-"));
    temporaryRoots.push(output);
    writeFileSync(resolve(output, "keep.txt"), "do not delete\n", "utf8");
    const result = spawnSync(process.execPath, [buildScript, "--out", output], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GITHUB_SHA: revision },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Explicit Pages output must be empty");
    expect(readFileSync(resolve(output, "keep.txt"), "utf8")).toBe("do not delete\n");
  });

  test("keeps manifest-bound Docs assets network-first through the root service worker", () => {
    const worker = readFileSync(resolve(root, "website/sw.js"), "utf8");
    expect(worker).toContain("const CACHE_NAME = 'amc-v13'");
    expect(worker).toContain("url.pathname === '/docs/content-manifest.json'");
    expect(worker).toContain("url.pathname.startsWith('/docs/content/')");
    expect(worker).toContain("url.pathname.startsWith('/docs/vendor/')");
    expect(worker).toContain("event.request.destination === 'script'");
    expect(worker).toContain("event.request.destination === 'style'");
    expect(worker).toMatch(/if \(docsIntegrityAsset \|\| releaseShellAsset\)[\s\S]*fetch\(event\.request\)[\s\S]*caches\.match\(event\.request\)/);
  });
});
