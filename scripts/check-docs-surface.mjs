#!/usr/bin/env node
// G18: every Markdown file under docs/ has exactly one tier in docs/docs-surface.json, so new top-level docs are a
// deliberate choice (publish it in website/docs/docs.js or register it) and the tier counts in DOCS_SURFACE.md stay true.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { repositoryDocFiles } from "./lib/repository-doc-files.mjs";

const TIERS = ["guide", "internal", "reference", "record", "archive"];
const START = "<!-- amc:docs-surface -->";
const END = "<!-- /amc:docs-surface -->";

function markdownFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...markdownFiles(full));
    else if (name.endsWith(".md")) out.push(full);
  }
  return out;
}

async function siteManifest(root) {
  delete globalThis.AMC_DOCS_BUILD_MANIFEST;
  await import(`${pathToFileURL(join(root, "website/docs/docs.js")).href}?docs-surface=${Date.now()}`);
  const manifest = globalThis.AMC_DOCS_BUILD_MANIFEST;
  delete globalThis.AMC_DOCS_BUILD_MANIFEST;
  return manifest;
}

export async function classifyDocs(root = process.cwd()) {
  const register = JSON.parse(readFileSync(join(root, "docs/docs-surface.json"), "utf8"));
  const manifest = await siteManifest(root);
  const publicDocs = new Set(manifest.publicDocs);
  const internalDocs = new Set(manifest.internalDocs);
  const reference = new Set(register.topLevelReference);
  const errors = [];
  const tiers = new Map();
  const docsRoot = join(root, "docs");
  const files = repositoryDocFiles(root, "docs", /\.md$/)?.map((path) => join(root, path)) ?? markdownFiles(docsRoot);
  for (const file of files) {
    const id = relative(docsRoot, file).split(sep).join("/").replace(/\.md$/, "");
    const top = !id.includes("/");
    let tier;
    if (publicDocs.has(id)) tier = "guide";
    else if (internalDocs.has(id)) tier = "internal";
    else if (top) tier = reference.has(id) ? "reference" : undefined;
    else tier = register.directories[id.split("/")[0]];
    if (!tier) {
      errors.push(top
        ? `docs/${id}.md has no tier: publish it in website/docs/docs.js or add it to topLevelReference in docs/docs-surface.json`
        : `docs/${id}.md is in a directory with no tier in docs/docs-surface.json`);
      continue;
    }
    if (!TIERS.includes(tier)) errors.push(`docs/${id}.md has unknown tier ${tier}`);
    tiers.set(id, tier);
  }
  for (const id of reference) {
    if (!existsSync(join(docsRoot, `${id}.md`))) errors.push(`topLevelReference lists missing docs/${id}.md`);
    else if (publicDocs.has(id) || internalDocs.has(id)) errors.push(`topLevelReference lists docs/${id}.md, which docs.js already classifies`);
  }
  const counts = Object.fromEntries(TIERS.map((tier) => [tier, [...tiers.values()].filter((t) => t === tier).length]));
  return { tiers, counts, total: tiers.size, errors };
}

export function renderCounts({ counts, total }) {
  const rows = TIERS.map((tier) => `| ${tier} | ${counts[tier]} |`);
  return [START, "| Tier | Markdown files |", "| --- | --- |", ...rows, `| **total** | **${total}** |`, END].join("\n");
}

export function replaceCounts(text, block) {
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (start < 0 || end < start) throw new Error("docs/DOCS_SURFACE.md is missing the amc:docs-surface markers");
  return text.slice(0, start) + block + text.slice(end + END.length);
}

async function main() {
  const root = process.cwd();
  const result = await classifyDocs(root);
  const page = join(root, "docs/DOCS_SURFACE.md");
  const current = readFileSync(page, "utf8");
  const next = replaceCounts(current, renderCounts(result));
  if (process.argv.includes("--write")) {
    writeFileSync(page, next);
  } else if (next !== current) {
    result.errors.push("docs/DOCS_SURFACE.md tier counts are stale: run node scripts/check-docs-surface.mjs --write");
  }
  if (result.errors.length > 0) {
    for (const error of result.errors) console.error(`docs-surface: ${error}`);
    process.exit(1);
  }
  console.log(`docs-surface: ${result.total} Markdown files classified (${Object.entries(result.counts).map(([t, n]) => `${t} ${n}`).join(", ")})`);
}

if (isEntrypoint(import.meta.url)) await main();
