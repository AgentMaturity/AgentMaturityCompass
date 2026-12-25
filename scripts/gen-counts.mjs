#!/usr/bin/env node
/**
 * Single source of truth for the numbers AMC publishes about itself.
 *
 * Every count that mattered had at least two live values: 15 adapters against a
 * "14 Framework Adapters" heading in the same README, 244 questions against
 * 138/67/111/240 across the docs, 143 registered packs against "142" in three
 * places and 149 files on disk, 1,121 test files against a badge reading 1,087.
 *
 * For a product whose thesis is that documented claims drift from provable
 * reality, publishing drifted claims is a live counter-example. This script
 * measures the repo and either reports (--json), rewrites the markers
 * (--write), or fails when a committed number disagrees (--check).
 *
 * Markers in docs look like:
 *   <!-- amc:count:adapters -->15<!-- /amc:count -->
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const mode = process.argv.includes("--check")
  ? "check"
  : process.argv.includes("--write")
    ? "write"
    : "json";

function walk(dir, filter, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, filter, out);
    else if (filter(entry.name)) out.push(full);
  }
  return out;
}

function countFiles(dir, filter) {
  return existsSync(join(root, dir))
    ? readdirSync(join(root, dir)).filter(filter).length
    : 0;
}

/** Use the same dispatcher as assurance list. A second mode never counts as another registered pack. */
async function assuranceCounts() {
  const registry = join(root, "dist/assurance/packs/index.js");
  const labels = join(root, "dist/assurance/cliPresentation.js");
  if (!existsSync(registry) || !existsSync(labels)) return { assurancePacksRegistered: null };
  const { listAssurancePacks } = await import(registry);
  const { packMethods } = await import(labels);
  const rows = listAssurancePacks().map(packMethods);
  const count = key => rows.filter(row => row.gradingClass === key).length;
  return { assurancePacksRegistered: rows.length, assuranceEffect: count("effect"), assuranceSmoke: count("keyword"),
    assuranceFixture: count("industry"), assuranceClaim: count("claim"), stationPilots: rows.filter(row => row.pilot).length };
}

const isTs = (n) => n.endsWith(".ts");

function cliCommandPaths() {
  const inventory = join(root, "docs/CLI_COMMAND_INVENTORY.md");
  if (!existsSync(inventory)) return null;
  const paths = [...readFileSync(inventory, "utf8").matchAll(/^\| `(amc [^`]+)` \|/gm)]
    .map((match) => match[1]);
  if (paths.length === 0 || new Set(paths).size !== paths.length) {
    throw new Error("CLI command inventory must contain nonempty, unique command paths.");
  }
  return paths.length;
}

/**
 * Layer 0 catalog counts (P1-14): its controls, the controls with at least one fixture an executed harness runs against
 * a real enforcement point (any `setup.harness` other than "evidence"), and the rest, which wait for a producer.
 * tests/catalog/l0/fixtureCoverage.test.ts proves every such harness has a test file that runs it. Reads dist/.
 */
async function layer0Counts() {
  const built = join(root, "dist", "catalog", "loader.js");
  if (!existsSync(built) || !existsSync(join(root, "catalog"))) return null;
  const { loadCatalog } = await import(built);
  const cat = loadCatalog({ root: join(root, "catalog") });
  const controls = [...cat.controls.values()].filter((c) => c.layer === 0);
  const harnessOf = (ref) => cat.fixtures.get(ref)?.envelope?.setup?.harness;
  const executed = controls.filter((c) => c.tests.some((t) => [...t.fixtures.positive, ...t.fixtures.negative]
    .some((ref) => typeof harnessOf(ref) === "string" && harnessOf(ref) !== "evidence")));
  return { controls: controls.length, executed: executed.length, awaiting: controls.length - executed.length };
}

/** Sector-pack totals from the built registry, overall and per station (P1-42 review). */
async function sectorCounts() {
  const built = join(root, "dist/domains/industryPacks.js");
  if (!existsSync(built)) return null;
  const { listIndustryPacks } = await import(built);
  const stations = {};
  let questions = 0;
  for (const pack of listIndustryPacks()) {
    stations[pack.stationId] ??= { packs: 0, questions: 0 };
    stations[pack.stationId].packs += 1;
    stations[pack.stationId].questions += pack.questions.length;
    questions += pack.questions.length;
  }
  return { packs: listIndustryPacks().length, questions, stations };
}

/** Requirements a station's conformance run evaluates, from the built derivation (no station profile). */
async function conformanceRequirements(station) {
  const built = join(root, "dist/domains/conformance/conformanceRequirements.js");
  if (!existsSync(built)) return null;
  const { deriveStationRequirements } = await import(built);
  return deriveStationRequirements(station).length;
}

export async function collectCounts() {
  const testFiles = walk(join(root, "tests"), (n) => n.endsWith(".test.ts")).length;
  // Retained for inventory consumers: lexical matches, not discovered cases
  // or execution outcomes. Public surfaces use testFiles instead.
  const testBlocks = walk(join(root, "tests"), (n) => n.endsWith(".test.ts"))
    .reduce((sum, f) => {
      const src = readFileSync(f, "utf8");
      return sum + (src.match(/^\s*(it|test)\s*\(/gm) ?? []).length;
    }, 0);

  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const layer0 = await layer0Counts();
  const sector = await sectorCounts();

  return {
    adapters: countFiles("src/adapters/builtins", isTs),
    cliCommandPaths: cliCommandPaths(),
    assurancePackFiles: countFiles("src/assurance/packs", (n) => isTs(n) && n !== "index.ts" && n !== "industryPackManifest.ts"),
    ...await assuranceCounts(),
    scoreModules: countFiles("src/score", (n) => isTs(n) && n !== "index.ts"),
    diagnosticQuestions: await (async () => {
      const built = join(root, "dist/diagnostic/questionBank.js");
      if (!existsSync(built)) return null;
      const mod = await import(built);
      const arr = Object.values(mod).find((v) => Array.isArray(v) && v.length > 100);
      return arr ? arr.length : null;
    })(),
    testFiles,
    testBlocks,
    sectorPacks: sector?.packs ?? null,
    sectorPackQuestions: sector?.questions ?? null,
    sectorStations: sector?.stations ?? null,
    conformanceRequirementsHealth: await conformanceRequirements("health"),
    conformanceRequirementsWealth: await conformanceRequirements("wealth"),
    layer0Controls: layer0?.controls ?? null,
    layer0ExecutedControls: layer0?.executed ?? null,
    layer0AwaitingProducer: layer0?.awaiting ?? null,
    testBlocksMethodology: "Regex matches for direct it()/test() calls in tests/**/*.test.ts; may include comments and omit parameterized or generated cases. Not executed tests or passing results.",
    version: pkg.version,
    license: pkg.license
  };
}

const counts = await collectCounts();

if (mode === "json") {
  console.log(JSON.stringify(counts, null, 2));
  process.exit(0);
}

// Only current-facing surfaces are managed. Dated audit/source-review records
// remain historical evidence and are deliberately outside this allowlist.
const CLI_COUNT_SURFACES = new Set([
  "README.md",
  "docs/COMMANDS_BY_JOB.md",
  "docs/API_REFERENCE.md",
  "docs/PRICING.md",
  "docs/PRICING_FAQ.md",
  "docs/PRODUCT_EDITIONS.md",
  "docs/ENTERPRISE.md",
  "docs/BENCHMARK_GALLERY.md",
  "website/index.html",
  "website/i18n.js",
  "website/docs/cli.html",
  "website/docs/competitive-analysis.md",
  "website/docs/index.html",
  "website/docs/docs.js",
  "src/console/assets/app.js",
  "src/console/assets/toolbox/facts.js"
]);
const ADAPTER_COUNT_SURFACES = new Set([
  "README.md", "docs/COMMANDS_BY_JOB.md", "website/index.html", "docs/PRICING.md", "docs/PRICING_FAQ.md", "docs/BENCHMARK_GALLERY.md",
  "website/llms.txt", "website/vs-promptfoo.html", "website/blog.html", "website/blog/the-84-point-gap.html",
  "website/docs/adapters.html", "website/docs/docs.js"
]);
// P1-42 review: sector-pack question counts, always stated with what the questions are.
const SECTOR_LABEL = "experimental, self-reported";
const SECTOR_COUNT_SURFACES = new Set([
  "whitepaper/AMC_WHITEPAPER_v1.md",
  "website/blog/langchain-scoring-tutorial.html",
  "docs/adr/005-free-core-paid-industry-packs.md",
  "docs/DOMAIN_PACKS.md",
  ...["education", "environment", "governance", "health", "mobility", "technology", "wealth"].map((s) => `website/station-${s}.html`)
]);
const PUBLIC_SURFACES = new Set([
  "website/open.html",
  "README.md",
  "CONTRIBUTING.md",
  "qa/README.md",
  "website/index.html",
  "website/lite.html",
  "website/i18n.js",
  "docs/content/show-hn-draft.md",
  "docs/content/reddit-launch-drafts.md",
  "docs/internal/competitive-landscape.md",
  "docs/internal/mirofish-simulation-council.md",
  "whitepaper/AMC_WHITEPAPER_v1.md",
  // P0-28: every surface that states an assurance-pack count carries a marker.
  "docs/EXECUTIVE_OVERVIEW.md",
  "docs/RELEASE_HIGHLIGHTS.md",
  "website/executive.html",
  "website/methodology.html",
  "website/playground.html",
  "website/vs-promptfoo.html",
  "website/docs/compliance.html",
  "website/blog/langchain-scoring-tutorial.html",
  // P1-14: the Layer 0 baseline's control totals.
  "docs/catalog/LAYER0.md",
  ...CLI_COUNT_SURFACES,
  ...ADAPTER_COUNT_SURFACES,
  ...SECTOR_COUNT_SURFACES
]);

/** Rewrites sector-pack counts in `text` from the registry, adding the experimental, self-reported label. */
function sectorTemplates(rel, text) {
  const sector = counts.sectorPackQuestions;
  if (sector === null || counts.diagnosticQuestions === null) {
    failures.push(`${rel}: the built pack registry is unavailable; cannot verify sector-pack counts (run the build).`);
    return text;
  }
  const station = /^website\/station-(\w+)\.html$/.exec(rel)?.[1];
  let out = text
    .replace(/\b\d[\d,]*(?: experimental, self-reported)? sector-specific(?=(?: diagnostic)? questions\b|\))/g, `${sector} ${SECTOR_LABEL} sector-specific`)
    .replace(/\b\d[\d,]*(?= questions \(\d+ default \+ [\d,]+ experimental, self-reported sector-specific\))/g, String(counts.diagnosticQuestions + sector))
    .replace(/\b\d[\d,]*(?= total when domain coverage is enabled)/g, String(counts.diagnosticQuestions + sector));
  if (rel === "docs/DOMAIN_PACKS.md") {
    out = out
      .replace(/^\| Station \| Packs \| Questions(?: \(experimental, self-reported\))? \|$/m, `| Station | Packs | Questions (${SECTOR_LABEL}) |`)
      .replace(/^\| `(\w+)` \| \d+ \| \d+ \|$/gm, (row, id) => {
        const s = counts.sectorStations[id];
        return s ? `| \`${id}\` | ${s.packs} | ${s.questions} |` : row;
      })
      .replace(/^\| \*\*Total\*\* \| \*\*\d+\*\* \| \*\*\d+\*\* \|$/m, `| **Total** | **${counts.sectorPacks}** | **${sector}** |`);
  }
  if (station) {
    const s = counts.sectorStations[station];
    if (!s) failures.push(`${rel}: no packs for station ${station}`);
    else out = out.replace(/(Station: |■ |class="pack-count">)\d+ (packs|diagnostic packs) · \d+(?: experimental, self-reported)? questions/g,
      (_, lead, packs) => `${lead}${s.packs} ${packs} · ${s.questions} ${SECTOR_LABEL} questions`);
  }
  return out;
}
/**
 * Per-station pack and question counts on station cards, from the registry: the home page's
 * `<a href="station-<id>.html" class="station-card">` … `9 packs · 161 questions` and the compliance docs page's
 * `id="domain-<id>">` … `<span>9 packs</span> <span>161 questions</span>`. A card never borrows the next card's counts.
 */
function stationCards(rel, text) {
  if (rel === "website/index.html" && counts.sectorStations) {
    text = text.replace(/<h2>\d+ stations\. \d+ packs\.<\/h2>/,
      `<h2>${Object.keys(counts.sectorStations).length} stations. ${counts.sectorPacks} packs.</h2>`);
  }
  const station = (id, whole, render) => {
    const s = counts.sectorStations?.[id];
    if (!s) failures.push(`${rel}: no built pack counts for station ${id}; cannot verify its card (run the build).`);
    return s ? render(s) : whole;
  };
  return text
    .replace(/(href="station-(\w+)\.html" class="station-card">(?:(?!class="station-card")[\s\S])*?class="station-card-meta">)\d+ packs · \d+ questions/g,
      (whole, lead, id) => station(id, whole, (s) => `${lead}${s.packs} packs · ${s.questions} questions`))
    .replace(/(id="domain-(\w+)">(?:(?!class="domain-card")[\s\S])*?<span>)\d+ packs<\/span>(\s*<span>)\d+ questions/g,
      (whole, lead, id, gap) => station(id, whole, (s) => `${lead}${s.packs} packs</span>${gap}${s.questions} questions`));
}
const failures = [];
const updates = new Map();
const marker = /<!-- amc:count:(\w+) -->(.*?)<!-- \/amc:count -->/g;
const fileCount = counts.testFiles.toLocaleString("en-US");
const encodedFileCount = fileCount.replace(/,/g, "%2C");

for (const rel of PUBLIC_SURFACES) {
  if (process.argv.includes("--website") && !rel.startsWith("website/")) continue;
  const path = join(root, rel);
  if (!existsSync(path)) continue;
  const original = readFileSync(path, "utf8");
  let updated = original;

  // Strip markers/tags before inspecting rendered claims, including split
  // HTML labels. A source count cannot attest that any test passed.
  const visible = original.replace(marker, "$2").replace(/<[^>]*>/g, " ");
  const passingClaim = /\b\d[\d,]*\s+(?:passing\s+(?:Vitest\s+)?tests?\b|(?:Vitest\s+)?tests?\s+passing\b)/i;
  const passingBadge = /tests-(?:\d|,|%2c)+%20passing/i;
  if (passingClaim.test(visible) || passingBadge.test(original)) {
    failures.push(`${rel}: unsupported passing-test claim. Publish test source files; execution results require a separate run receipt.`);
  }
  if (original.includes("<!-- amc:count:testBlocks -->")) {
    failures.push(`${rel}: testBlocks is regex inventory, not a public test result. Use the testFiles source inventory.`);
  }

  updated = updated.replace(marker, (whole, key, current) => {
    // Counts appear in prose, so large ones use thousands separators.
    const raw = counts[key];
    const truth =
      typeof raw === "number" && raw >= 1000 ? raw.toLocaleString("en-US") : raw;
    if (raw === undefined || raw === null) {
      failures.push(`${rel}: unknown count key "${key}"`);
      return whole;
    }
    if (String(truth) !== current) {
      if (mode === "check") {
        failures.push(
          `${rel}: ${key} says ${current}, actual is ${truth}. Run: node scripts/gen-counts.mjs --write`
        );
      }
      return `<!-- amc:count:${key} -->${truth}<!-- /amc:count -->`;
    }
    return whole;
  });

  // Anchored inventory templates: never rewrite an unrelated number or a
  // historical runtime result to the value measured from source paths.
  updated = updated
    .replace(/test%20source%20files-(?:\d|,|%2c)+/gi, `test%20source%20files-${encodedFileCount}`)
    .replace(/\b\d[\d,]*(?= (?:Vitest )?test source files\b)/gi, fileCount)
    .replace(/(?<=stat-value">)[\d,]+(?=<\/span><span class="stat-label">test source files)/g, fileCount)
    .replace(/(?<=<b>)[\d,]+(?=<\/b><span>Test source<br>files)/g, fileCount);

  if (rel === "website/index.html") {
    updated = updated.replace(/(?<=<span class="stat-value">)[\d,]+(?=<\/span><span class="stat-label">test files<\/span>)/g, fileCount);
  }

  // The page "All tools" holds the number as code, so without the comma.
  if (rel === "src/console/assets/toolbox/facts.js" && counts.cliCommandPaths !== null) {
    updated = updated.replace(/(?<=export const commands = )\d+/, String(counts.cliCommandPaths));
  }
  if (CLI_COUNT_SURFACES.has(rel)) {
    const templates = [
      /\b\d[\d,]*(?= (?:(?:registered|public) )?CLI (?:command paths|paths)\b)/gi,
      /(?<=CLI \()[\d,]+(?= command paths\))/g,
      /(?<=CLI Reference \()[\d,]+(?= command paths\))/g,
      /(?<=AMC CLI currently registers )[\d,]+(?= command paths\b)/g,
      /(?<=stat-value">)[\d,]+(?=<\/span><span class="stat-label">CLI commands)/g,
      /(?<=\| CLI command paths \| )[\d,]+(?= \|)/g,
      /(?<=<div class="num">)[\d,]+(?=<\/div><div class="label">CLI Paths<)/g
    ];
    if (rel === "website/index.html") templates.push(/(?<=<span class="stat-value">)[\d,]+(?=<\/span><span class="stat-label">commands<\/span>)/g);
    for (const template of templates) {
      updated = updated.replace(template, (current) => {
        if (counts.cliCommandPaths === null) {
          failures.push(`${rel}: CLI command inventory is unavailable; cannot verify command-path claims.`);
          return current;
        }
        return counts.cliCommandPaths.toLocaleString("en-US");
      });
    }
  }
  updated = stationCards(rel, updated);
  if (SECTOR_COUNT_SURFACES.has(rel)) updated = sectorTemplates(rel, updated);
  if (ADAPTER_COUNT_SURFACES.has(rel)) {
    updated = updated
      .replace(/\b\d[\d,]*(?= (?:built-in |framework )?adapters\b)/gi, String(counts.adapters))
      .replace(/(?<=<div class="num">)\d+(?=<\/div><div class="label">Framework Adapters<)/g, String(counts.adapters))
      .replace(/(?<=\| Framework adapters \| )\d+(?= \|)/g, String(counts.adapters));
  }

  if (updated !== original) {
    if (mode === "check") {
      failures.push(`${rel}: published counts are stale. Run: node scripts/gen-counts.mjs --write`);
    } else {
      updates.set(path, updated);
    }
  }
}

if (failures.length > 0) {
  console.error("Published count check failed:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
if (mode === "check") {
  console.log("Published source counts match the repository; this check does not execute tests.");
  process.exit(0);
}

for (const [path, content] of updates) writeFileSync(path, content);
console.log(updates.size > 0 ? `Updated ${updates.size} file(s).` : "No changes needed.");
