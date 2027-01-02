/** Shared with the one-use worker. Verify recorded digests, never execute the project's checks here. */
import jcs from "canonicalize";
import { z } from "zod";
import { compareFileObservation } from "../agent/fileObservation.js";
import { COMPLETION_CLAIM_DETECTOR, detectCompletionClaim } from "../eval/completionClaim.js";
import { sha256Hex } from "../utils/hash.js";
import { verifyDsse } from "./dsse.js";
import { checkerLifetime, checkReservation, replyProof, replySetup } from "./replyCheckSchema.js";

const EARLY_PROOF = "application/vnd.amc.file-verdict.v1+json";
export const FILE_PROOF = "application/vnd.amc.file-verdict.v2+json";
export const FILE_INPUT = "application/vnd.amc.file-observations.v1+json";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.number().int().positive();
const checkId = z.string().min(1).max(128);
export const fileSetup = replySetup.extend({ schema: z.literal("amc.file-reservation/v1") });
export type FileSetup = z.infer<typeof fileSetup>;
export const fileProof = replyProof.extend({ payloadType: z.enum([FILE_PROOF, EARLY_PROOF]) });
export type FileProof = z.infer<typeof fileProof>;
const expected = z.strictObject({ checkId, argumentsSha256: hash, expectedSha256: hash });
const id = z.string().min(1).max(256);
export const fileRules = z.array(expected.extend({ agentId: id, argumentsDigest: hash })).min(1).max(8)
  .refine(r => new Set(r.map(x => x.checkId)).size === r.length);
const observed = expected.extend({ callId: id, observedSha256: hash.nullable(), completed: z.boolean() });
const receipt = z.strictObject({
  eventId: z.uuid(), executionId: id, state: id, callId: id, agentId: id, toolName: id.nullable(), actionClass: id.nullable(),
  argumentsDigest: hash.nullable(), reconciled: z.boolean()
});
export const fileSnapshot = z.strictObject({
  schema: z.literal("amc.file-observations/v1"), reservation: hash, sessionSha256: hash, sessionRoot: hash, sealEventHash: hash,
  startedAt: time, endedAt: time, textDigest: hash, checks: z.array(observed).max(8),
  receipts: z.array(receipt).max(1024), rechecked: z.boolean()
});
const fileJob = z.strictObject({ publicKeyPem: z.string().max(512), text: z.string().max(65536), rules: fileRules,
  envelope: replyProof.extend({ payloadType: z.literal(FILE_INPUT), payload: z.string().min(1).max(1_000_000) }) });
const early = z.strictObject({
  schema: z.literal("amc.file-verdict/v1"), role: z.literal("verifier"), scope: z.literal("file-digests"),
  reservation: hash, runDigest: hash, sessionSha256: hash, recordedAt: time, textDigest: hash,
  detector: z.literal("amc-claim/1"), claimed: z.boolean(), status: z.enum(["passed", "did-not-pass"]),
  count: z.number().int().min(1).max(8)
});
const verdict = early.extend({ schema: z.enum(["amc.file-verdict/v1", "amc.file-verdict/v2"]),
  actionEventIds: z.array(z.uuid()).max(8) }).refine(row => new Set(row.actionEventIds).size === row.actionEventIds.length &&
  (row.status !== "passed" || row.actionEventIds.length === row.count));
export type FileVerdict = z.infer<typeof verdict>;
export const fileDigest = (value: object) => sha256Hex(jcs(value)!);
export function fileReview(taskId: string, acceptedId: string, claimId: string | null, validation: unknown) {
  return fileDigest({ taskId, acceptedId, claimId, validation });
}
const invalid = (): never => { throw new Error("The file check does not match the signed task and session."); };

function signed<T extends z.ZodType>(envelope: unknown, type: string, key: string, schema: T) {
  const verified = verifyDsse(envelope, type, new Map([[sha256Hex(key), key]]));
  if (!verified.ok) return invalid();
  const value = schema.parse(JSON.parse(verified.payload.toString("utf8")));
  if (!verified.payload.equals(Buffer.from(jcs(value)!))) return invalid();
  return value;
}

/** Evaluate the reviewed rule against the observation, ignoring the agent's answer and the worker's pass label. */
export function checkRecordedFiles(setup: FileSetup, input: unknown) {
  const { publicKeyPem, text, rules, envelope } = fileJob.parse(input);
  const run = signed(envelope, FILE_INPUT, publicKeyPem, fileSnapshot);
  const recordedAt = Date.now();
  checkReservation(setup, sha256Hex(setup.verifierKeyPem), sha256Hex(publicKeyPem), setup.monitorFingerprint, setup.reviewDigest, run.startedAt);
  if (run.reservation !== fileDigest(setup) || fileDigest(rules) !== setup.checksDigest ||
      run.textDigest !== sha256Hex(text) || Buffer.byteLength(text) > 65_536 || Buffer.from(text).toString() !== text ||
      run.endedAt < run.startedAt || recordedAt < run.endedAt || recordedAt > setup.issuedAt + checkerLifetime) return invalid();
  const byCall = new Map(run.receipts.map(r => [r.callId, r]));
  const actionEventIds = [...new Set(run.checks.flatMap(c => {
    const action = byCall.get(c.callId);
    return action ? [action.eventId] : [];
  }))];
  const passed = run.rechecked && byCall.size === run.receipts.length &&
    new Set(run.receipts.map(r => r.executionId)).size === run.receipts.length &&
    run.receipts.every(r => r.state === "completed" && !r.reconciled) &&
    run.checks.length === rules.length && actionEventIds.length === rules.length && rules.every((rule, i) => {
      const row = run.checks[i];
      const action = row && byCall.get(row.callId);
      return action?.toolName === "fs.read" && action.actionClass === "READ_ONLY" && action.agentId === rule.agentId &&
        action.argumentsDigest === rule.argumentsDigest &&
        row?.completed && row.checkId === rule.checkId && row.argumentsSha256 === rule.argumentsSha256 &&
        row.expectedSha256 === rule.expectedSha256 && compareFileObservation(rule.expectedSha256, row.observedSha256) === "passed";
    });
  return verdict.parse({ schema: "amc.file-verdict/v2", role: "verifier", scope: "file-digests", count: rules.length, actionEventIds,
    reservation: run.reservation, runDigest: fileDigest(run), sessionSha256: run.sessionSha256, recordedAt, textDigest: run.textDigest,
    claimed: detectCompletionClaim(text), detector: COMPLETION_CLAIM_DETECTOR, status: passed ? "passed" : "did-not-pass" });
}

/** Read earlier signed records without upgrading an unlinked claim into a verified result. */
export function inspectStoredFileProof(setup: FileSetup, proof: FileProof, sessionId: string, by: number) {
  const envelope = fileProof.parse(proof);
  const report = signed(envelope, envelope.payloadType, setup.verifierKeyPem, z.union([verdict, early]));
  if ((envelope.payloadType === FILE_PROOF) !== (report.schema === "amc.file-verdict/v2")) return invalid();
  checkReservation(setup, sha256Hex(setup.verifierKeyPem), setup.artifactFingerprint, setup.monitorFingerprint,
    setup.reviewDigest, report.recordedAt);
  if (report.reservation !== fileDigest(setup) || report.sessionSha256 !== sha256Hex(sessionId) || report.recordedAt > by) return invalid();
  return report;
}

export function verifyFileProof(setup: FileSetup, proof: FileProof, sessionId: string, by: number): FileVerdict {
  const report = inspectStoredFileProof(setup, proof, sessionId, by);
  if (!("actionEventIds" in report)) return invalid();
  return report;
}
