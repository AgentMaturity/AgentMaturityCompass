import { z } from "zod";
import { sha256Hex, isSha256HexDigest } from "../utils/hash.js";
import { canonicalize, isCanonicalSignatureBase64 } from "../utils/json.js";
import { verifyWithKey } from "../keys/algorithmPolicy.js";
import { evaluateExperimentGate } from "./experimentGatePolicy.js";
import { experimentGateSchema } from "./experimentSchema.js";

function signedDigest(digest: string, signature: string, pem: string) {
  return (
    isSha256HexDigest(digest) &&
    verifyWithKey(
      Buffer.from(digest, "hex"),
      pem,
      Buffer.from(signature, "base64")
    )
  );
}

const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const decisionPayloadSchema = z.strictObject({
  schema: z.literal("amc.experiment-decision/v1"),
  algorithm: z.literal("paired-case-gate/v1"),
  report: z.record(z.string(), z.unknown()),
  policy: experimentGateSchema.strict(),
  candidateConfigDigest: sha.nullable(),
  admission: z.array(z.string()),
  decision: z.enum(["promote-candidate", "keep-baseline", "abstain"]),
  status: z.enum(["pass", "fail", "inconclusive"]),
  reasons: z.array(z.string()),
});
const packetSchema = z.strictObject({
  payload: decisionPayloadSchema,
  signature: z.string().refine(isCanonicalSignatureBase64),
  sha256: sha,
});
const hash = (input: unknown) => sha256Hex(canonicalize(input));

/** A trusted external key is mandatory. No files, live policies, clocks or providers enter this historical replay. */
export function verifyDecisionPacket(
  raw: unknown,
  packetKey: string,
  reportKey: string = packetKey
) {
  const { payload, sha256, signature } = packetSchema.parse(raw);
  if (hash(payload) !== sha256 || !signedDigest(sha256, signature, packetKey))
    throw new Error("Decision packet integrity or trusted key mismatch.");
  const { reportJsonSha256, reportSealSig, ...body } = payload.report;
  if (
    typeof reportJsonSha256 !== "string" ||
    typeof reportSealSig !== "string" ||
    !isCanonicalSignatureBase64(reportSealSig) ||
    hash(body) !== reportJsonSha256 ||
    !signedDigest(reportJsonSha256, reportSealSig, reportKey)
  )
    throw new Error("Historical report seal or trusted key mismatch.");
  const evaluated = evaluateExperimentGate(payload.report, {
    ...payload.policy,
    candidateConfigDigest: payload.candidateConfigDigest ?? undefined,
  });
  const status = payload.admission.length ? "inconclusive" : evaluated.status;
  const decision =
    status === "pass"
      ? "promote-candidate"
      : status === "fail"
      ? "keep-baseline"
      : "abstain";
  const reasons = [
    ...payload.admission.map((problem) => "report admission: " + problem),
    ...evaluated.reasons,
  ];
  if (
    status !== payload.status ||
    decision !== payload.decision ||
    canonicalize(reasons) !== canonicalize(payload.reasons)
  )
    throw new Error("Recorded decision differs from replay.");
  return {
    verified: true,
    scope: "historical-decision",
    status,
    decision,
    reasons,
    sha256,
    reportJsonSha256,
    runId: body.runId,
  };
}
