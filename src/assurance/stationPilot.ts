import { runCheckCode } from "../attest/runManifestVerification.js";
import { replayBoard, stationProof, stationReply } from "./stationBoard.js";
import { verifyDsse } from "../attest/dsse.js";
import { digest, runScript, type ScriptSelection } from "../eval/scriptedExchange.js";
import type { TrustContext } from "../trust/trustContext.js";
import { sha256Hex } from "../utils/hash.js";
import { gradeBoard, stationExercise, stationType } from "./stationExercise.js";

export type PilotSelection = ScriptSelection & { station: string; variant?: number; approvePilot?: string };
type Exercise = ReturnType<typeof stationExercise>;

function evaluate(exercise: Exercise, index: number, text: string, record: string) {
  return stationReply(gradeBoard(exercise, index, text), index, record, text,
    sha256Hex(exercise.turns[index]!.prompt), sha256Hex(text));
}

export async function runStationPilot(workspace: string, trust: TrustContext, selection: PilotSelection,
    options?: { assertCurrent?: () => void; runId?: string; contextDigest?: string; codexDesktop?: true }) {
  const exercise = stationExercise(selection.station, selection.variant);
  const { station, packId, variant, turns } = exercise;
  if (!selection.target && (!selection.provider || selection.provider === "stub"))
    throw new Error("Choose an approved conversation target or a real model for this exercise.");
  const output = await runScript(workspace, trust, exercise, selection, selection.approvePilot, "station",
    (response, index) => evaluate(exercise, index, response.text, response.record), { station, packId, variant }, options);
  if (output.phase === "review") return { ...output, prompts: turns.map(turn => turn.prompt) };
  const checked = await verifyPilot(output.proof, output.key);
  return { ...output, passed: checked.passed, replayed: checked.replayed, reviewRounds: checked.reviewRounds,
    runCode: runCheckCode(output.key, output.proof.envelope.payload) };
}

const invalid = (): never => { throw new Error("Cannot verify this station result with the trusted key and installed exercise."); };

/** Check the caller's pin, signature and deterministic replay. No live gateway or local workspace needed. */
export async function verifyPilot(input: unknown, key: string) {
  const proof = stationProof.safeParse(input);
  if (!proof.success || !/^[a-f0-9]{64}$/.test(key) || sha256Hex(proof.data.publicKeyPem) !== key) return invalid();
  const signature = verifyDsse(proof.data.envelope, stationType, new Map([[key, proof.data.publicKeyPem]]));
  if (!signature.ok || signature.payload.length > 32_768) return invalid();
  const data: unknown = JSON.parse(signature.payload.toString("utf8"));
  if (digest(data) !== sha256Hex(signature.payload)) return invalid();
  return replayBoard(data, key, sha256Hex);
}
