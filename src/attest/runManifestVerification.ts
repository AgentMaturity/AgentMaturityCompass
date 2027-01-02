import jcs from "canonicalize";
import { sha256Hex } from "../utils/hash.js";
import { verifyDsse } from "./dsse.js";
import { PRACTICE_PAYLOAD, practiceEntry, prepareInboxReplay, unpackPracticeFile } from "../diagnostic/practice/evidence.js";
import { signingKeyIdentity } from "../keys/algorithmPolicy.js";
import { checkReservation, checkVerdict, REPLY_TYPE, withoutReplyProof } from "./replyCheckSchema.js";
import { replayReplyAttachment, unpackReplyFile } from "./replyEvidence.js";
import { fileSchema, readRunSummary, runDigest, MANIFEST_PAYLOAD, runManifestSchema, type RunManifest } from "./runManifestSchema.js";
export { MANIFEST_PAYLOAD, runManifestSchema, type RunManifest } from "./runManifestSchema.js";

/** This verifier never loads a workspace, calls a provider or accepts a trust decision from the file. */
export function runCheckCode(keyFingerprint: string, payload: string): string {
  return `AMC1-${runDigest.parse(keyFingerprint)}-${sha256Hex(payload)}`;
}

export function verifyRunCode(input: unknown, code: string) {
  return openRun(input, code).verified;
}

function openRun(input: unknown, code: string) {
  const { manifest, proof } = unpackPracticeFile(input);
  const file = fileSchema.parse(manifest);
  const key = /^AMC1-([0-9a-f]{64})-[0-9a-f]{64}$/.exec(code)?.[1];
  if (!key || runCheckCode(key, file.envelope.payload) !== code) throw new Error("The file does not match this run code.");
  const { run, verdict } = verifyRunWithReply(file, key);
  const record = { run, key, publicKeyPem: file.publicKeyPem };
  const verified = { ...record, ...(proof ? { practice: replayInbox(proof, record) } : {}) };
  return { verified, checked: verdict };
}

/** Verify the whole file before reporting a signed summary. Never include private text in CLI output. */
export async function verifyRunFile(bytes: Uint8Array, code: string) {
  const { manifest, attachment } = unpackReplyFile(readRunSummary(bytes));
  const { verified, checked } = openRun(manifest, code);
  const saved = attachment && await replayReplyAttachment(attachment, verified.run, checked);
  const replyEvidence = saved && { matched: true, replayed: saved.replay?.rules.length ?? 0 };
  return { ...verified, checked, replyEvidence };
}

function replayInbox(proof: { begin: unknown; result: unknown }, verified: { run: RunManifest; key: string; publicKeyPem: string }) {
  const pins = new Map([[verified.key, verified.publicKeyPem]]);
  function entry(value: unknown) {
    const signed = verifyDsse(value, PRACTICE_PAYLOAD, pins);
    if (!signed.ok) throw new Error("The practice signature did not verify.");
    const row = practiceEntry.parse(JSON.parse(signed.payload.toString("utf8")));
    if (!signed.payload.equals(Buffer.from(jcs(row)!))) throw new Error("The signed practice record is not canonical.");
    return row;
  }
  const replay = prepareInboxReplay(verified.run, entry(proof.begin), entry(proof.result));
  return replay.finish(replay.inputs.map(text => sha256Hex(text)));
}

export function verifyRunManifest(input: unknown, expectedKeyFingerprint: string): RunManifest {
  return verifyRunWithReply(input, expectedKeyFingerprint).run;
}

export function verifyRunWithReply(input: unknown, expectedKeyFingerprint: string) {
  const file = fileSchema.parse(input);
  const key = runDigest.parse(expectedKeyFingerprint);
  if (key !== sha256Hex(file.publicKeyPem)) throw new Error("This file uses a different signing key.");
  const result = verifyDsse(file.envelope, MANIFEST_PAYLOAD, new Map([[key, file.publicKeyPem]]));
  if (!result.ok) throw new Error("The run signature did not verify.");
  const run = runManifestSchema.parse(JSON.parse(result.payload.toString("utf8")));
  if (!result.payload.equals(Buffer.from(jcs(run)!))) throw new Error("The signed content is not canonical.");
  return { run, verdict: verifyReplyCheck(run, key) };
}

/** The operator authenticates the reservation. Only the separate, reserved key can issue a result. */
export function verifyReplyCheck(run: RunManifest, artifactFingerprint: string) {
  if (!run.trial?.check) return null;
  const { setup, proof } = run.trial.check;
  const key = signingKeyIdentity(setup.verifierKeyPem);
  if (key?.algorithm !== "ed25519" || key.pem !== setup.verifierKeyPem)
    throw new Error("The checker key is not canonical.");
  checkReservation(setup, key.keyId, artifactFingerprint, run.monitorFingerprint, run.trial.reviewDigest, run.startedAt);
  if (!proof) return null;
  const result = verifyDsse(proof, REPLY_TYPE, new Map([[key.keyId, key.pem]]));
  if (!result.ok) throw new Error("The reply checker signature did not verify.");
  const verdict = checkVerdict(JSON.parse(result.payload.toString("utf8")), sha256Hex(jcs(withoutReplyProof(run))!), run.endedAt, setup);
  if (!result.payload.equals(Buffer.from(jcs(verdict)!))) throw new Error("The signed reply check is not canonical.");
  return verdict;
}
