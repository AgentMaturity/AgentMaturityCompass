/**
 * HP-39: running `amc evolve meta` (src/evolve/evolveMeta.ts holds the rules and the receipt). Before the first pack
 * loop spends anything, every pack passes every check `evolve run` makes (`checkEvolveInputs`, spent cases included),
 * the packs are distinct by digest, and no held-out pack shares a case (content or prompt digest) with any other pack.
 * A rerun with the same meta id continues: a finished pack loop is read back through its verified receipt, an
 * unfinished one is continued by the existing loop, and the meta receipt is derived again from the pack receipts.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadEvalSuite, type LoadedSuite } from "../eval/suiteLoader.js";
import { resolvedTrialRoute } from "../experiments/nativeTrialRunner.js";
import { ControlFileLockError, withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { checkEvolveInputs, runEvolve, type EvolveRunOptions } from "./evolveLoop.js";
import { META_ID, metaBody, metaReceiptPath, verifiedPack, walk, writeMetaReceipt, type MetaPack, type MetaPlan, type MetaReceiptBody, type PackSpec } from "./evolveMeta.js";
import { personaDigest } from "./evolvePatch.js";
import { assertSqliteStore } from "./evolvePreflight.js";
import { receiptPath } from "./evolveReceipt.js";
import { journalState, suitePin } from "./evolveRuns.js";
import { caseContentDigest, promptDigest } from "./evolveSplit.js";

const MAX_PACKS = 8;

interface MetaRunOptions extends Omit<EvolveRunOptions, "suitePath" | "loopId" | "meta"> {
  readonly metaId: string;
  readonly searchSuitePaths: readonly string[];
  readonly heldOutSuitePaths: readonly string[];
  /** Candidates given in place of the editor; the propose phase is skipped. */
  readonly candidates?: readonly string[];
}

/** Refuses packs that repeat each other, and any case a held-out pack shares with another pack by content or prompt. */
function refuseOverlap(search: readonly LoadedSuite[], heldOut: readonly LoadedSuite[]): void {
  const all = [...search.map((loaded) => ({ loaded, held: false })), ...heldOut.map((loaded) => ({ loaded, held: true }))];
  const pins = all.map(({ loaded }) => suitePin(loaded));
  if (new Set(pins).size !== pins.length) throw new Error("two packs are the same pack (same suite, fixtures and checks); every pack is given once. Nothing was run.");
  const owner = new Map<string, number>();
  for (const [index, { loaded }] of all.entries()) {
    for (const task of loaded.suite.tasks) for (const digest of new Set([caseContentDigest(loaded, task), promptDigest(task)])) {
      const first = owner.get(digest);
      if (first !== undefined && first !== index && (all[first]!.held || all[index]!.held)) {
        throw new Error(`case ${task.id} of pack ${loaded.suite.suiteId} repeats a case of pack ${all[first]!.loaded.suite.suiteId} (same content or prompt); a held-out pack shares no case with any other pack. Nothing was run.`);
      }
      if (first === undefined) owner.set(digest, index);
    }
  }
}

function packOptions(options: MetaRunOptions, spec: PackSpec): EvolveRunOptions {
  const { metaId: _metaId, searchSuitePaths, heldOutSuitePaths, candidates: _candidates, ...rest } = options;
  return { ...rest, suitePath: (spec.role === "held-out" ? heldOutSuitePaths : searchSuitePaths)[spec.pack]!, loopId: spec.loopId,
    meta: { metaLoopId: options.metaId, role: spec.role, ...(spec.candidates === undefined ? {} : { candidates: spec.candidates }) } };
}

/** Every check before any spend; returns the plan. */
function preflight(options: MetaRunOptions): MetaPlan {
  assertSqliteStore(options.workspace);
  if (!META_ID.test(options.metaId)) throw new Error("--meta-id must be 1-40 characters of a-z, 0-9 and -, starting with a letter or digit");
  const counts = [options.searchSuitePaths.length, options.heldOutSuitePaths.length];
  if (counts[0]! < 2 || counts[0]! > MAX_PACKS || counts[1]! < 1 || counts[1]! > MAX_PACKS) throw new Error(`give 2 to ${MAX_PACKS} search packs (--packs) and 1 to ${MAX_PACKS} held-out packs (--holdout-packs). Nothing was run.`);
  if (journalState(options.workspace, options.metaId) !== "absent") throw new Error(`an evolve loop named ${options.metaId} exists here; give the meta loop another id. Nothing was run.`);
  const search = options.searchSuitePaths.map((path) => loadEvalSuite(path)), heldOut = options.heldOutSuitePaths.map((path) => loadEvalSuite(path));
  refuseOverlap(search, heldOut);
  const given = options.candidates === undefined ? null : [...options.candidates];
  // A rerun keeps where the candidates came from: the editor's pack loops, or the given files (src/evolve/evolveMeta.ts).
  const started = (id: string) => journalState(options.workspace, `${options.metaId}-${id}`) !== "absent";
  if (given !== null ? started("a1") : started("b1") && !started("a1")) {
    throw new Error(`meta loop ${options.metaId} started ${given !== null ? "with candidates from the editor; rerun it without" : "with given candidates; rerun it with the same"} --candidate-file, or use a new meta id. Nothing was run.`);
  }
  // A pack loop that already started (a rerun) was checked when it started; its own test claim now reads as spent.
  // `role` is the one the check runs under: a held-out pack is checked on its own suite, as a loop without candidates.
  const check = (spec: PackSpec, role: PackSpec["role"] = spec.role) => {
    if (journalState(options.workspace, spec.loopId) !== "absent") return;
    const loop = packOptions(options, spec);
    checkEvolveInputs({ ...loop, meta: { ...loop.meta!, role } });
  };
  for (const pack of search.keys()) check({ loopId: `${options.metaId}-b${pack + 1}`, phase: "measure", pack, role: "search", ...(given === null ? {} : { candidates: given }) });
  // The frozen candidate is not known yet: the held-out packs get every check that does not depend on it.
  for (const pack of heldOut.keys()) check({ loopId: `${options.metaId}-h${pack + 1}`, phase: "test", pack, role: "held-out" }, "search");
  const pack = (loaded: LoadedSuite): MetaPack => ({ suiteId: loaded.suite.suiteId, packDigest: suitePin(loaded) });
  const provider = { ...options.provider, maxSteps: options.provider.maxSteps ?? search[0]!.suite.defaults.maxSteps };
  return { metaId: options.metaId, searchPacks: search.map(pack), heldOutPacks: heldOut.map(pack), baseline: { personaDigest: personaDigest(options.baselinePersona), preset: options.basePreset ?? null },
    route: resolvedTrialRoute(provider), measured: { safetySuitePin: suitePin(loadEvalSuite(options.safetySuitePath)), attempts: options.attempts ?? 1 }, given };
}

async function runLocked(options: MetaRunOptions): Promise<{ path: string; receipt: MetaReceiptBody }> {
  if (existsSync(metaReceiptPath(options.workspace, options.metaId))) throw new Error(`meta loop ${options.metaId} has finished; read it with: amc evolve show ${options.metaId}`);
  const plan = preflight(options);
  const outcome = await walk(plan, async (spec) => {
    if (!existsSync(receiptPath(options.workspace, spec.loopId))) {
      options.onProgress?.(`meta ${options.metaId}: pack loop ${spec.loopId} (${spec.phase})`);
      await runEvolve(packOptions(options, spec));
    }
    return verifiedPack(options.workspace, spec.loopId);
  });
  const body = metaBody(plan, outcome);
  return { path: writeMetaReceipt(options.workspace, body), receipt: body };
}

/** One meta loop at a time per evaluation workspace; each pack loop also takes the existing one-loop lock. */
export async function runEvolveMeta(options: MetaRunOptions): Promise<{ path: string; receipt: MetaReceiptBody }> {
  try {
    return await withControlFileLockAsync({ root: join(options.workspace, ".amc"), name: "evolve-meta", timeoutMs: 0, operation: () => runLocked(options) });
  } catch (error) {
    if (error instanceof ControlFileLockError) throw new Error("another meta loop is running in this evaluation workspace; wait for it to finish. Nothing was run.");
    throw error;
  }
}
