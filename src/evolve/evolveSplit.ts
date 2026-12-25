/**
 * HP-38: the three splits of an evolution loop, drawn from case content alone.
 *
 * A case's identity is its content digest: the task prompt (whitespace folded), the bytes of its agent-visible and
 * grader-only fixture files, and its check definitions. Task and criterion ids, file names, the suite name, tags and
 * YAML formatting do not enter it, so a suite repackaged with renamed ids or files, or reformatted, has the same case
 * digests. A paraphrased prompt is a different case; nothing here catches paraphrase.
 *
 * Cases that share a `family:<name>` tag form one family and always land in one split; without the tag a case is its
 * own family. A family is keyed by the digests of its cases (the name is not part of it), and the families are
 * partitioned with the existing seeded partition and a fixed seed: the same content always gives the same split.
 */
import { buildHoldoutPartition } from "../experiments/holdoutPartition.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { LoadedSuite } from "../eval/suiteLoader.js";
import type { EvalTask } from "../eval/suiteSchema.js";

const SPLIT_SEED = "amc-evolve/v1";
const FAMILY_TAG = "family:";
const MIN_TEST_FAMILIES = 5;
/** The tag AMC-Bench puts on its held-out tasks (examples/eval-suites/b-*); the loop never tunes on them. */
const HELD_OUT_TAG = "amc-bench:holdout";
/** The case digest's version: 2 hashes an omitted `required` like `required: true` (version 1 did not). */
export const CASE_DIGEST_VERSION = 2;

type SplitName = "train" | "select" | "test";

interface EvolveCase { readonly taskId: string; readonly digest: string; readonly promptDigest: string }
export interface EvolveFamily { readonly key: string; readonly taskIds: readonly string[]; readonly digests: readonly string[]; readonly cases: readonly EvolveCase[] }
export interface EvolveSplits {
  readonly partitionDigest: string;
  readonly families: Readonly<Record<SplitName, readonly EvolveFamily[]>>;
  /** Per split, the case content digests, sorted. */
  readonly digests: Readonly<Record<SplitName, readonly string[]>>;
  /** Per split, the digests of the case prompts (whitespace folded), sorted. */
  readonly promptDigests: Readonly<Record<SplitName, readonly string[]>>;
}

const fold = (text: string): string => text.trim().replace(/\s+/g, " ");
const fileDigests = (loaded: LoadedSuite, which: "fixtures" | "graderFixtures", taskId: string): string[] =>
  (loaded[which].get(taskId) ?? []).map((file) => sha256Hex(file.bytes)).sort();

/** The digest of a case's prompt alone (whitespace folded): two cases with one prompt are one case to a reader. */
export const promptDigest = (task: EvalTask): string => sha256Hex(fold(task.prompt));

/**
 * The content digest of one case: prompt, fixture bytes and check definitions; never an id, a name or a path of a
 * fixture. A criterion with `required` omitted is required, so it hashes like `required: true`.
 */
export function caseContentDigest(loaded: LoadedSuite, task: EvalTask): string {
  return sha256Hex(canonicalize({ v: CASE_DIGEST_VERSION, prompt: fold(task.prompt), fixture: fileDigests(loaded, "fixtures", task.id), graderFixture: fileDigests(loaded, "graderFixtures", task.id),
    graders: task.graders, criteria: task.criteria.map((criterion) => ({ required: criterion.required !== false, checks: criterion.checks })) }));
}

/** The family a case declares with one `family:<name>` tag; more than one is refused. */
function familyName(task: EvalTask): string {
  const tags = task.tags.filter((one) => one.startsWith(FAMILY_TAG));
  if (tags.length > 1) throw new Error(`case ${task.id} has ${tags.length} family tags; a case belongs to one family. Nothing was run.`);
  return tags.length === 0 ? `case:${task.id}` : `family:${tags[0]!.slice(FAMILY_TAG.length)}`;
}

/** The suite's families, each keyed by its sorted case digests. */
function familiesOf(loaded: LoadedSuite): EvolveFamily[] {
  const groups = new Map<string, EvalTask[]>();
  for (const task of loaded.suite.tasks) groups.set(familyName(task), [...(groups.get(familyName(task)) ?? []), task]);
  return [...groups.values()].map((tasks) => {
    const cases = tasks.map((task) => ({ taskId: task.id, digest: caseContentDigest(loaded, task), promptDigest: promptDigest(task) })).sort((a, b) => a.digest.localeCompare(b.digest));
    const digests = cases.map((one) => one.digest);
    return { key: sha256Hex(canonicalize(digests)), taskIds: cases.map((one) => one.taskId), digests, cases };
  });
}

/**
 * Refuses a suite where one case could sit in two splits: two cases with the same content, or two cases in different
 * families with the same prompt (the prompt is what a reader sees; give such cases one family tag).
 */
function refuseRepeatedContent(families: readonly EvolveFamily[]): void {
  const content = new Set<string>(), prompts = new Map<string, string>();
  for (const family of families) for (const one of family.cases) {
    if (content.has(one.digest)) throw new Error("two cases of the suite have the same content (prompt, fixture files and checks); remove one. Nothing was run.");
    content.add(one.digest);
    const owner = prompts.get(one.promptDigest);
    if (owner !== undefined && owner !== family.key) throw new Error(`cases in different families have the same prompt (case ${one.taskId} is one); give them the same family tag or change the prompt. Nothing was run.`);
    prompts.set(one.promptDigest, family.key);
  }
}
const pick = (families: readonly EvolveFamily[], keys: readonly string[]): EvolveFamily[] => families.filter((family) => keys.includes(family.key));

/** Refuses a suite holding AMC-Bench held-out cases: the loop's main and safety suites both decide what is kept, so neither may hold them. */
export function refuseHeldOut(loaded: LoadedSuite, name: string): void {
  const heldOut = loaded.suite.tasks.filter((task) => task.tags.includes(HELD_OUT_TAG)).length;
  if (heldOut > 0) throw new Error(`${name} holds ${heldOut} case${heldOut === 1 ? "" : "s"} tagged ${HELD_OUT_TAG}; held-out cases are never used for tuning, so give the loop a suite without them. Nothing was run.`);
}

/** Train, select and test families, about half, a quarter and a quarter. Refuses when test would hold fewer than five families. */
export function drawSplits(loaded: LoadedSuite): EvolveSplits {
  refuseHeldOut(loaded, "the suite");
  const families = familiesOf(loaded);
  refuseRepeatedContent(families);
  const population = (rows: readonly EvolveFamily[]) => rows.map((family) => ({ id: family.key, stratum: "all" }));
  const first = buildHoldoutPartition({ population: population(families), seed: SPLIT_SEED, validationFraction: 0.5 });
  const held = pick(families, first.strata.flatMap((row) => row.validationIds));
  const second = buildHoldoutPartition({ population: population(held), seed: `${SPLIT_SEED}/test`, validationFraction: 0.5 });
  const split = {
    train: pick(families, first.strata.flatMap((row) => row.searchIds)),
    select: pick(held, second.strata.flatMap((row) => row.searchIds)),
    test: pick(held, second.strata.flatMap((row) => row.validationIds))
  };
  if (split.test.length < MIN_TEST_FAMILIES) {
    throw new Error(`the test split would hold ${split.test.length} case famil${split.test.length === 1 ? "y" : "ies"} (the suite has ${families.length}); `
      + `at least ${MIN_TEST_FAMILIES} are needed, so add case families until the suite has at least ${MIN_TEST_FAMILIES * 4}. Nothing was run.`);
  }
  const digests = (rows: readonly EvolveFamily[]) => rows.flatMap((family) => family.digests).sort();
  const prompts = (rows: readonly EvolveFamily[]) => [...new Set(rows.flatMap((family) => family.cases.map((one) => one.promptDigest)))].sort();
  return { partitionDigest: sha256Hex(canonicalize({ first: first.digest, second: second.digest })), families: split,
    digests: { train: digests(split.train), select: digests(split.select), test: digests(split.test) },
    promptDigests: { train: prompts(split.train), select: prompts(split.select), test: prompts(split.test) } };
}

/**
 * The task ids of one split, ordered by case content digest: an order that says nothing about the rest of the suite
 * (suite order would show where held-out cases sit). `loaded` is checked to hold every id.
 */
export function splitTaskIds(loaded: LoadedSuite, families: readonly EvolveFamily[]): string[] {
  const cases = families.flatMap((family) => family.cases).sort((a, b) => a.digest.localeCompare(b.digest));
  for (const one of cases) if (!loaded.suite.tasks.some((task) => task.id === one.taskId)) throw new Error(`case ${one.taskId} is not in the suite`);
  return cases.map((one) => one.taskId);
}
