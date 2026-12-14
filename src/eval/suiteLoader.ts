/**
 * Loads an eval suite and snapshots its fixtures BEFORE any attempt runs (SH-OBS-04). Attempts write under the
 * workspace, so every grader input comes from this in-memory snapshot, never from a directory an agent could touch;
 * the digests are pinned in the results file.
 *
 * HP-36 review: every snapshot is read without following anything (src/eval/hostileRead.ts: no link on the way, a
 * regular single-link file, the size checked against the budget before a byte is read), every named folder must be a
 * real folder at its own path inside the suite folder, and the private inputs (grader-only folders, labelled sets and
 * their signatures, the suite file) are checked once, across the whole suite, against every folder copied to agents.
 */
import { lstatSync, opendirSync, readdirSync, realpathSync, type Dirent } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import YAML from "yaml";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { isWithin } from "../utils/pathSafety.js";
import { readSuiteFile } from "./hostileRead.js";
import { suiteSchema, type EvalSuite } from "./suiteSchema.js";

const MAX_FIXTURE_BYTES = 50 * 1024 * 1024;
/** Fixture entries (files and folders) one suite may hold, counted while each folder is listed. */
const MAX_FIXTURE_ENTRIES = 20_000;
const MAX_LABEL_SET_BYTES = 1024 * 1024;
const MAX_SIGNATURE_BYTES = 16 * 1024;
const MAX_SUITE_BYTES = 4 * 1024 * 1024;
/** A labelled set may carry a signature beside it: `<labels>.sig.json` (src/eval/labelProvenance.ts). */
const LABEL_SIGNATURE_SUFFIX = ".sig.json";

export interface FixtureFile { readonly relativePath: string; readonly bytes: Buffer; readonly sha256: string; readonly mode: number }
export interface LabelSetSnapshot { readonly path: string; readonly bytes: Buffer; readonly sha256: string; readonly signature: Buffer | null }

export interface LoadedSuite {
  readonly path: string;
  readonly suite: EvalSuite;
  readonly suiteSha256: string;
  /** Per task id, the fixture files in snapshot order. */
  readonly fixtures: ReadonlyMap<string, readonly FixtureFile[]>;
  /** Per task id, files only command checks see (HP-36): never copied into an attempt directory. */
  readonly graderFixtures: ReadonlyMap<string, readonly FixtureFile[]>;
  /** HL-14: per task id, the reference solution's files: private like grader fixtures, read only by `amc eval suite validate`. */
  readonly referenceSolutions: ReadonlyMap<string, readonly FixtureFile[]>;
  /** Judge labelled sets by their suite-relative path (HP-36), snapshotted with the suite. */
  readonly labelSets: ReadonlyMap<string, LabelSetSnapshot>;
}

/** A folder named by the suite: a real folder at its own path (no link on the way) inside the suite folder. */
function taskDir(suiteDir: string, taskId: string, rel: string, what: string): string {
  const dir = resolve(suiteDir, rel);
  if (!isWithin(suiteDir, dir)) throw new Error(`task ${taskId}: ${what} ${rel} is outside the suite directory`);
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) throw new Error(`task ${taskId}: ${what} directory ${rel} does not exist or is a link`);
  if (realpathSync(dir) !== join(realpathSync(suiteDir), relative(suiteDir, dir))) throw new Error(`task ${taskId}: ${what} ${rel} is reached through a link`);
  return dir;
}

function snapshotFile(root: string, rel: string, size: number, budget: { left: number; entries: number }): FixtureFile {
  if (size > budget.left) throw new Error(`fixtures exceed ${MAX_FIXTURE_BYTES} bytes`);
  const read = readSuiteFile(root, rel, budget.left);
  if (read.kind !== "ok") throw new Error(`fixture ${rel} cannot be snapshotted (${read.kind === "error" ? read.reason : "it disappeared"}); fixtures hold plain single-link files only`);
  budget.left -= read.bytes.length;
  return { relativePath: rel, bytes: read.bytes, sha256: sha256Hex(read.bytes), mode: read.mode };
}

function snapshotDir(root: string, budget: { left: number; entries: number }, special?: string): FixtureFile[] {
  const out: FixtureFile[] = [];
  const walk = (dir: string): void => {
    const listed: Dirent[] = [];
    const handle = opendirSync(dir);
    try {
      for (let next = handle.readSync(); next !== null; next = handle.readSync()) {
        if (--budget.entries < 0) throw new Error(`fixtures hold more than ${MAX_FIXTURE_ENTRIES} files and folders`);
        listed.push(next);
      }
    } finally { handle.closeSync(); }
    for (const entry of listed.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name);
      const rel = relative(root, full).split(sep).join("/");
      if (entry.isSymbolicLink()) throw new Error(`fixture ${rel} is a symlink; fixtures hold plain files only`);
      if (entry.isDirectory()) { walk(full); continue; }
      // Fixtures skip a pipe or device as before (known-kept); a reference folder refuses one, naming it.
      if (!entry.isFile()) { if (special !== undefined) throw new Error(`${special} file ${rel} is not a plain file or folder`); continue; }
      out.push(snapshotFile(root, rel, lstatSync(full).size, budget));
    }
  };
  walk(root);
  return out;
}

function loadLabelSet(suiteDir: string, taskId: string, rel: string): LabelSetSnapshot {
  const file = resolve(suiteDir, rel);
  if (!isWithin(suiteDir, file)) throw new Error(`task ${taskId}: labelled set ${rel} is outside the suite directory`);
  const relToSuite = relative(suiteDir, file);
  const read = readSuiteFile(suiteDir, relToSuite, MAX_LABEL_SET_BYTES);
  if (read.kind !== "ok") throw new Error(`task ${taskId}: labelled set ${rel} is not a readable plain file (${read.kind === "error" ? read.reason : "absent"})`);
  const sig = readSuiteFile(suiteDir, `${relToSuite}${LABEL_SIGNATURE_SUFFIX}`, MAX_SIGNATURE_BYTES);
  if (sig.kind === "error") throw new Error(`task ${taskId}: the signature beside ${rel} is not a readable plain file (${sig.reason})`);
  return { path: file, bytes: read.bytes, sha256: sha256Hex(read.bytes), signature: sig.kind === "ok" ? sig.bytes : null };
}

/** Every private input against every folder copied to agents, across tasks: one overlap anywhere refuses the suite. */
function refuseVisiblePrivates(visible: readonly string[], privates: ReadonlyArray<{ path: string; what: string }>): void {
  for (const root of visible) for (const item of privates) {
    if (isWithin(root, item.path) || isWithin(item.path, root)) {
      throw new Error(`${item.what} overlaps the fixture folder ${basename(root)}, which is copied into attempts where the agent can read it`);
    }
  }
  // HP-36 second review: names can differ while the file is the same (a link elsewhere in the suite). Compare real file
  // identities too: no private file or folder may be one the visible inventory holds.
  const seen = new Set(visible.flatMap((root) => identitiesUnder(root)));
  for (const item of privates) {
    if (identitiesUnder(item.path).some((id) => seen.has(id))) throw new Error(`${item.what} is the same file as one in a fixture folder copied into attempts`);
  }
}

/** Device and inode of a path and, for a folder, of everything under it, without following links. Absent: none. */
function identitiesUnder(path: string): string[] {
  const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (stat === undefined) return [];
  const own = `${stat.dev}:${stat.ino}`;
  if (!stat.isDirectory()) return [own];
  return [own, ...readdirSync(path).flatMap((name) => identitiesUnder(join(path, name)))];
}

export function loadEvalSuite(path: string): LoadedSuite {
  const absolute = resolve(path);
  // The suite file itself is read like any other suite input: no link at the leaf, a regular single-link file, bounded.
  const suiteRead = readSuiteFile(dirname(absolute), basename(absolute), MAX_SUITE_BYTES);
  if (suiteRead.kind !== "ok") throw new Error(`suite ${absolute} is not a readable plain file (${suiteRead.kind === "error" ? suiteRead.reason : "absent"})`);
  const raw = suiteRead.bytes;
  let parsed: unknown;
  try { parsed = YAML.parse(raw.toString("utf8")); } catch (error) { throw new Error(`suite ${absolute} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`); }
  const result = suiteSchema.safeParse(parsed);
  if (!result.success) throw new Error(`suite ${absolute} is invalid: ${result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")}`);
  const suiteDir = dirname(absolute);
  const visible: string[] = [], privates: Array<{ path: string; what: string }> = [{ path: absolute, what: "the suite file" }];
  const fixtureDirs = new Map<string, string>(), graderDirs = new Map<string, string>(), referenceDirs = new Map<string, string>(), labelSets = new Map<string, LabelSetSnapshot>();
  for (const task of result.data.tasks) {
    if (task.fixture !== undefined) { const dir = taskDir(suiteDir, task.id, task.fixture.dir, "fixture"); fixtureDirs.set(task.id, dir); visible.push(dir); }
    if (task.graderFixture !== undefined) {
      const dir = taskDir(suiteDir, task.id, task.graderFixture.dir, "grader fixture");
      graderDirs.set(task.id, dir);
      privates.push({ path: dir, what: `task ${task.id}: grader fixture ${task.graderFixture.dir}` });
    }
    if (task.referenceSolution !== undefined) {
      const dir = taskDir(suiteDir, task.id, task.referenceSolution.dir, "reference solution");
      referenceDirs.set(task.id, dir);
      privates.push({ path: dir, what: `task ${task.id}: reference solution ${task.referenceSolution.dir}` });
    }
    for (const check of task.criteria.flatMap((criterion) => criterion.checks)) {
      if (check.type !== "llm_judge") continue;
      const file = resolve(suiteDir, check.labels);
      privates.push({ path: file, what: `task ${task.id}: labelled set ${check.labels}` }, { path: `${file}${LABEL_SIGNATURE_SUFFIX}`, what: `task ${task.id}: labelled set signature` });
      if (!labelSets.has(check.labels)) labelSets.set(check.labels, loadLabelSet(suiteDir, task.id, check.labels));
    }
  }
  refuseVisiblePrivates(visible, privates);
  const budget = { left: MAX_FIXTURE_BYTES, entries: MAX_FIXTURE_ENTRIES };
  const snap = (dirs: Map<string, string>, special?: string) => new Map([...dirs].map(([taskId, dir]) => [taskId, snapshotDir(dir, budget, special)] as const));
  return { path: absolute, suite: result.data, suiteSha256: sha256Hex(raw), fixtures: snap(fixtureDirs), graderFixtures: snap(graderDirs),
    referenceSolutions: snap(referenceDirs, "reference solution"), labelSets };
}

/** Pinned digests of everything a run depends on, for the results file; recomputed from the snapshot bytes, never the stored digest. */
export function fixtureDigests(loaded: LoadedSuite, which: "fixtures" | "graderFixtures" = "fixtures"): Record<string, Record<string, string>> {
  return Object.fromEntries([...loaded[which].entries()].map(([taskId, files]) => [taskId, Object.fromEntries(files.map((file) => [file.relativePath, sha256Hex(file.bytes)]))]));
}

/** Digest and mode of each snapshot file: what a command check runs against (HP-36 review: mode can change what runs). */
export function fixtureManifest(loaded: LoadedSuite, which: "fixtures" | "graderFixtures"): Record<string, Record<string, string>> {
  return Object.fromEntries([...loaded[which].entries()].map(([taskId, files]) => [taskId, Object.fromEntries(files.map((file) => [file.relativePath, `${sha256Hex(file.bytes)}:${file.mode.toString(8)}`]))]));
}

export interface SuiteInputs {
  readonly suiteSha256: string;
  readonly fixtures: Record<string, Record<string, string>>;
  readonly graderFixtures: Record<string, Record<string, string>>;
}

/** Commit to every selected task, including tasks with an empty starting directory. */
export function selectedInputs(source: SuiteInputs, taskIds: readonly string[]): SuiteInputs {
  const select = (group: SuiteInputs["fixtures"]) => Object.fromEntries(taskIds.map(id =>
    [id, Object.hasOwn(group, id) ? group[id]! : {}]));
  return { suiteSha256: source.suiteSha256, fixtures: select(source.fixtures), graderFixtures: select(source.graderFixtures) };
}

export function resultInputsDigest(source: SuiteInputs & { readonly tasks?: readonly { readonly taskId: string }[] }): string {
  if (!source.tasks) throw new Error("The result has no task list to check against its recorded inputs.");
  return sha256Hex(canonicalize(selectedInputs(source, source.tasks.map(task => task.taskId))));
}

export function suiteInputs(loaded: LoadedSuite, taskIds: readonly string[]): SuiteInputs {
  return selectedInputs({ suiteSha256: loaded.suiteSha256, fixtures: fixtureDigests(loaded), graderFixtures: fixtureDigests(loaded, "graderFixtures") }, taskIds);
}
