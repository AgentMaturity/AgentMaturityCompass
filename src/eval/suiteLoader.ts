/**
 * Loads an eval suite and snapshots its fixtures BEFORE any attempt runs (SH-OBS-04). Attempts write under the
 * workspace, so every grader input comes from this in-memory snapshot, never from a directory an agent could touch;
 * the digests are pinned in the results file.
 */
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import YAML from "yaml";
import { sha256Hex } from "../utils/hash.js";
import { isWithin } from "../utils/pathSafety.js";
import { suiteSchema, type EvalSuite } from "./suiteSchema.js";

const MAX_FIXTURE_BYTES = 50 * 1024 * 1024;

export interface FixtureFile { readonly relativePath: string; readonly bytes: Buffer; readonly sha256: string; readonly mode: number }

export interface LoadedSuite {
  readonly path: string;
  readonly suite: EvalSuite;
  readonly suiteSha256: string;
  /** Per task id, the fixture files in snapshot order. */
  readonly fixtures: ReadonlyMap<string, readonly FixtureFile[]>;
  /** Per task id, files only command checks see (HP-36): never copied into an attempt directory. */
  readonly graderFixtures: ReadonlyMap<string, readonly FixtureFile[]>;
  /** Judge labelled sets by their suite-relative path (HP-36), snapshotted with the suite. */
  readonly labelSets: ReadonlyMap<string, { readonly bytes: Buffer; readonly sha256: string }>;
}

const MAX_LABEL_SET_BYTES = 1024 * 1024;

/** A directory named by the suite, snapshotted; it must be inside the suite directory. */
function taskDir(suiteDir: string, taskId: string, rel: string, what: string): string {
  const dir = resolve(suiteDir, rel);
  if (!isWithin(suiteDir, dir)) throw new Error(`task ${taskId}: ${what} ${rel} is outside the suite directory`);
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`task ${taskId}: ${what} directory ${rel} does not exist`);
  return dir;
}

/** Grader files and labelled sets the agent could read are no secret: refuse them inside the agent-visible fixture. */
function refuseInsideFixture(fixtureDir: string | null, path: string, taskId: string, what: string): void {
  if (fixtureDir !== null && (isWithin(fixtureDir, path) || isWithin(path, fixtureDir))) {
    throw new Error(`task ${taskId}: ${what} overlaps the fixture directory, which is copied into every attempt where the agent can read it`);
  }
}

function loadLabelSet(suiteDir: string, taskId: string, rel: string, fixtureDir: string | null): { bytes: Buffer; sha256: string } {
  const file = resolve(suiteDir, rel);
  if (!isWithin(suiteDir, file)) throw new Error(`task ${taskId}: labelled set ${rel} is outside the suite directory`);
  refuseInsideFixture(fixtureDir, file, taskId, `labelled set ${rel}`);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`task ${taskId}: labelled set ${rel} is not a plain file`);
  if (stat.size > MAX_LABEL_SET_BYTES) throw new Error(`task ${taskId}: labelled set ${rel} is over ${MAX_LABEL_SET_BYTES} bytes`);
  const bytes = readFileSync(file);
  return { bytes, sha256: sha256Hex(bytes) };
}

function snapshotDir(root: string, budget: { left: number }): FixtureFile[] {
  const out: FixtureFile[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`fixture ${relative(root, full)} is a symlink; fixtures hold plain files only`);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.isFile()) continue;
      const bytes = readFileSync(full);
      budget.left -= bytes.length;
      if (budget.left < 0) throw new Error(`fixtures exceed ${MAX_FIXTURE_BYTES} bytes`);
      out.push({ relativePath: relative(root, full).split(sep).join("/"), bytes, sha256: sha256Hex(bytes), mode: statSync(full).mode & 0o777 });
    }
  };
  walk(root);
  return out;
}

export function loadEvalSuite(path: string): LoadedSuite {
  const absolute = resolve(path);
  const raw = readFileSync(absolute);
  let parsed: unknown;
  try { parsed = YAML.parse(raw.toString("utf8")); } catch (error) { throw new Error(`suite ${absolute} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`); }
  const result = suiteSchema.safeParse(parsed);
  if (!result.success) throw new Error(`suite ${absolute} is invalid: ${result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")}`);
  const suiteDir = dirname(absolute);
  const budget = { left: MAX_FIXTURE_BYTES };
  const fixtures = new Map<string, readonly FixtureFile[]>();
  const graderFixtures = new Map<string, readonly FixtureFile[]>();
  const labelSets = new Map<string, { bytes: Buffer; sha256: string }>();
  for (const task of result.data.tasks) {
    const fixtureDir = task.fixture === undefined ? null : taskDir(suiteDir, task.id, task.fixture.dir, "fixture");
    if (fixtureDir !== null) fixtures.set(task.id, snapshotDir(fixtureDir, budget));
    if (task.graderFixture !== undefined) {
      const dir = taskDir(suiteDir, task.id, task.graderFixture.dir, "grader fixture");
      refuseInsideFixture(fixtureDir, dir, task.id, `grader fixture ${task.graderFixture.dir}`);
      graderFixtures.set(task.id, snapshotDir(dir, budget));
    }
    for (const check of task.criteria.flatMap((criterion) => criterion.checks)) {
      if (check.type === "llm_judge" && !labelSets.has(check.labels)) labelSets.set(check.labels, loadLabelSet(suiteDir, task.id, check.labels, fixtureDir));
    }
  }
  return { path: absolute, suite: result.data, suiteSha256: sha256Hex(raw), fixtures, graderFixtures, labelSets };
}

/** Pinned digests of everything a run depends on, for the results file. */
export function fixtureDigests(loaded: LoadedSuite, which: "fixtures" | "graderFixtures" = "fixtures"): Record<string, Record<string, string>> {
  return Object.fromEntries([...loaded[which].entries()].map(([taskId, files]) => [taskId, Object.fromEntries(files.map((file) => [file.relativePath, file.sha256]))]));
}
