import { z } from "zod";
import { signWithPurposeKey } from "../keys/purposeProviders.js";
import { verifyHexDigest } from "../crypto/keys.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, isCanonicalSignatureBase64 } from "../utils/json.js";
import { readExperimentDecision } from "./experimentRunner.js";
import { evaluateExperimentGate } from "./experimentGatePolicy.js";
import { experimentGateSchema } from "./experimentSchema.js";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const payloadSchema = z.strictObject({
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
  payload: payloadSchema,
  signature: z.string().refine(isCanonicalSignatureBase64),
  sha256: sha,
});
const hash = (input: unknown) => sha256Hex(canonicalize(input));

function capture(input: Parameters<typeof readExperimentDecision>[0]) {
  const { result, policy, admission, candidateConfigDigest } = readExperimentDecision(input);
  return payloadSchema.parse({
    schema: "amc.experiment-decision/v1",
    algorithm: "paired-case-gate/v1",
    policy,
    admission,
    candidateConfigDigest,
    report: result.report,
    status: result.status,
    reasons: result.reasons,
    decision: result.decision,
  });
}
export async function createDecisionPacket(input: Parameters<typeof readExperimentDecision>[0]) {
  const payload = capture(input),
    sha256 = hash(payload);
  const check = () => {
    if (hash(capture(input)) !== sha256) throw new Error("The run, policy or live admission changed during export.");
  };
  const signature = await signWithPurposeKey(input.workspace, "artifact-seal", Buffer.from(sha256, "hex"), {
    beforeSign: check,
  });
  check();
  if (!verifyHexDigest(sha256, signature.signature.toString("base64"), signature.publicKeyPem))
    throw new Error("Decision packet signature failed verification.");
  return { payload, sha256, signature: signature.signature.toString("base64") };
}

/** A trusted external key is mandatory. No files, live policies, clocks or providers enter this historical replay. */
export function verifyDecisionPacket(raw: unknown, packetKey: string, reportKey: string = packetKey) {
  const { payload, sha256, signature } = packetSchema.parse(raw);
  if (hash(payload) !== sha256 || !verifyHexDigest(sha256, signature, packetKey))
    throw new Error("Decision packet integrity or trusted key mismatch.");
  const { reportJsonSha256, reportSealSig, ...body } = payload.report;
  if (
    typeof reportJsonSha256 !== "string" ||
    typeof reportSealSig !== "string" ||
    !isCanonicalSignatureBase64(reportSealSig) ||
    hash(body) !== reportJsonSha256 ||
    !verifyHexDigest(reportJsonSha256, reportSealSig, reportKey)
  )
    throw new Error("Historical report seal or trusted key mismatch.");
  const evaluated = evaluateExperimentGate(payload.report, {
    ...payload.policy,
    candidateConfigDigest: payload.candidateConfigDigest ?? undefined,
  });
  const status = payload.admission.length ? "inconclusive" : evaluated.status;
  const decision = status === "pass" ? "promote-candidate" : status === "fail" ? "keep-baseline" : "abstain";
  const reasons = [...payload.admission.map((problem) => "report admission: " + problem), ...evaluated.reasons];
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
