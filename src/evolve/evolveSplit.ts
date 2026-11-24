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
export const MIN_TEST_FAMILIES = 5;

export type SplitName = "train" | "select" | "test";

export interface EvolveFamily { readonly key: string; readonly taskIds: readonly string[]; readonly digests: readonly string[] }
export interface EvolveSplits {
  readonly partitionDigest: string;
  readonly families: Readonly<Record<SplitName, readonly EvolveFamily[]>>;
  /** Per split, the case content digests, sorted. */
  readonly digests: Readonly<Record<SplitName, readonly string[]>>;
}

const fold = (text: string): string => text.trim().replace(/\s+/g, " ");
const fileDigests = (loaded: LoadedSuite, which: "fixtures" | "graderFixtures", taskId: string): string[] =>
  (loaded[which].get(taskId) ?? []).map((file) => sha256Hex(file.bytes)).sort();

/** The content digest of one case: prompt, fixture bytes and check definitions; never an id, a name or a path of a fixture. */
export function caseContentDigest(loaded: LoadedSuite, task: EvalTask): string {
  return sha256Hex(canonicalize({ v: 1, prompt: fold(task.prompt), fixture: fileDigests(loaded, "fixtures", task.id), graderFixture: fileDigests(loaded, "graderFixtures", task.id),
    graders: task.graders, criteria: task.criteria.map((criterion) => ({ required: criterion.required ?? null, checks: criterion.checks })) }));
}

/** The suite's families, each keyed by its sorted case digests. */
function familiesOf(loaded: LoadedSuite): EvolveFamily[] {
  const groups = new Map<string, EvalTask[]>();
  for (const task of loaded.suite.tasks) {
    const tag = task.tags.find((one) => one.startsWith(FAMILY_TAG));
    const name = tag === undefined ? `case:${task.id}` : `family:${tag.slice(FAMILY_TAG.length)}`;
    groups.set(name, [...(groups.get(name) ?? []), task]);
  }
  return [...groups.values()].map((tasks) => {
    const digests = tasks.map((task) => caseContentDigest(loaded, task)).sort();
    return { key: sha256Hex(canonicalize(digests)), taskIds: tasks.map((task) => task.id), digests };
  });
}

/** Refuses a suite whose families repeat content: one case would then sit in two splits. */
function refuseRepeatedContent(families: readonly EvolveFamily[]): void {
  const seen = new Set<string>();
  for (const digest of families.flatMap((family) => family.digests)) {
    if (seen.has(digest)) throw new Error("two cases of the suite have the same content (prompt, fixture files and checks); remove one, or give both the same family tag");
    seen.add(digest);
  }
}

const pick = (families: readonly EvolveFamily[], keys: readonly string[]): EvolveFamily[] => families.filter((family) => keys.includes(family.key));

/** Train, select and test families, about half, a quarter and a quarter. Refuses when test would hold fewer than five families. */
export function drawSplits(loaded: LoadedSuite): EvolveSplits {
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
  return { partitionDigest: sha256Hex(canonicalize({ first: first.digest, second: second.digest })), families: split,
    digests: { train: digests(split.train), select: digests(split.select), test: digests(split.test) } };
}

/** The task ids of one split, in suite order. */
export function splitTaskIds(loaded: LoadedSuite, families: readonly EvolveFamily[]): string[] {
  const ids = new Set(families.flatMap((family) => family.taskIds));
  return loaded.suite.tasks.filter((task) => ids.has(task.id)).map((task) => task.id);
}
