import YAML from "yaml";
import { z } from "zod";
import { verifiedA4Digest } from "../a4/a4Evidence.js";
import { AntiRollbackError, compareHighWater, highWaterKey, readHighWater, workspaceScope } from "../keys/highWater.js";
import { readNativeUpdateJournal, UPDATE_POLICY_STREAM } from "../lifecycle/nativeUpdateJournal.js";
import type { NativeUpdateSuite } from "../lifecycle/nativeUpdateSuite.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";

export const NATIVE_UPDATE_POLICY_PATH = ".amc/update-policy.yaml";
export const NATIVE_UPDATE_POLICY_SIGNATURE_PATH = `${NATIVE_UPDATE_POLICY_PATH}.sig`;

export const MAX_POLICY_BYTES = 64 * 1024;
export const REMOVED_POLICY_MARK = sha256Hex("amc.native-update-policy-removal/v1");
const POLICY_RECOVERY = "An owner can restore the latest signed ledger and policy files from a trusted backup or use amc lifecycle update-policy --remove with an owner session.";
const policyText = z.string().min(1).max(500);
const optionalPolicyText = policyText.nullable();
const outcomeSchema = z.enum(["block", "notify", "require-suite"]);
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const suiteSchema = z.strictObject({
  id: z.string().min(1).max(128),
  sha256: hex,
  resultSha256: hex,
  result: z.string().min(1).max(500).regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/)
    .refine(value => value.split("/").every(segment => segment !== "." && segment !== ".."))
});
const commonPolicyFields = {
  approvalRequired: z.boolean(),
  channel: optionalPolicyText,
  versionPin: optionalPolicyText,
  windows: optionalPolicyText,
  autoRollbackOn: z.array(policyText).max(64)
};
export const policyV2 = z.strictObject({
  ...commonPolicyFields, schema: z.literal("amc.a4-update-policy/v2"), enforcement: outcomeSchema, suite: suiteSchema.optional()
}).refine(policy => (policy.enforcement === "require-suite") === (policy.suite !== undefined));
const packagedPolicy = z.strictObject({
  ...commonPolicyFields, schema: z.literal("amc.a4-update-policy/v1"), enforcement: z.literal("none"),
  enforcementNote: z.literal("Recorded and signed in the package; no runner enforces it yet (P2-34).")
});

const changeFields = { schema: z.literal("amc.native-update-policy-change/v1"), actor: z.string().min(1) };
const policyChange = z.discriminatedUnion("change", [
  z.object({ ...changeFields, change: z.literal("install"), policySha256: hex, enforcement: outcomeSchema }),
  z.object({ ...changeFields, change: z.literal("remove"), policySha256: hex })
]);

export type Outcome = z.infer<typeof outcomeSchema>;
type SignedPolicy = { state: "verified"; policySha256: string; sequence: number; outcome: Outcome; suite?: NativeUpdateSuite };
export type NativeUpdatePolicy = SignedPolicy | { state: "absent" } | { state: "invalid"; missing: string };

const invalid = (missing: string): NativeUpdatePolicy => ({ state: "invalid", missing });
export const isPackagedPolicy = (value: unknown): boolean => value !== null && typeof value === "object"
  && "schema" in value && value.schema === "amc.a4-update-policy/v1";

export function verifiedPackagedPolicy(workspace: string, parsed: unknown, bytes: Buffer, signature: Buffer | null) {
  if (signature === null) return null;
  const policy = packagedPolicy.safeParse(parsed);
  if (!policy.success) return null;
  const signed = JSON.parse(signature.toString("utf8")) as { digestSha256?: unknown; signature?: unknown; envelope?: unknown };
  const digest = sha256Hex(bytes);
  return signed.digestSha256 === digest && typeof signed.signature === "string"
    && verifiedA4Digest(workspace, digest, { signature: signed.signature, envelope: signed.envelope }, "A4_PACKAGE") ? policy.data : null;
}

export function latestPolicyChange(workspace: string) {
  const prior = readNativeUpdateJournal(workspace, UPDATE_POLICY_STREAM);
  return prior === null ? null : { ...policyChange.parse(prior.meta), sequence: prior.sequence };
}

export const policyMarkKey = (workspace: string): string => highWaterKey("native-update-policy", workspaceScope(workspace));

export function readNativeUpdatePolicy(workspace: string): NativeUpdatePolicy {
  try {
    const key = policyMarkKey(workspace);
    const mark = readHighWater(key);
    const installed = latestPolicyChange(workspace);
    const bytes = readContainedOrNull(workspace, NATIVE_UPDATE_POLICY_PATH, MAX_POLICY_BYTES);
    const signature = readContainedOrNull(workspace, NATIVE_UPDATE_POLICY_SIGNATURE_PATH, MAX_POLICY_BYTES);
    if (mark !== null && mark.sha256 !== REMOVED_POLICY_MARK) {
      if (installed?.change !== "install" || bytes === null) {
        return invalid(`ROLLBACK_DETECTED: The recorded update policy or its signed installation is missing. ${POLICY_RECOVERY}`);
      }
      if (signature === null) {
        return invalid(`ROLLBACK_DETECTED: The recorded update policy signature is missing. ${POLICY_RECOVERY}`);
      }
    }
    if (installed !== null || bytes !== null || signature !== null) {
      compareHighWater(key, mark, installed?.sequence ?? 0,
        installed?.change === "install" ? installed.policySha256 : REMOVED_POLICY_MARK);
    }
    if (bytes === null && signature === null && installed?.change !== "install") return { state: "absent" };
    if (bytes === null) return invalid("The installed update policy file is missing.");
    if (signature === null) return invalid("The update policy signature is missing.");
    const parsed: unknown = YAML.parse(bytes.toString("utf8"));
    if (isPackagedPolicy(parsed)) {
      if (verifiedPackagedPolicy(workspace, parsed, bytes, signature) === null) return invalid("The packaged update policy or its signature could not be verified.");
      return installed?.change === "install" ? invalid("The packaged policy does not match the installed workspace policy.") : { state: "absent" };
    }
    if (!verifyAuditorSignatureBytes(workspace, "OPS_POLICY", bytes, signature).valid) return invalid("The update policy signature could not be verified.");
    const current = policyV2.safeParse(parsed);
    if (!current.success) return invalid("The signed update policy has an invalid format.");
    const policySha256 = sha256Hex(bytes);
    if (installed?.change !== "install" || installed.policySha256 !== policySha256 || installed.enforcement !== current.data.enforcement) {
      return invalid("The signed update policy does not match the latest installation. Install it explicitly.");
    }
    return { state: "verified", policySha256, sequence: installed.sequence, outcome: current.data.enforcement,
      ...(current.data.suite === undefined ? {} : { suite: current.data.suite }) };
  } catch (error) {
    if (error instanceof AntiRollbackError) {
      return invalid(`${error.code}: The recorded update policy is missing or differs from the workspace's signed record. ${POLICY_RECOVERY}`);
    }
    return invalid("The update policy, its signature or its installation record could not be read or verified.");
  }
}
