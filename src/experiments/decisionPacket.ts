import { signWithPurposeKey } from "../keys/purposeProviders.js";
import { verifyHexDigest } from "../crypto/keys.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { readExperimentDecision } from "./experimentRunner.js";
import { decisionPayloadSchema as payloadSchema } from "./verifyDecisionPacket.js";
export { verifyDecisionPacket } from "./verifyDecisionPacket.js";
const hash = (input: unknown) => sha256Hex(canonicalize(input));

function capture(input: Parameters<typeof readExperimentDecision>[0]) {
  const { result, policy, admission, candidateConfigDigest } =
    readExperimentDecision(input);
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
export async function createDecisionPacket(
  input: Parameters<typeof readExperimentDecision>[0]
) {
  const payload = capture(input),
    sha256 = hash(payload);
  const check = () => {
    if (hash(capture(input)) !== sha256)
      throw new Error(
        "The run, policy or live admission changed during export."
      );
  };
  const signature = await signWithPurposeKey(
    input.workspace,
    "artifact-seal",
    Buffer.from(sha256, "hex"),
    {
      beforeSign: check,
    }
  );
  check();
  if (
    !verifyHexDigest(
      sha256,
      signature.signature.toString("base64"),
      signature.publicKeyPem
    )
  )
    throw new Error("Decision packet signature failed verification.");
  return { payload, sha256, signature: signature.signature.toString("base64") };
}
