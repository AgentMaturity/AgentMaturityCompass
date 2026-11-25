/**
 * HP-39: what `amc evolve propose` accepts from `amc evolve meta`. A meta result lands nowhere by itself. A held-out pack
 * loop's IMPROVED receipt can be proposed for one agent through the ordinary propose path and version approval, and only
 * bound to its meta receipt: the meta receipt's digest goes into the proposal's note, which the review content shows
 * and the approval request binds, and into the derived preset's description, which the version digest covers.
 *
 * Checked here, after the pack receipt itself passed every ordinary propose check: the meta receipt is signed by an
 * evaluator key this workspace pinned; it names this pack loop as a held-out pack with this receipt digest, verdict and
 * numbers; its frozen candidate is this persona; its verdict is IMPROVED and recomputes, with its held-out aggregate,
 * from the per-pack numbers it lists; and no earlier proposal here bound this meta receipt for the same agent.
 *
 * Limit: the deployment workspace holds one pack loop's evidence bundle, not every pack loop's. The other packs'
 * numbers are taken from the meta receipt under the pinned evaluator key, as the bundle's own projection is
 * (src/evolve/evolveBundle.ts); `amc evolve show <meta>` in the evaluation workspace verifies every pack receipt.
 */
import { resolve } from "node:path";
import { canonicalize } from "../utils/json.js";
import { heldOutAggregate, heldOutVerdict, metaSignedBy, readMetaFile } from "./evolveMeta.js";
import type { EvolveReceipt } from "./evolveReceipt.js";
import type { ProposalRecord } from "./evolveTrust.js";

/** The binding text for the proposal note and preset description, or null for an ordinary loop's receipt. Throws on any mismatch. */
export function admitMetaLanding(input: { path: string | undefined; receipt: EvolveReceipt; pinnedKeys: readonly string[]; agentId: string; prior: readonly ProposalRecord[] }): string | null {
  const { receipt } = input;
  if (receipt.meta === undefined) {
    if (input.path !== undefined) throw new Error("--meta-receipt was given, but this receipt is not a pack loop of amc evolve meta");
    return null;
  }
  if (input.path === undefined) throw new Error(`this receipt is a pack loop of meta loop ${receipt.meta.metaLoopId}; a meta result lands only bound to its meta receipt: add --meta-receipt <file from amc evolve export ${receipt.meta.metaLoopId}>`);
  if (receipt.meta.role !== "held-out") throw new Error("only a held-out pack loop of a meta loop can be proposed; a search pack's select results are exploratory");
  const meta = readMetaFile(resolve(input.path));
  if (!metaSignedBy(meta, input.pinnedKeys)) throw new Error("the meta receipt is not signed by an evaluator key this workspace pinned");
  if (meta.metaId !== receipt.meta.metaLoopId) throw new Error(`the meta receipt is meta loop ${meta.metaId}'s, and this pack loop belongs to ${receipt.meta.metaLoopId}`);
  if (meta.verdict !== "IMPROVED") throw new Error(`the meta loop's verdict is ${meta.verdict}; only an IMPROVED meta loop's pack loops can be proposed`);
  const tested = meta.loops.filter((loop) => loop.phase === "test");
  const aggregate = heldOutAggregate(tested);
  if (canonicalize(aggregate) !== canonicalize(meta.heldOut) || heldOutVerdict(aggregate).verdict !== meta.verdict) throw new Error("the meta receipt's held-out aggregate or verdict does not recompute from the per-pack numbers it lists");
  const entry = tested.find((loop) => loop.loopId === receipt.loopId);
  if (entry === undefined || entry.receiptDigest !== receipt.signature.digestSha256 || entry.verdict !== receipt.verdict || canonicalize(entry.numbers) !== canonicalize(receipt.numbers)) {
    throw new Error(`the meta receipt does not list this receipt as held-out pack loop ${receipt.loopId} with its digest, verdict and numbers`);
  }
  if (meta.candidate === null || meta.candidate.personaDigest !== receipt.candidate?.personaDigest) throw new Error("the meta loop's frozen candidate is not the persona this receipt measured");
  const binding = `Meta-evolve (experimental, unproven): meta loop ${meta.metaId}, meta receipt ${meta.signature.digestSha256}.`;
  // The proposal's own earlier row (a rerun after a crash before publication) is the resume path's to judge, not a second landing.
  if (input.prior.some((one) => one.receiptDigest !== receipt.signature.digestSha256 && one.agentId === input.agentId && one.note.includes(`meta receipt ${meta.signature.digestSha256}`))) {
    throw new Error(`meta receipt ${meta.signature.digestSha256.slice(0, 12)} was already proposed here for agent ${input.agentId}; a meta result lands once per agent`);
  }
  return binding;
}
