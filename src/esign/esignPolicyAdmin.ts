import YAML from "yaml";
import { assertVersionApprovalPerson } from "../approvals/nativeUpdateGrant.js";
import { withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { assertPolicySignerCurrent, describePolicySigner, signDigestWithPolicyAsync } from "../crypto/signing/signer.js";
import { sessionPrincipal } from "../governor/boundRecords.js";
import { highWaterPath, readHighWater, recordHighWater } from "../keys/highWater.js";
import { appendNativeUpdateJournal } from "../lifecycle/nativeUpdateJournal.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { readContainedOrNull, removeContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { isWithin, physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import { ESIGN_POLICY_PATH, ESIGN_POLICY_SIGNATURE_PATH, ESIGN_POLICY_STREAM, esignPolicyMarkKey, latestEsignPolicyChange as latestChange,
  MAX_ESIGN_POLICY_BYTES as MAX_POLICY_BYTES, REMOVED_MARK } from "./esignPolicy.js";
import { esignPolicySchema } from "./esignSchemas.js";

/** A refusal with nothing written, in AMC's own words. */
export class EsignPolicyRefusal extends Error {}

/**
 * Who changes the policy. `read` says it anew at every check, also while signing, and throws when the person is no longer
 * there. The terminal's way stands below, the way of the page in esignPolicyPage.ts. All other checks hold for both.
 */
export interface EsignPolicyPerson { readonly by: "terminal" | "page"; readonly read: (activity: string) => { readonly userId: string; readonly roles: readonly string[] } }

const atTerminal = (workspace: string, sessionTokenFile: string): EsignPolicyPerson => ({ by: "terminal", read: (activity) => {
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) throw new EsignPolicyRefusal(`${activity} needs a person at an interactive terminal, and ${operatorRefusalText(operator)}.`);
  return sessionPrincipal(workspace, sessionTokenFile);
} });

/** Install and remove the esign policy: an owner, OPS_POLICY signature, journal entry and high-water mark. */
function policyOwner(workspace: string, person: EsignPolicyPerson, activity: string): string {
  assertVersionApprovalPerson(workspace, activity);
  const actor = person.read(activity);
  if (process.env.AMC_NO_SIGN === "1") throw new EsignPolicyRefusal("The esign policy requires signed evidence; unset AMC_NO_SIGN.");
  if (!actor.roles.includes("OWNER")) throw new EsignPolicyRefusal("Sign in as an owner to manage the esign policy.");
  if (isWithin(workspace, highWaterPath()) || isWithin(physicalPathWithMissingSuffix(workspace), physicalPathWithMissingSuffix(highWaterPath()))) {
    throw new EsignPolicyRefusal("Set AMC_HOME outside the workspace before managing its esign policy.");
  }
  return actor.userId;
}

function pairDigest(workspace: string): string {
  const bytes = readContainedOrNull(workspace, ESIGN_POLICY_PATH, MAX_POLICY_BYTES);
  const signature = readContainedOrNull(workspace, ESIGN_POLICY_SIGNATURE_PATH, MAX_POLICY_BYTES);
  return `${bytes === null ? "absent" : sha256Hex(bytes)}:${signature === null ? "absent" : sha256Hex(signature)}`;
}

function recordMark(key: string, sequence: number, digest: string): void {
  if (!recordHighWater(key, sequence, digest)) throw new Error("AMC could not write the esign policy record in AMC home. Make AMC home writable and try again.");
}

export async function installEsignPolicy(input: { workspace: string; bytes: Buffer } & ({ sessionTokenFile: string } | { person: EsignPolicyPerson })): Promise<{ policySha256: string; sequence: number }> {
  const { workspace } = input, person = "person" in input ? input.person : atTerminal(workspace, input.sessionTokenFile);
  const owner = () => policyOwner(workspace, person, "Installing the esign policy");
  const expectedOwner = owner();
  if (input.bytes.length > MAX_POLICY_BYTES) throw new Error("The esign policy must fit in 64 KiB.");
  const parsed = esignPolicySchema.safeParse(YAML.parse(input.bytes.toString("utf8")));
  if (!parsed.success) throw new Error(`The esign policy is not valid: ${parsed.error.issues.map(issue => `${issue.path.join(".") || "(root)"} ${issue.message}`).join("; ")}`);
  const bytes = Buffer.from(input.bytes);
  const previous = pairDigest(workspace);
  const prior = latestChange(workspace);
  const key = esignPolicyMarkKey(workspace);
  const mark = readHighWater(key);
  const expectedSigner = describePolicySigner(workspace, "OPS_POLICY");
  const assertAuthority = () => {
    if (owner() !== expectedOwner) throw new Error("The esign policy installer changed while signing.");
    assertPolicySignerCurrent(workspace, expectedSigner);
  };
  const beforeSign = () => {
    assertAuthority();
    const current = latestChange(workspace);
    const currentMark = readHighWater(key);
    if (pairDigest(workspace) !== previous || current?.sequence !== prior?.sequence || current?.policySha256 !== prior?.policySha256
      || currentMark?.sequence !== mark?.sequence || currentMark?.sha256 !== mark?.sha256) {
      throw new EsignPolicyRefusal("The esign policy changed during installation. Try again.");
    }
  };
  const policySha256 = sha256Hex(bytes);
  const signed = await signDigestWithPolicyAsync({ workspace, kind: "OPS_POLICY", digestHex: policySha256, expectedSigner, beforeSign });
  const signature = Buffer.from(JSON.stringify(signed));
  return withConfigSignaturePairLock(workspace, () => {
    beforeSign();
    if (!verifyAuditorSignatureBytes(workspace, "OPS_POLICY", bytes, signature).valid) throw new Error("The new esign policy signature could not be verified.");
    const sequence = Math.max(prior?.sequence ?? 0, mark?.sequence ?? 0) + 1;
    recordMark(key, sequence, policySha256);
    appendNativeUpdateJournal(workspace, ESIGN_POLICY_STREAM, sequence,
      { schema: "amc.esign-policy-change/v1", change: "install", by: person.by, actor: expectedOwner, policySha256 });
    writeContained(workspace, ESIGN_POLICY_PATH, bytes, 0o600);
    writeContained(workspace, ESIGN_POLICY_SIGNATURE_PATH, signature, 0o600);
    assertAuthority();
    if (pairDigest(workspace) !== `${policySha256}:${sha256Hex(signature)}`) throw new Error("The esign policy changed during installation. Try again.");
    return { policySha256, sequence };
  });
}

/** Removal is a signed journal entry and a removal mark, never just a deleted file. */
export function removeEsignPolicy(input: { workspace: string; sessionTokenFile: string }): { removed: boolean } {
  const { workspace, sessionTokenFile } = input;
  return withConfigSignaturePairLock(workspace, () => {
    const actor = policyOwner(workspace, atTerminal(workspace, sessionTokenFile), "Removing the esign policy");
    const prior = latestChange(workspace);
    const key = esignPolicyMarkKey(workspace);
    const mark = readHighWater(key);
    const localInstall = mark !== null && mark.sha256 !== REMOVED_MARK ? mark : null;
    const signedRemoval = prior?.change === "remove"
      && (mark === null || prior.sequence > mark.sequence || (prior.sequence === mark.sequence && localInstall === null));
    if (signedRemoval && localInstall === null && pairDigest(workspace) === "absent:absent") return { removed: false };
    const priorSequence = prior?.sequence ?? 0;
    const policySha256 = localInstall !== null && localInstall.sequence >= priorSequence ? localInstall.sha256 : prior?.policySha256;
    if (policySha256 === undefined) return { removed: false };
    const sequence = signedRemoval ? prior.sequence : Math.max(priorSequence, mark?.sequence ?? 0) + 1;
    if (!signedRemoval) {
      appendNativeUpdateJournal(workspace, ESIGN_POLICY_STREAM, sequence, { schema: "amc.esign-policy-change/v1", change: "remove", by: "terminal", actor, policySha256 });
    }
    recordMark(key, sequence, REMOVED_MARK);
    removeContained(workspace, ESIGN_POLICY_PATH);
    removeContained(workspace, ESIGN_POLICY_SIGNATURE_PATH);
    return { removed: true };
  });
}
