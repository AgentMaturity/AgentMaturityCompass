import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { frame } from "./site/frame.mjs";
import { sitemap } from "./site/sitemap.mjs";
import { writeGuides } from "./site/guides.mjs";
import { verifyPublishedInstallerVersion } from "./lib/published-installer-version.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");
const websiteRoot = resolve(repositoryRoot, "website");
const docsRoot = resolve(repositoryRoot, "docs");
const defaultOutput = resolve(repositoryRoot, "tmp/pages-site");
const manifestSchemaVersion = "2026-07-10";
const brandAssetManifestSchemaVersion = "2026-07-10";
const brandAssetDefinitions = [
  { package: "@fontsource/inter", version: "5.2.8", source: "files/inter-latin-400-normal.woff2", asset: "fonts/inter-latin-400-normal.woff2", kind: "font", family: "Inter", weight: 400 },
  { package: "@fontsource/inter", version: "5.2.8", source: "files/inter-latin-500-normal.woff2", asset: "fonts/inter-latin-500-normal.woff2", kind: "font", family: "Inter", weight: 500 },
  { package: "@fontsource/inter", version: "5.2.8", source: "files/inter-latin-600-normal.woff2", asset: "fonts/inter-latin-600-normal.woff2", kind: "font", family: "Inter", weight: 600 },
  { package: "@fontsource/inter", version: "5.2.8", source: "files/inter-latin-700-normal.woff2", asset: "fonts/inter-latin-700-normal.woff2", kind: "font", family: "Inter", weight: 700 },
  { package: "@fontsource/inter", version: "5.2.8", source: "files/inter-latin-800-normal.woff2", asset: "fonts/inter-latin-800-normal.woff2", kind: "font", family: "Inter", weight: 800 },
  { package: "@fontsource/inter", version: "5.2.8", source: "LICENSE", asset: "fonts/inter-OFL-1.1.txt", kind: "license" },
  { package: "@fontsource/space-mono", version: "5.2.9", source: "files/space-mono-latin-400-normal.woff2", asset: "fonts/space-mono-latin-400-normal.woff2", kind: "font", family: "Space Mono", weight: 400 },
  { package: "@fontsource/space-mono", version: "5.2.9", source: "files/space-mono-latin-700-normal.woff2", asset: "fonts/space-mono-latin-700-normal.woff2", kind: "font", family: "Space Mono", weight: 700 },
  { package: "@fontsource/space-mono", version: "5.2.9", source: "LICENSE", asset: "fonts/space-mono-OFL-1.1.txt", kind: "license" },
];

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function parseOutput(args) {
  const index = args.indexOf("--out");
  if (index === -1) return { output: defaultOutput, explicit: false };
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error("--out requires a directory path");
  return { output: resolve(repositoryRoot, value), explicit: true };
}

function assertSafeGuideId(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/.test(id)) {
    throw new Error(`Unsafe public Docs guide id: ${String(id)}`);
  }
}

function assertInside(parent, child, label) {
  const path = relative(parent, child);
  if (!path || path.startsWith(`..${sep}`) || path === ".." || isAbsolute(path)) {
    throw new Error(`${label} escapes ${parent}: ${child}`);
  }
}

function prepareOutput(output, explicit) {
  if (output === repositoryRoot || output === websiteRoot || output === docsRoot) {
    throw new Error(`Refusing to replace source directory: ${output}`);
  }
  if (explicit && existsSync(output) && readdirSync(output).length > 0) {
    throw new Error(`Explicit Pages output must be empty: ${output}`);
  }
  if (!explicit) rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
}

function copyWebsite(output) {
  const excluded = [
    resolve(websiteRoot, "api"),
    resolve(websiteRoot, "look/later.md"),
    resolve(websiteRoot, "brand-assets.json"),
    resolve(websiteRoot, "docs/content"),
    resolve(websiteRoot, "docs/vendor"),
    resolve(websiteRoot, "docs/content-manifest.json"),
    // Marked "Classification: Internal" and names a maintainer's local path; kept in the repository, never published.
    resolve(websiteRoot, "docs/competitive-analysis.md"),
    resolve(websiteRoot, "fonts"),
    // The 2026-11-14 redesign's styles and scripts. No published page loads them since the previous look came back;
    // tests and the station generator still read them from the repository.
    ...["home.css", "home.js", "pages.css", "pages.js", "docs-pages.css", "station-pages.css"].map(name => resolve(websiteRoot, name)),
  ];
  cpSync(websiteRoot, output, {
    recursive: true,
    filter(source) {
      return !excluded.some(path => source === path || source.startsWith(`${path}${sep}`));
    },
  });
}

export function validatePinnedPackageVersion(name, actual, expected) {
  if (actual !== expected) {
    throw new Error(`Pinned package version mismatch for ${name}: expected ${expected}, received ${actual}`);
  }
}

function copyBrandAssets(output) {
  const packageVersions = new Map();
  const seenAssets = new Set();
  return brandAssetDefinitions.map(definition => {
    if (seenAssets.has(definition.asset)) throw new Error(`Duplicate brand asset target: ${definition.asset}`);
    seenAssets.add(definition.asset);

    const packageRoot = resolve(repositoryRoot, "node_modules", definition.package);
    let actualVersion = packageVersions.get(definition.package);
    if (!actualVersion) {
      const packagePath = resolve(packageRoot, "package.json");
      if (!existsSync(packagePath)) throw new Error(`Pinned brand package is missing: ${definition.package}`);
      actualVersion = JSON.parse(readFileSync(packagePath, "utf8")).version;
      validatePinnedPackageVersion(definition.package, actualVersion, definition.version);
      packageVersions.set(definition.package, actualVersion);
    }

    const source = resolve(packageRoot, definition.source);
    assertInside(packageRoot, source, `Brand source ${definition.asset}`);
    if (!existsSync(source) || !statSync(source).isFile()) {
      throw new Error(`Pinned brand asset is missing: ${definition.package}/${definition.source}`);
    }
    const target = resolve(output, definition.asset);
    assertInside(output, target, `Brand target ${definition.asset}`);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    const bytes = readFileSync(source);
    return {
      package: definition.package,
      version: actualVersion,
      kind: definition.kind,
      ...(definition.family ? { family: definition.family, style: "normal", weight: definition.weight } : {}),
      source: `node_modules/${definition.package}/${definition.source}`,
      asset: definition.asset,
      bytes: bytes.byteLength,
      sha256: sha256(bytes),
    };
  });
}

/**
 * P1-01: copies spec/schemas/ to <out>/spec/schemas/, serves each schema at its own `$id` path too (the
 * external-evidence `$id` is standards/external-evidence/v1/schema.json), and renders the spec pages to HTML.
 */
export async function copySpec(output) {
  const specRoot = resolve(repositoryRoot, "spec");
  const indexPath = resolve(specRoot, "schemas/index.json");
  const index = JSON.parse(readFileSync(indexPath, "utf8"));
  const indexTarget = resolve(output, "spec/schemas/index.json");
  mkdirSync(dirname(indexTarget), { recursive: true });
  copyFileSync(indexPath, indexTarget);
  for (const row of index.schemas) {
    // A name is a file in v1/, or `v2/<file>` for a v2 record.
    const path = row.name.startsWith("v2/") ? row.name : `v1/${row.name}`;
    const source = resolve(specRoot, "schemas", path);
    assertInside(resolve(specRoot, "schemas"), source, `Schema ${row.name}`);
    const bytes = readFileSync(source);
    if (sha256(bytes) !== row.sha256) throw new Error(`spec/schemas/${path} does not match spec/schemas/index.json: run npm run gen:schemas`);
    const url = new URL(row.$id);
    if (url.origin !== "https://agentmaturity.co") throw new Error(`Schema $id is not served by this site: ${row.$id}`);
    for (const target of new Set([resolve(output, "spec/schemas", path), resolve(output, url.pathname.slice(1))])) {
      assertInside(output, target, `Schema target ${row.$id}`);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
  }
  const { marked } = await import(pathToFileURL(resolve(repositoryRoot, "node_modules/marked/lib/marked.esm.js")).href);
  const pages = specPages(specRoot);
  for (const [source, target] of pages) {
    const markdown = readFileSync(resolve(specRoot, source), "utf8");
    const title = escapeHtml(/^# (.+)$/m.exec(markdown)?.[1] ?? "AMC specification");
    const html = rewriteSpecLinks(marked.parse(markdown), source, pages);
    const file = resolve(output, "spec", target);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, renderSpecPage(html, title, target), "utf8");
  }
  return index.schemas.map(row => row.$id);
}

const escapeHtml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const specStyle = `body{margin:0;background:var(--amc-bg);color:var(--amc-text);font:16px/1.65 var(--amc-font-sans)}
.spec-header{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center;padding:14px 16px;border-bottom:1px solid var(--amc-border);font-size:.9rem}
.spec-header a{color:var(--amc-accent);text-decoration:none}.spec-header a:first-child{color:var(--amc-text);font-weight:700}
main{max-width:880px;margin:0 auto;padding:24px 16px 64px}
a{color:var(--amc-accent)}a:focus-visible{outline:2px solid var(--amc-accent);outline-offset:2px}
h1,h2,h3,h4{line-height:1.25;margin:1.6em 0 .6em}h1{font-size:2rem;margin-top:.4em}
code,pre{font-family:var(--amc-font-mono);font-size:.85em}
:not(pre)>code{background:var(--amc-card);padding:.1em .3em;border-radius:4px;overflow-wrap:anywhere}
p,li{overflow-wrap:anywhere}
.spec-scroll{overflow-x:auto;margin:1em 0}
pre{margin:0;padding:12px 14px;background:var(--amc-panel);border:1px solid var(--amc-border);border-radius:6px}
table{border-collapse:collapse;font-size:.9rem}th,td{padding:6px 10px;border:1px solid var(--amc-border);text-align:left;vertical-align:top}th{background:var(--amc-panel)}
blockquote{margin:1em 0;padding:.2em 1em;border-left:3px solid var(--amc-accent-deep);color:var(--amc-muted)}`;

const decodeEntities = (text) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

/** GitHub-style heading anchors (lowercase, punctuation dropped, spaces to hyphens, -1/-2 for repeats), so links like README.md#licence resolve. */
export function addHeadingIds(html) {
  const seen = new Map();
  return html.replace(/<h([1-6])>([\s\S]*?)<\/h\1>/g, (_whole, level, inner) => {
    const base = decodeEntities(inner.replace(/<[^>]+>/g, "")).trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}\- _]/gu, "").replace(/ /g, "-");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    const id = count === 0 ? base : `${base}-${count}`;
    return `<h${level} id="${escapeHtml(id).replace(/"/g, "&quot;")}">${inner}</h${level}>`;
  });
}

/** One spec page in the site's shell: brand fonts and colours, a way back to the site and the spec index, scrollable code and tables. */
export function renderSpecPage(bodyHtml, title, target) {
  const depth = target.split("/").length - 1;
  const root = "../".repeat(depth + 1);
  const { head, top, foot } = frame("spec/" + target, root);
  const specIndex = `${"../".repeat(depth)}index.html`;
  // The first prose paragraph, skipping short status lines such as "Status: normative.".
  const paragraphs = Array.from(bodyHtml.matchAll(/<p>([\s\S]*?)<\/p>/g),
    (match) => decodeEntities(match[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim());
  const plain = paragraphs.find((text) => text.length >= 40) ?? `${decodeEntities(title)}, from the AMC specification (draft).`;
  const description = plain.length > 160 ? `${plain.slice(0, 157).trimEnd()}...` : plain;
  const attr = (text) => escapeHtml(text).replace(/"/g, "&quot;");
  const url = `https://agentmaturity.co/spec/${target === "index.html" ? "" : target}`;
  const body = addHeadingIds(bodyHtml)
    .replace(/<pre>[\s\S]*?<\/pre>/g, (block) => `<div class="spec-scroll">${block}</div>`)
    .replace(/<table>[\s\S]*?<\/table>/g, (block) => `<div class="spec-scroll">${block}</div>`);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | AMC specification</title>
<meta name="description" content="${attr(description)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article"><meta property="og:title" content="${title.replace(/"/g, "&quot;")}"><meta property="og:description" content="${attr(description)}">
<meta property="og:url" content="${url}"><meta property="og:image" content="https://agentmaturity.co/og-card.png">
<link rel="icon" href="${root}amc-logo.png" type="image/png">
<link rel="stylesheet" href="${root}brand.css"><style>${specStyle}</style>${head}
<link rel="stylesheet" href="${root}look/reading.css"></head>
<body class="o-world reading"><a class="skip-link" href="#main-content">Skip to content</a>${top}
<header class="spec-header"><a href="${root}">Agent Maturity Compass</a><a href="${specIndex}">Specification</a><a href="${root}docs/">Docs</a></header>
<main id="main-content" tabindex="-1">
${body}</main>${foot}</body></html>
`;
}

/** P1-30: every spec page rendered under /spec/: [source under spec/, target under <out>/spec/]. */
export function specPages(specRoot) {
  const pages = new Map([["README.md", "index.html"], ["ACCEPTANCE_RULES.md", "acceptance-rules.html"], ["CHANGELOG.md", "changelog.html"]]);
  for (const dir of ["core", "annex", "rfcs"]) {
    const full = resolve(specRoot, dir);
    if (!existsSync(full)) continue;
    for (const name of readdirSync(full).filter((file) => file.endsWith(".md")).sort()) {
      pages.set(`${dir}/${name}`, `${dir}/${name === "README.md" ? "index.html" : name.replace(/\.md$/, ".html")}`);
    }
  }
  return pages;
}

/** Relative links to a rendered spec page point at its HTML; other repository files point at GitHub. */
export function rewriteSpecLinks(html, source, pages) {
  return html.replace(/href="([^"#:]+?\.md)(#[^"]*)?"/g, (_whole, href, hash = "") => {
    const target = new URL(href, `https://spec.invalid/${source}`).pathname.slice(1);
    const page = pages.get(target);
    if (page) return `href="${relative(dirname(`/${pages.get(source)}`), `/${page}`) || page}${hash}"`;
    return `href="https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/spec/${target}${hash}"`;
  });
}

async function readDocsBuildManifest() {
  delete globalThis.AMC_DOCS_BUILD_MANIFEST;
  await import(`${pathToFileURL(resolve(websiteRoot, "docs/docs.js")).href}?pages-build=${Date.now()}`);
  const manifest = globalThis.AMC_DOCS_BUILD_MANIFEST;
  delete globalThis.AMC_DOCS_BUILD_MANIFEST;
  if (!manifest || !Array.isArray(manifest.publicDocs) || !Array.isArray(manifest.internalDocs)) {
    throw new Error("website/docs/docs.js did not expose AMC_DOCS_BUILD_MANIFEST");
  }
  return manifest;
}

export function validateGuideSets(publicDocs, internalDocs) {
  const seen = new Set();
  const internal = new Set(internalDocs);
  for (const id of publicDocs) {
    assertSafeGuideId(id);
    if (seen.has(id)) throw new Error(`Duplicate public Docs guide id: ${id}`);
    if (internal.has(id)) throw new Error(`Internal guide cannot be public: ${id}`);
    seen.add(id);
  }
  if (seen.size === 0) throw new Error("Public Docs guide manifest is empty");
}

function copyRenderer(output) {
  const packagePath = resolve(repositoryRoot, "node_modules/marked/package.json");
  const sourcePath = resolve(repositoryRoot, "node_modules/marked/lib/marked.umd.js");
  if (!existsSync(packagePath) || !existsSync(sourcePath)) {
    throw new Error("Pinned marked renderer is missing; run pnpm install --frozen-lockfile before build:pages");
  }
  const pkg = JSON.parse(readFileSync(packagePath, "utf8"));
  const asset = "vendor/marked.min.js";
  const target = resolve(output, "docs", asset);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(sourcePath, target);
  const bytes = readFileSync(sourcePath);
  return {
    package: "marked",
    version: pkg.version,
    asset,
    bytes: bytes.byteLength,
    sha256: sha256(bytes),
  };
}

function copyGuides(output, publicDocs) {
  return publicDocs.map(id => {
    const source = resolve(docsRoot, `${id}.md`);
    assertInside(docsRoot, source, `Guide ${id}`);
    if (!existsSync(source) || !statSync(source).isFile()) {
      throw new Error(`Public Docs source is missing: docs/${id}.md`);
    }
    const asset = `content/${id}.md`;
    const target = resolve(output, "docs", asset);
    assertInside(resolve(output, "docs/content"), target, `Guide asset ${id}`);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    const bytes = readFileSync(source);
    return {
      id,
      source: `docs/${id}.md`,
      asset,
      bytes: bytes.byteLength,
      sha256: sha256(bytes),
    };
  });
}

function sourceRevision() {
  const revision = process.env.GITHUB_SHA || null;
  if (revision !== null && !/^[0-9a-f]{40}$/i.test(revision)) {
    throw new Error("GITHUB_SHA must be a 40-character hexadecimal commit id");
  }
  return revision;
}

// D-12 (AMC-1543): the TypeDoc reference was never reviewed, so Pages leaves it out unless explicitly asked for.
export async function buildPagesSite({ output = defaultOutput, explicit = false,
  apiReference = process.env.AMC_PAGES_API_REFERENCE === "1" } = {}) {
  // A source version bump must not deploy installer URLs for unpublished assets.
  verifyPublishedInstallerVersion(repositoryRoot);
  const resolvedOutput = resolve(output);
  prepareOutput(resolvedOutput, explicit);
  copyWebsite(resolvedOutput);
  const swagger = resolve(resolvedOutput, "look/swagger");
  mkdirSync(swagger, { recursive: true });
  for (const name of ["swagger-ui.css", "swagger-ui-bundle.js", "swagger-ui-bundle.js.LICENSE.txt", "LICENSE"]) {
    copyFileSync(resolve(repositoryRoot, "node_modules/swagger-ui-dist", name), resolve(swagger, name));
  }

  const buildManifest = await readDocsBuildManifest();
  const publicDocs = [...buildManifest.publicDocs].sort();
  const internalDocs = [...buildManifest.internalDocs].sort();
  validateGuideSets(publicDocs, internalDocs);

  const revision = sourceRevision();
  const renderer = copyRenderer(resolvedOutput);
  const guides = copyGuides(resolvedOutput, publicDocs);
  writeGuides(resolvedOutput, publicDocs, addHeadingIds);
  const search = Buffer.from(JSON.stringify(Object.fromEntries(guides.map(({ id, asset }) =>
    [id, readFileSync(resolve(resolvedOutput, "docs", asset), "utf8").toLowerCase().replace(/\s+/g, " ")]
  ))));
  writeFileSync(resolve(resolvedOutput, "docs/content/search.json"), search);
  const manifest = {
    schemaVersion: manifestSchemaVersion,
    sourceRevision: revision,
    guideCount: guides.length,
    search: { bytes: search.byteLength, sha256: sha256(search) },
    renderer,
    guides,
  };
  const manifestPath = resolve(resolvedOutput, "docs/content-manifest.json");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  await copySpec(resolvedOutput);
  writeFileSync(resolve(resolvedOutput, "sitemap.xml"), sitemap(resolvedOutput));

  const brandAssets = copyBrandAssets(resolvedOutput);
  const brandManifest = {
    schemaVersion: brandAssetManifestSchemaVersion,
    sourceRevision: revision,
    assetCount: brandAssets.length,
    assets: brandAssets,
  };
  const brandManifestPath = resolve(resolvedOutput, "brand-assets.json");
  writeFileSync(brandManifestPath, `${JSON.stringify(brandManifest, null, 2)}\n`, "utf8");

  if (!apiReference) {
    return { output: resolvedOutput, manifestPath, manifest, brandManifestPath, brandManifest, apiOutput: null };
  }
  // The reference is built from the public source entries into this same staged
  // artifact, never copied from a possibly stale website/api directory.
  const apiOutput = resolve(resolvedOutput, "api");
  // Invoke the pinned renderer directly so the timeout owns it, rather than
  // TypeDoc's bin launcher which forks another process.
  // TypeDoc only discovers .git directories, not linked-worktree .git files.
  // Its entry points share src/ as their source root. Keep module names stable
  // while supplying the repository-relative path in explicitly pinned links.
  // (--basePath would root {path} at the repository too, but it renames every
  // module page.) The src/ prefix holds only while every entry point is under
  // src/, so an entry point outside it refuses the build instead of linking wrong.
  const typeDocOptions = JSON.parse(readFileSync(resolve(repositoryRoot, "typedoc.json"), "utf8"));
  const outsideSrc = typeDocOptions.entryPoints.filter((entry) => !entry.startsWith("src/"));
  if (revision && outsideSrc.length > 0) {
    throw new Error(`TypeDoc source links assume entry points under src/; move or re-root: ${outsideSrc.join(", ")}`);
  }
  execFileSync(process.execPath, [resolve(repositoryRoot, "node_modules/typedoc/dist/cli.js"),
    "--options", resolve(repositoryRoot, "typedoc.json"), "--out", apiOutput,
    "--json", resolve(apiOutput, "reflection.json"),
    ...(revision ? ["--gitRevision", revision, "--disableGit", "--sourceLinkTemplate",
      typeDocOptions.sourceLinkTemplate.replace("{path}", "src/{path}")] : [])],
  { cwd: repositoryRoot, stdio: "inherit", timeout: 300_000 });

  return { output: resolvedOutput, manifestPath, manifest, brandManifestPath, brandManifest, apiOutput };
}

async function main() {
  const { output, explicit } = parseOutput(process.argv.slice(2));
  const result = await buildPagesSite({ output, explicit });
  process.stdout.write(`Pages artifact built: ${result.output} (${result.manifest.guideCount} public guides)\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
