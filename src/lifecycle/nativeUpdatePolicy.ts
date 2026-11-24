import YAML from "yaml";
import { assertVersionApprovalPerson, nativeUpdateApprovals } from "../approvals/nativeUpdateGrant.js";
import {
  isPackagedPolicy, latestPolicyChange, MAX_POLICY_BYTES, NATIVE_UPDATE_POLICY_PATH as POLICY,
  NATIVE_UPDATE_POLICY_SIGNATURE_PATH as SIGNATURE, policyMarkKey, policyV2, readNativeUpdatePolicy, REMOVED_POLICY_MARK,
  verifiedPackagedPolicy, type NativeUpdatePolicy, type Outcome
} from "../approvals/nativeUpdatePolicyRecord.js";
import { withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { assertPolicySignerCurrent, describePolicySigner, signDigestWithPolicyAsync } from "../crypto/signing/signer.js";
import { sessionPrincipal } from "../governor/boundRecords.js";
import { highWaterPath, readHighWater, recordHighWater } from "../keys/highWater.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { readContainedOrNull, removeContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { isWithin, physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { appendNativeUpdateJournal, UPDATE_POLICY_STREAM } from "./nativeUpdateJournal.js";
import { verifiedNativeUpdateSuite } from "./nativeUpdateSuite.js";
import { manifestDigest, type AgentVersionManifest } from "./versionManifest.js";

export { readNativeUpdatePolicy, type NativeUpdatePolicy } from "../approvals/nativeUpdatePolicyRecord.js";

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

function recordPolicyMark(key: string, sequence: number, digest: string): void {
  if (!recordHighWater(key, sequence, digest)) {
    throw new Error("AMC could not write the update policy record in AMC home. Make AMC home writable and try again.");
  }
}

function policyPairDigest(workspace: string): string {
  const bytes = readContainedOrNull(workspace, POLICY, MAX_POLICY_BYTES);
  const signature = readContainedOrNull(workspace, SIGNATURE, MAX_POLICY_BYTES);
  return `${bytes === null ? "absent" : sha256Hex(bytes)}:${signature === null ? "absent" : sha256Hex(signature)}`;
}

function policyOwner(workspace: string, sessionTokenFile: string, activity: string): string {
  assertVersionApprovalPerson(workspace, activity);
  if (process.env.AMC_NO_SIGN === "1") throw new Error("Native update authority requires signed evidence.");
  const actor = sessionPrincipal(workspace, sessionTokenFile);
  if (!actor.roles.includes("OWNER")) throw new Error("Sign in as an owner to manage the update policy.");
  if (isWithin(workspace, highWaterPath()) || isWithin(physicalPathWithMissingSuffix(workspace), physicalPathWithMissingSuffix(highWaterPath()))) {
    throw new Error("Set AMC_HOME outside the workspace before managing its update policy.");
  }
  return actor.userId;
}

function policyToInstall(workspace: string, bytes: Buffer, legacySignature?: Buffer) {
  if (bytes.length > MAX_POLICY_BYTES || (legacySignature?.length ?? 0) > MAX_POLICY_BYTES) {
    throw new Error("The update policy and signature must each fit in 64 KiB.");
  }
  const source = YAML.parse(bytes.toString("utf8")) as unknown;
  if (isPackagedPolicy(source)) {
    const legacy = verifiedPackagedPolicy(workspace, source, bytes, legacySignature ?? null);
    if (legacy === null) throw new Error("Adopting a packaged update policy requires its verified A4 package signature.");
    const { schema: _schema, enforcement: _enforcement, enforcementNote: _note, ...settings } = legacy;
    const policy = policyV2.parse({ ...settings, schema: "amc.a4-update-policy/v2", enforcement: legacy.approvalRequired ? "block" : "notify" });
    return { bytes: Buffer.from(YAML.stringify(policy)), enforcement: policy.enforcement };
  }
  const policy = policyV2.safeParse(source);
  if (!policy.success) throw new Error("The update policy needs a valid v2 format.");
  return { bytes: Buffer.from(bytes), enforcement: policy.data.enforcement };
}

export async function installNativeUpdatePolicy(input: {
  workspace: string; bytes: Buffer; sessionTokenFile: string; legacySignature?: Buffer;
}): Promise<{ policySha256: string }> {
  const { workspace, sessionTokenFile } = input;
  const owner = () => policyOwner(workspace, sessionTokenFile, "Installing the update policy");
  const expectedOwner = owner();
  const { bytes, enforcement } = policyToInstall(workspace, input.bytes, input.legacySignature);
  const previous = policyPairDigest(workspace);
  const prior = latestPolicyChange(workspace);
  const key = policyMarkKey(workspace);
  const mark = readHighWater(key);
  const expectedSigner = describePolicySigner(workspace, "OPS_POLICY");
  const assertAuthority = () => {
    if (owner() !== expectedOwner) throw new Error("The update policy installer changed while signing.");
    assertPolicySignerCurrent(workspace, expectedSigner);
  };
  const beforeSign = () => {
    assertAuthority();
    const current = latestPolicyChange(workspace);
    const currentMark = readHighWater(key);
    if (policyPairDigest(workspace) !== previous || current?.sequence !== prior?.sequence
      || current?.change !== prior?.change || current?.policySha256 !== prior?.policySha256
      || currentMark?.sequence !== mark?.sequence || currentMark?.sha256 !== mark?.sha256) {
      throw new Error("The update policy changed during installation. Try again.");
    }
  };
  const policySha256 = sha256Hex(bytes);
  const signed = await signDigestWithPolicyAsync({ workspace, kind: "OPS_POLICY", digestHex: policySha256, expectedSigner, beforeSign });
  const signature = Buffer.from(JSON.stringify(signed));
  return withConfigSignaturePairLock(workspace, () => {
    beforeSign();
    if (!verifyAuditorSignatureBytes(workspace, "OPS_POLICY", bytes, signature).valid) {
      throw new Error("The new update policy signature could not be verified.");
    }
    // Advance the floor before publication. An interrupted install refuses admission until an owner retries.
    const sequence = Math.max(prior?.sequence ?? 0, mark?.sequence ?? 0) + 1;
    recordPolicyMark(key, sequence, policySha256);
    appendNativeUpdateJournal(workspace, UPDATE_POLICY_STREAM, sequence,
      { schema: "amc.native-update-policy-change/v1", change: "install", actor: expectedOwner, policySha256, enforcement });
    writeContained(workspace, POLICY, bytes, 0o600);
    writeContained(workspace, SIGNATURE, signature, 0o600);
    assertAuthority();
    if (policyPairDigest(workspace) !== `${policySha256}:${sha256Hex(signature)}`) throw new Error("The update policy changed during installation. Try again.");
    return { policySha256 };
  });
}

export function removeNativeUpdatePolicy(input: { workspace: string; sessionTokenFile: string }): { removed: boolean } {
  const { workspace, sessionTokenFile } = input;
  return withConfigSignaturePairLock(workspace, () => {
    const actor = policyOwner(workspace, sessionTokenFile, "Removing the update policy");
    const prior = latestPolicyChange(workspace);
    const key = policyMarkKey(workspace);
    const mark = readHighWater(key);
    const localInstall = mark !== null && mark.sha256 !== REMOVED_POLICY_MARK ? mark : null;
    const signedRemoval = prior?.change === "remove"
      && (mark === null || prior.sequence > mark.sequence || (prior.sequence === mark.sequence && localInstall === null));
    if (signedRemoval && localInstall === null && policyPairDigest(workspace) === "absent:absent") return { removed: false };
    const priorSequence = prior?.sequence ?? 0;
    const policySha256 = localInstall !== null && localInstall.sequence >= priorSequence ? localInstall.sha256 : prior?.policySha256;
    if (policySha256 === undefined) return { removed: false };
    const sequence = signedRemoval ? prior.sequence : Math.max(priorSequence, mark?.sequence ?? 0) + 1;
    if (!signedRemoval) {
      appendNativeUpdateJournal(workspace, UPDATE_POLICY_STREAM, sequence,
        { schema: "amc.native-update-policy-change/v1", change: "remove", actor, policySha256 });
    }
    // Only a sealed owner removal can replace the installed mark. An interrupted removal can resume here.
    recordPolicyMark(key, sequence, REMOVED_POLICY_MARK);
    removeContained(workspace, POLICY);
    removeContained(workspace, SIGNATURE);
    return { removed: true };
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
  const approvals = nativeUpdateApprovals(workspace, agentId, versionDigest, input.nowTs ?? Date.now(), policy);
  if (approvals.rollback !== null) return { ...decision, decision: "refuse", missing: approvals.rollback };
  decision.lastApprovedVersionDigest = approvals.latest?.versionDigest ?? null;
  decision.approvedAt = approvals.latest?.approvedAt ?? null;
  if (policy.outcome === "require-suite") {
    const suiteResultSha256 = policy.suite === undefined ? null : verifiedNativeUpdateSuite(workspace, manifest, policy.suite);
    return suiteResultSha256 === null ? { ...decision, decision: "refuse", missing: "A verified passing suite result for this exact agent version is missing. Run the suite with the deployed agent's composition." }
      : { ...decision, suiteResultSha256 };
  }
  if (approvals.current !== null) return { ...decision, approvalId: approvals.current.approvalId };
  return { ...decision, decision: policy.outcome === "block" ? "refuse" : "notify",
    missing: approvals.invalid ? "The latest version grant could not be verified." : "A person must approve this exact agent version." };
}
