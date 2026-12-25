#!/usr/bin/env node
/**
 * Renders docs/REGULATORY_CALENDAR.md from the regulatory register
 * (GLOBAL_FRAMEWORKS and EU_AI_ACT_RISK_MATRIX in src/compliance/globalRegulatory.ts),
 * the key dates of the sourced register (src/compliance/regulatory/register.json),
 * the experimental label (src/domains/questionnaireLabel.ts)
 * plus the curated, source-linked milestones in
 * docs/industries/_data/regulatory-milestones.json. The pure renderer lives in
 * scripts/lib/regulatoryCalendarRender.mjs.
 *
 * The source is loaded through tsx (already a devDependency) so the calendar
 * follows src, not a possibly stale dist/; dist/ is the fallback.
 *
 * Usage: node scripts/gen-regulatory-calendar.mjs [--check] [--data <register.json>] [--milestones <file.json>] [--out <file.md>]
 *   --check       compare both published files by default. Fixture and --out runs only check the calendar.
 *   --data        render a JSON register (an array, or {frameworks, euRiskMatrix?, milestones?}) instead of src;
 *                 milestones then come from that file (none if absent), not from the sidecar
 *   --milestones  curated milestones file (default docs/industries/_data/regulatory-milestones.json)
 *   --out         calendar path (default docs/REGULATORY_CALENDAR.md)
 * Exit 2 means the register or the milestones could not be loaded or are malformed
 * (including a milestone without an official source or retrievedAt).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MILESTONES_PATH, REGISTER_JSON, REGISTER_SRC, renderCalendar, renderRegisterTable } from "./lib/regulatoryCalendarRender.mjs";

export { renderCalendar };

const REGISTER_DIST = "dist/compliance/globalRegulatory.js";
const LABEL_SRC = "src/domains/questionnaireLabel.ts";
const LABEL_DIST = "dist/domains/questionnaireLabel.js";
const DEFAULT_OUT = "docs/REGULATORY_CALENDAR.md";

/**
 * dist/ is used only when tsx itself is not installed. If tsx is present but
 * src fails to load, that error stands: falling back would let a stale build
 * pass --check while src is broken.
 */
async function loadModule(root, src, dist) {
  let tsImport;
  try {
    ({ tsImport } = await import("tsx/esm/api"));
  } catch {
    const built = join(root, dist);
    if (!existsSync(built)) throw new Error(`tsx is not installed and ${dist} is missing; run pnpm install or pnpm build`);
    return import(pathToFileURL(built).href);
  }
  return tsImport(pathToFileURL(join(root, src)).href, import.meta.url);
}

async function loadRegister(root) {
  const mod = await loadModule(root, REGISTER_SRC, REGISTER_DIST);
  const labels = await loadModule(root, LABEL_SRC, LABEL_DIST);
  return {
    frameworks: mod.GLOBAL_FRAMEWORKS, euRiskMatrix: mod.EU_AI_ACT_RISK_MATRIX,
    registerEntries: readJson(join(root, REGISTER_JSON)).entries,
    labelLines: labels.questionnaireLabelLines("regulatory-calendar")
  };
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function argValue(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(args) {
  const root = process.cwd();
  const outPath = resolve(root, argValue(args, "--out") ?? DEFAULT_OUT);
  const dataPath = argValue(args, "--data");
  const outputs = new Map();
  try {
    let register;
    let milestones;
    if (dataPath) {
      const raw = readJson(resolve(root, dataPath));
      register = Array.isArray(raw) ? { frameworks: raw } : { frameworks: raw?.frameworks, euRiskMatrix: raw?.euRiskMatrix };
      milestones = Array.isArray(raw) ? [] : raw?.milestones ?? [];
    } else {
      register = await loadRegister(root);
      milestones = readJson(resolve(root, MILESTONES_PATH)).milestones;
    }
    const milestonesPath = argValue(args, "--milestones");
    if (milestonesPath) milestones = readJson(resolve(root, milestonesPath)).milestones;
    outputs.set(outPath, renderCalendar(register.frameworks, { euRiskMatrix: register.euRiskMatrix ?? [], milestones,
      registerEntries: register.registerEntries ?? [], labelLines: register.labelLines ?? [] }));
    if (!["--data", "--milestones", "--out"].some(flag => args.includes(flag))) {
      const guide = resolve(root, "docs/COMPLIANCE_FRAMEWORKS.md");
      outputs.set(guide, renderRegisterTable(readFileSync(guide, "utf8"), register.registerEntries));
    }
  } catch (error) {
    console.error(`gen-regulatory-calendar: ${error.message}`);
    return 2;
  }
  let result = 0;
  for (const [path, next] of outputs) {
    if (args.includes("--check")) {
      if (!existsSync(path) || readFileSync(path, "utf8") !== next) {
        console.error(`${path} is stale or hand-edited. Run: node scripts/gen-regulatory-calendar.mjs`);
        result = 1;
      } else {
        console.log(`Matches the register (${path}).`);
      }
    } else {
      writeFileSync(path, next);
      console.log(`Wrote ${path}`);
    }
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
