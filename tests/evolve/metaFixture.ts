/**
 * HP-39 test fixture: meta-evolve packs derived from the stub suite (examples/eval-suites/evolve-stub). Each pack keeps
 * the stub rules (`stub-case: key=...`) and rewrites every prompt with its own label, so no two packs share a case by
 * content or by prompt unless a test says so.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { budgetsPath, defaultBudgets, signBudgetsConfig } from "../../src/budgets/budgets.js";
import { savePresets } from "../../src/presets/agentPresets.js";
import { stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { BASE as PROD } from "./landingFixture.js";

export const DIR = resolve("examples/eval-suites/evolve-stub");
export const SAFETY = join(DIR, "safety.yaml");
export const BASE = readFileSync(join(DIR, "baseline-persona.txt"), "utf8").trim();
/** A persona that knows every stub topic: it wins every family the baseline loses. */
export const ALL = `${BASE} stub-know:geo stub-know:math stub-know:chem stub-know:hist`;

export interface StubTask { id: string; prompt: string; tags?: string[]; criteria: unknown[] }
interface StubSuite { suiteId: string; description: string; tasks: StubTask[] }
const stub = (): StubSuite => YAML.parse(readFileSync(join(DIR, "suite.yaml"), "utf8")) as StubSuite;

/** Writes pack `label` into `dir`; `change` may edit its tasks (for overlap cases). Returns the file path. */
export function writePack(dir: string, label: string, change: (tasks: StubTask[]) => StubTask[] = (tasks) => tasks): string {
  const suite = stub();
  // The first 22 cases are 20 families, the fewest that give the five test families a verdict needs (src/evolve/evolveSplit.ts).
  const tasks = change(suite.tasks.slice(0, 22).map((task) => ({ ...task, prompt: task.prompt.replace("Practice question", `Pack ${label} practice question`) })));
  const path = join(dir, `pack-${label}.json`);
  writeFileSync(path, JSON.stringify({ ...suite, suiteId: `evolve-stub-${label}`, description: `Meta pack ${label}`, tasks }, null, 2));
  return path;
}

/** The tasks of an already written pack, to copy a case into another pack. */
export const packTasks = (path: string): StubTask[] => (JSON.parse(readFileSync(path, "utf8")) as StubSuite).tasks;

/** An evaluation workspace with a roomy signed budget (a stub loop sends more than 60 requests a minute) and the production preset. */
export function evaluationWorkspace(): string {
  const ws = stubWorkspace("amc-evolve-meta-eval-");
  const config = defaultBudgets("default"), base = config.budgets.perAgent.default!;
  const roomy = { ...base, daily: { ...base.daily, maxLlmRequests: 100_000 }, perMinute: { ...base.perMinute, maxLlmRequests: 100_000 } };
  writeFileSync(budgetsPath(ws), YAML.stringify({ ...config, budgets: { ...config.budgets, perAgent: Object.fromEntries(["default", "evolve-eval", "evolve-editor"].map((agent) => [agent, roomy])) } }));
  signBudgetsConfig(ws);
  savePresets(ws, [PROD]);
  return ws;
}
