/**
 * HP-37 part B: `amc evolve propose`, landing an evolved persona in a deployment workspace as a new version that runs
 * only after version approval (docs/AGENT_EVOLUTION.md, "Landing a persona").
 *
 * In order, each step a refusal recorded as a signed audit row:
 * 1. a person signed in as OWNER (agent mode and AI-agent markers refused), one proposal at a time;
 * 2. the evidence bundle and its receipt are signed by an evaluator key an owner pinned here;
 * 3. the verdict is IMPROVED; the receipt reconciles with the bundle's evidence (`reconcileReceipt`);
 * 4. the safety suite it ran is on this workspace's approved list;
 * 5. the persona file is the measured bytes; the base preset here is the measured baseline (its digest) and is the
 *    preset the agent's latest granted version ran; the workspace has a signed `block` update policy, so while that
 *    policy stays `block` the new version cannot run before it is approved;
 *    the evolve records are anchored on this machine (or the person accepted that they are not);
 * 6. none of its test case or prompt digests was used by an earlier proposal here; the proposal is recorded (spending
 *    them) before the preset is written, so a crash in between leaves them spent and a rerun of the same receipt
 *    completes the publication;
 * 7. the derived preset `evolve-<loop>` (the base preset with only the persona replaced) is published under the
 *    presets lock, only if the presets file is still the one read (expected prior digest) and has no preset of that id.
 * A pack loop of `amc evolve meta` lands only with its meta receipt (`metaReceiptPath`), bound by digest into the
 * proposal note and the derived preset (src/evolve/evolveMetaLanding.ts). It approves nothing and starts nothing.
 */
import { join, resolve } from "node:path";
import YAML from "yaml";
import { readNativeUpdatePolicy } from "../approvals/nativeUpdatePolicyRecord.js";
import { resolveAgentId } from "../fleet/paths.js";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { preparePresetsAsync, presetCompositionDigest, readPresets, resolvePreset, type AgentPreset } from "../presets/agentPresets.js";
import { readFileBounded } from "../utils/boundedRead.js";
import { sha256Hex } from "../utils/hash.js";
import { bundleSignedBy, readBundle, reconcileBundle, type EvolveBundle } from "./evolveBundle.js";
import { personaDigest } from "./evolvePatch.js";
import type { EvolveReceipt } from "./evolveReceipt.js";
import { admitMetaLanding } from "./evolveMetaLanding.js";
import { assertProductionBase } from "./evolveProduction.js";
import { recordRefusal, UNANCHORED } from "./evolveRows.js";
import { evaluatorKeyFingerprint, evolveState, ownerActor, recordProposal, type ProposalRecord } from "./evolveTrust.js";

const MAX_PERSONA_BYTES = 16 * 1024;

export interface ProposeInput { readonly workspace: string; readonly bundlePath: string; readonly personaPath: string; readonly agentId: string; readonly presetId?: string; readonly sessionTokenFile: string;
  /** The person accepts evolve rows this machine cannot check for rollback (`--accept-unanchored-trust`). */
  readonly acceptUnanchored?: boolean;
  /** The meta receipt a held-out pack loop of `amc evolve meta` belongs to (`--meta-receipt`). */
  readonly metaReceiptPath?: string }
export interface ProposeResult { readonly record: ProposalRecord; readonly resumed: boolean; readonly receipt: EvolveReceipt }

/** The receipt, once its signatures, verdict, evidence and safety suite are accepted here. */
function admitReceipt(trust: ReturnType<typeof evolveState>, bundle: EvolveBundle): { receipt: EvolveReceipt; key: string } {
  const pinned = [...trust.keys.values()].map((entry) => entry.value);
  const key = pinned.find((pem) => bundleSignedBy(bundle, [pem]));
  if (key === undefined) throw new Error("the evidence bundle or its receipt is not signed by an evaluator key this workspace pinned. A key that comes with a bundle authenticates nothing; an owner pins the evaluation workspace's key with amc evolve trust add --evaluator-key <file>");
  const receipt = bundle.receipt;
  if (receipt.verdict !== "IMPROVED") throw new Error(`the receipt's verdict is ${receipt.verdict}; only an IMPROVED persona can be proposed`);
  let problems: string[];
  try { problems = reconcileBundle(bundle); } catch (error) { problems = [error instanceof Error ? error.message : String(error)]; }
  if (problems.length > 0) throw new Error(`the receipt does not match the evidence in the bundle: ${problems.join("; ")}`);
  if (receipt.candidate === null || receipt.numbers === null) throw new Error("an IMPROVED receipt without a candidate or numbers is not accepted");
  if (!trust.suites.has(receipt.safety.suitePin)) throw new Error(`the safety suite this loop ran (pin ${receipt.safety.suitePin}) is not approved here; an owner approves it with amc evolve trust add --safety-suite <file>`);
  return { receipt, key };
}

/** The persona file's bytes, which must be exactly the measured candidate. */
function measuredPersona(path: string, digest: string): string {
  let bytes: Buffer;
  try { bytes = readFileBounded(resolve(path), MAX_PERSONA_BYTES); }
  catch { throw new Error(`--persona must be a plain file (not a link) of at most ${MAX_PERSONA_BYTES} bytes`); }
  if (sha256Hex(bytes) !== digest) throw new Error("--persona is not the persona the loop measured (its digest differs from the receipt's candidate)");
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error("--persona is not UTF-8 text");
  return text;
}

/** The deployment's base preset, which must be the preset the loop measured as its baseline. */
function measuredBase(workspace: string, agentId: string, receipt: EvolveReceipt, presetId: string | undefined): AgentPreset {
  const measured = receipt.baseline.preset;
  if (measured === null) throw new Error("the loop measured a persona file, not a preset, so nothing shows its baseline is what production runs; run the loop with --preset <the production preset>");
  const resolved = resolvePreset(workspace, presetId ?? measured.id);
  if (!resolved.ok) throw new Error(resolved.reason);
  if (presetCompositionDigest(resolved.preset) !== measured.digest || personaDigest(resolved.preset.persona ?? "") !== receipt.baseline.personaDigest) {
    throw new Error(`preset ${resolved.preset.id} here is not the preset the loop measured (its digest differs), so the measured baseline is not what production runs`);
  }
  assertProductionBase(workspace, agentId, { id: resolved.preset.id, digest: measured.digest });
  return resolved.preset;
}

/** The base preset with only the persona replaced; refused unless the persona survives the presets file encoding byte for byte. */
function derivedPreset(base: AgentPreset, loopId: string, persona: string, metaBinding: string | null): AgentPreset {
  const derived = { ...base, id: `evolve-${loopId}`, description: `Persona evolved by loop ${loopId} from preset ${base.id}; runs only after version approval${metaBinding === null ? "" : `. ${metaBinding}`}`, persona };
  const decoded = (YAML.parse(YAML.stringify({ presets: [derived] })) as { presets: AgentPreset[] }).presets[0]!;
  if (decoded.persona === undefined || personaDigest(decoded.persona) !== personaDigest(persona)) throw new Error("the persona does not survive the presets file encoding unchanged");
  return derived;
}

/** Publishes the preset under the presets lock, only over the presets file this read saw, never replacing a preset. */
async function publish(workspace: string, derived: AgentPreset): Promise<void> {
  const read = readPresets(workspace);
  if (!read.ok) throw new Error(read.reason);
  if (read.presets.some((one) => one.id === derived.id)) throw new Error(`a preset named ${derived.id} already exists; it is not replaced`);
  const prepared = await preparePresetsAsync(workspace, [...read.presets, derived], { assertInputsCurrent: () => {
    const now = readPresets(workspace);
    if (!now.ok || now.sha256 !== read.sha256) throw new Error("the signed presets changed while the proposal was written; nothing was replaced; run propose again");
  } });
  prepared.publish();
  const written = resolvePreset(workspace, derived.id);
  if (!written.ok || presetCompositionDigest(written.preset) !== presetCompositionDigest(derived)) throw new Error(`preset ${derived.id} was not written as proposed`);
}

/** Whether the proposal is new, a rerun after a crash before publication (same receipt, preset absent), or refused. */
function priorState(workspace: string, prior: readonly ProposalRecord[], record: ProposalRecord, receipt: EvolveReceipt): "new" | "resume" {
  const same = prior.find((one) => one.receiptDigest === record.receiptDigest);
  if (same !== undefined) {
    if (same.agentId !== record.agentId || same.derivedPreset.digest !== record.derivedPreset.digest) throw new Error(`this receipt was already proposed here for agent ${same.agentId} as preset ${same.derivedPreset.id}`);
    if (readPresets(workspace).ok && resolvePreset(workspace, record.derivedPreset.id).ok) throw new Error(`this receipt was already proposed here as preset ${record.derivedPreset.id}; its test cases are spent`);
    return "resume";
  }
  if (prior.some((one) => one.derivedPreset.id === record.derivedPreset.id)) throw new Error(`loop ${record.loopId} was already proposed here from another receipt; a loop id lands once`);
  const presets = readPresets(workspace);
  if (!presets.ok) throw new Error(presets.reason);
  if (presets.presets.some((one) => one.id === record.derivedPreset.id)) throw new Error(`a preset named ${record.derivedPreset.id} already exists; it is not replaced`);
  const spent = new Map(prior.flatMap((one) => [...one.testDigests, ...one.testPromptDigests].map((digest) => [digest, one.loopId] as const)));
  const reused = [...receipt.corpus.digests.test, ...receipt.corpus.promptDigests.test].find((digest) => spent.has(digest));
  if (reused !== undefined) throw new Error(`the receipt's test cases were already used by the proposal of loop ${spent.get(reused)} here (case ${reused.slice(0, 12)}); a result measured on spent test cases is not landed`);
  return "new";
}

async function proposeLocked(input: ProposeInput, actor: string, seen: (loopId: string) => void): Promise<ProposeResult> {
  const { workspace } = input;
  const trust = evolveState(workspace);
  if (trust.anchor.state === "rolled-back") throw new Error(`the evolve records here cannot be trusted: ${trust.anchor.reason}`);
  if (trust.anchor.state === "unanchored" && input.acceptUnanchored !== true) throw new Error(UNANCHORED);
  const bundle = readBundle(input.bundlePath);
  seen(bundle.loopId);
  const { receipt, key } = admitReceipt(trust, bundle);
  const agentId = resolveAgentId(workspace, input.agentId);
  const metaBinding = admitMetaLanding({ path: input.metaReceiptPath, receipt, pinnedKeys: [...trust.keys.values()].map((entry) => entry.value), agentId, prior: trust.proposals });
  const persona = measuredPersona(input.personaPath, receipt.candidate!.personaDigest);
  const policy = readNativeUpdatePolicy(workspace);
  if (policy.state !== "verified" || policy.outcome !== "block") throw new Error("this workspace needs a signed update policy with enforcement block first (amc lifecycle update-policy); without it the new preset could run before anyone approved it");
  const base = measuredBase(workspace, agentId, receipt, input.presetId);
  const derived = derivedPreset(base, receipt.loopId, persona, metaBinding);
  const record: ProposalRecord = { loopId: receipt.loopId, agentId, receiptDigest: receipt.signature.digestSha256,
    evaluatorKey: evaluatorKeyFingerprint(key), note: metaBinding === null ? receipt.note : `${receipt.note} ${metaBinding}`, isolation: receipt.isolation, numbers: receipt.numbers!, basePreset: { id: base.id, digest: presetCompositionDigest(base) },
    baselinePersonaDigest: receipt.baseline.personaDigest, derivedPreset: { id: derived.id, digest: presetCompositionDigest(derived) }, candidatePersonaDigest: personaDigest(persona),
    safetySuitePin: receipt.safety.suitePin, testDigests: receipt.corpus.digests.test, testPromptDigests: receipt.corpus.promptDigests.test, actor };
  const state = priorState(workspace, trust.proposals, record, receipt);
  if (state === "new") recordProposal(workspace, record, { acceptUnanchored: input.acceptUnanchored === true });
  await publish(workspace, derived);
  return { record, resumed: state === "resume", receipt };
}

/** Lands an evolved persona as a new preset that, under a `block` update policy, runs only after version approval; every refusal is recorded. */
export async function proposeEvolved(input: ProposeInput): Promise<ProposeResult> {
  let actor: string | null = null, loopId: string | null = null;
  try {
    actor = ownerActor(input.workspace, input.sessionTokenFile, "Proposing an evolved persona");
    const owner = actor;
    return await withControlFileLockAsync({ root: join(input.workspace, ".amc"), name: "evolve-propose", timeoutMs: 0,
      operation: () => proposeLocked(input, owner, (id) => { loopId = id; }) });
  } catch (error) {
    recordRefusal(input.workspace, { command: "evolve propose", loopId, actor, error });
    throw error;
  }
}
