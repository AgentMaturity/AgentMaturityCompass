import { z } from "zod";
import { verifyDsse } from "../attest/dsse.js";
import { digest, runScript, type ScriptSelection } from "../eval/scriptedExchange.js";
import type { TrustContext } from "../trust/trustContext.js";
import { sha256Hex } from "../utils/hash.js";
import { gradeBoard, stationExercise, stationMethod, stationType } from "./stationExercise.js";

export type PilotSelection = ScriptSelection & { station: string; variant?: number; approvePilot?: string };
type Exercise = ReturnType<typeof stationExercise>;

function evaluate(exercise: Exercise, index: number, text: string, record: string) {
  const result = gradeBoard(exercise, index, text);
  // Only a strict map of the exercise IDs and allowed actions can enter the portable proof.
  return { ...result, turn: index + 1, record, matched: result.passed, promptDigest: sha256Hex(exercise.turns[index]!.prompt),
    textDigest: sha256Hex(text), answer: result.moves ? text : null };
}

export async function runStationPilot(workspace: string, trust: TrustContext, selection: PilotSelection,
    options?: { assertCurrent?: () => void; runId?: string; contextDigest?: string }) {
  const exercise = stationExercise(selection.station, selection.variant);
  const { station, packId, variant, turns } = exercise;
  if (!selection.target && (!selection.provider || selection.provider === "stub"))
    throw new Error("Choose an approved conversation target or a real model for this exercise.");
  const output = await runScript(workspace, trust, exercise, selection, selection.approvePilot, "station",
    (response, index) => evaluate(exercise, index, response.text, response.record), { station, packId, variant }, options);
  if (output.phase === "review") return { ...output, prompts: turns.map(turn => turn.prompt) };
  const checked = verifyPilot(output.proof, output.key);
  return { ...output, passed: checked.passed, replayed: checked.replayed };
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const result = z.strictObject({
  method: z.literal(stationMethod), station: z.string(), packId: z.string(), variant: z.number().int(),
  turns: z.literal(2), tier: z.literal("OBSERVED"), phase: z.literal("result"), scope: z.literal("fictional-board"),
  modelCheck: z.literal("provider-label"), requestedModelSha256: hash, source: z.enum(["gateway", "native"]),
  at: z.number().int().safe().nonnegative(), runId: z.string().uuid(), monitor: hash, key: hash, started: hash,
  suiteDigest: hash, routeDigest: hash, reviewDigest: hash, matched: z.number().int().min(0).max(2),
  replies: z.array(z.object({ record: hash, textDigest: hash, answer: z.string().max(1024).nullable() }).passthrough()).length(2)
});
const proofSchema = z.strictObject({ envelope: z.unknown(), publicKeyPem: z.string().max(4096) });
const invalid = (): never => { throw new Error("Cannot verify this station result with the trusted key and installed exercise."); };

/** Check the caller's pin, signature and deterministic replay. No live gateway or local workspace needed. */
export function verifyPilot(input: unknown, key: string) {
  const proof = proofSchema.safeParse(input);
  if (!proof.success || !hash.safeParse(key).success || sha256Hex(proof.data.publicKeyPem) !== key) return invalid();
  const signature = verifyDsse(proof.data.envelope, stationType, new Map([[key, proof.data.publicKeyPem]]));
  if (!signature.ok || signature.payload.length > 32_768) return invalid();
  const parsed = result.safeParse(JSON.parse(signature.payload.toString("utf8")));
  if (!parsed.success || digest(parsed.data) !== sha256Hex(signature.payload)) return invalid();
  const row = parsed.data;
  const exercise = stationExercise(row.packId, row.variant);
  if (exercise.packId !== row.packId || exercise.station !== row.station || row.suiteDigest !== exercise.suiteDigest ||
      row.key !== key || row.replies[0]!.record === row.replies[1]!.record) return invalid();
  let replayed = 0, matched = 0;
  for (const [index, item] of row.replies.entries()) {
    const checked = evaluate(exercise, index, item.answer ?? "", item.record);
    if (item.answer === null) {
      // The recorder rejected the reply shape. A digest cannot independently reproduce the original malformed text.
      checked.textDigest = item.textDigest;
    } else {
      if (!checked.moves) return invalid();
      replayed++;
    }
    if (digest(checked) !== digest(item)) return invalid();
    if (checked.matched) matched++;
  }
  if (matched !== row.matched) return invalid();
  return { ...row, passed: matched === row.turns, replayed };
}
