import YAML from "yaml";
import { z } from "zod";
import { assertVersionApprovalPerson, NATIVE_UPDATE_POLICY_PATH as POLICY, NATIVE_UPDATE_POLICY_SIGNATURE_PATH as SIGNATURE } from "../approvals/approvalChainStore.js";
import { verifyUpdatePolicy } from "../a4/a4UpdatePolicy.js";
import { withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { assertPolicySignerCurrent, describePolicySigner, signDigestWithPolicyAsync } from "../crypto/signing/signer.js";
import { sessionPrincipal } from "../governor/boundRecords.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { nativeUpdateApprovals } from "./nativeUpdateApproval.js";
import { verifiedNativeUpdateSuite, type NativeUpdateSuite } from "./nativeUpdateSuite.js";
import { manifestDigest, type AgentVersionManifest } from "./versionManifest.js";

const MAX_POLICY_BYTES = 64 * 1024;
const policyText = z.string().min(1).max(500);
const optionalPolicyText = policyText.nullable();
const suiteSchema = z.strictObject({
  id: z.string().min(1).max(128),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  resultSha256: z.string().regex(/^[a-f0-9]{64}$/),
  result: z.string().min(1).max(500).regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/)
    .refine(value => value.split("/").every(segment => segment !== "." && segment !== ".."))
});
const policyV2 = z.strictObject({
  schema: z.literal("amc.a4-update-policy/v2"),
  enforcement: z.enum(["block", "notify", "require-suite"]),
  suite: suiteSchema.optional(),
  approvalRequired: z.boolean(),
  channel: optionalPolicyText,
  versionPin: optionalPolicyText,
  windows: optionalPolicyText,
  autoRollbackOn: z.array(policyText).max(64)
}).refine(policy => (policy.enforcement === "require-suite") === (policy.suite !== undefined));

type Outcome = "block" | "notify" | "require-suite";

type SignedPolicy = { state: "verified"; policySha256: string; outcome: Outcome; suite?: NativeUpdateSuite };
export type NativeUpdatePolicy = SignedPolicy | { state: "absent" } | { state: "invalid"; missing: string };

export interface NativeUpdateDecision {
  versionDigest: string | null;
  lastApprovedVersionDigest: string | null;
  approvedAt: number | null;
  outcome: Outcome | null;
  decision: "allow" | "notify" | "refuse";
  policySha256: string | null;
  approvalId: string | null;
  suiteResultSha256: string | null;
  missing: string | null;
}

const invalid = (missing: string): NativeUpdatePolicy => ({ state: "invalid", missing });

export function readNativeUpdatePolicy(workspace: string): NativeUpdatePolicy {
  try {
    const bytes = readContainedOrNull(workspace, POLICY, MAX_POLICY_BYTES);
    const signature = readContainedOrNull(workspace, SIGNATURE, MAX_POLICY_BYTES);
    if (bytes === null && signature === null) return { state: "absent" };
    if (bytes === null) return invalid("The update policy file is missing.");
    if (signature === null) return invalid("The update policy signature is missing.");
    const parsed: unknown = YAML.parse(bytes.toString("utf8"));
    if (typeof parsed === "object" && parsed !== null && "schema" in parsed && parsed.schema === "amc.a4-update-policy/v1") {
      const legacy = verifyUpdatePolicy(workspace, bytes, signature);
      return legacy.policy === null ? invalid("The packaged update policy or its signature could not be verified.")
        : { state: "verified", policySha256: sha256Hex(bytes), outcome: legacy.policy.approvalRequired ? "block" : "notify" };
    }
    if (!verifyAuditorSignatureBytes(workspace, "OPS_POLICY", bytes, signature).valid) return invalid("The update policy signature could not be verified.");
    const current = policyV2.safeParse(parsed);
    if (!current.success) return invalid("The signed update policy has an invalid format.");
    return { state: "verified", policySha256: sha256Hex(bytes), outcome: current.data.enforcement,
      ...(current.data.suite === undefined ? {} : { suite: current.data.suite }) };
  } catch {
    return invalid("The update policy or its signature could not be read.");
  }
}

function policyPairDigest(workspace: string): string {
  const bytes = readContainedOrNull(workspace, POLICY, MAX_POLICY_BYTES);
  const signature = readContainedOrNull(workspace, SIGNATURE, MAX_POLICY_BYTES);
  return `${bytes === null ? "absent" : sha256Hex(bytes)}:${signature === null ? "absent" : sha256Hex(signature)}`;
}

export async function installNativeUpdatePolicy(input: {
  workspace: string; bytes: Buffer; sessionTokenFile: string;
}): Promise<{ policySha256: string }> {
  const { workspace, sessionTokenFile } = input;
  const owner = () => {
    assertVersionApprovalPerson(workspace, "Installing the update policy");
    const actor = sessionPrincipal(workspace, sessionTokenFile);
    if (!actor.roles.includes("OWNER")) throw new Error("Sign in as an owner to install the update policy.");
    return actor.userId;
  };
  const expectedOwner = owner();
  if (input.bytes.length > MAX_POLICY_BYTES) throw new Error("The update policy must fit in 64 KiB.");
  const bytes = Buffer.from(input.bytes);
  if (!policyV2.safeParse(YAML.parse(bytes.toString("utf8")) as unknown).success) throw new Error("The update policy needs a valid v2 format.");
  const previous = policyPairDigest(workspace);
  const expectedSigner = describePolicySigner(workspace, "OPS_POLICY");
  const assertAuthority = () => {
    if (owner() !== expectedOwner) throw new Error("The update policy installer changed while signing.");
    assertPolicySignerCurrent(workspace, expectedSigner);
  };
  const beforeSign = () => {
    assertAuthority();
    if (policyPairDigest(workspace) !== previous) throw new Error("The update policy changed during installation. Try again.");
  };
  const policySha256 = sha256Hex(bytes);
  const signed = await signDigestWithPolicyAsync({ workspace, kind: "OPS_POLICY", digestHex: policySha256, expectedSigner, beforeSign });
  const signature = Buffer.from(JSON.stringify(signed));
  return withConfigSignaturePairLock(workspace, () => {
    beforeSign();
    if (!verifyAuditorSignatureBytes(workspace, "OPS_POLICY", bytes, signature).valid) {
      throw new Error("The new update policy signature could not be verified.");
    }
    writeContained(workspace, POLICY, bytes, 0o600);
    writeContained(workspace, SIGNATURE, signature, 0o600);
    assertAuthority();
    if (policyPairDigest(workspace) !== `${policySha256}:${sha256Hex(signature)}`) throw new Error("The update policy changed during installation. Try again.");
    return { policySha256 };
  });
}

export { requestNativeUpdateApproval } from "./nativeUpdateApproval.js";

export function evaluateNativeUpdate(input: {
  workspace: string; agentId: string; policy: NativeUpdatePolicy; manifest: AgentVersionManifest | null; nowTs?: number;
}): NativeUpdateDecision {
  const { workspace, agentId, policy, manifest } = input;
  const versionDigest = manifest === null ? null : manifestDigest(manifest);
  const decision: NativeUpdateDecision = {
    versionDigest, lastApprovedVersionDigest: null, approvedAt: null, outcome: policy.state === "verified" ? policy.outcome : null,
    decision: "allow", policySha256: policy.state === "verified" ? policy.policySha256 : null,
    approvalId: null, suiteResultSha256: null, missing: null
  };
  if (policy.state === "absent") return decision;
  if (policy.state === "invalid") return { ...decision, decision: "refuse", missing: policy.missing };
  if (manifest === null || versionDigest === null || manifest.agentId !== agentId || manifest.toolsDigest === null) {
    return { ...decision, decision: "refuse", missing: "The current agent version could not be verified." };
  }
  const approvals = nativeUpdateApprovals(workspace, agentId, versionDigest, input.nowTs ?? Date.now());
  decision.lastApprovedVersionDigest = approvals.latest?.versionDigest ?? null;
  decision.approvedAt = approvals.latest?.approvedAt ?? null;
  if (policy.outcome === "require-suite") {
    const suiteResultSha256 = policy.suite === undefined ? null : verifiedNativeUpdateSuite(workspace, manifest, policy.suite);
    return suiteResultSha256 === null ? { ...decision, decision: "refuse", missing: "A verified passing suite result for this exact agent version is missing." }
      : { ...decision, suiteResultSha256 };
  }
  if (approvals.current !== null) return { ...decision, approvalId: approvals.current.approvalId };
  return { ...decision, decision: policy.outcome === "block" ? "refuse" : "notify",
    missing: approvals.expired ? "The approval for this agent version expired." : "A person must approve this exact agent version." };
}
