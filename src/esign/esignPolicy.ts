import YAML from "yaml";
import { z } from "zod";
import { AntiRollbackError, compareHighWater, readHighWater, workspaceScope } from "../keys/highWater.js";
import { readNativeUpdateJournal } from "../lifecycle/nativeUpdateJournal.js";
import { readUpdateAuditInSession } from "../lifecycle/updateEvidenceReader.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { esignPolicySchema, hexDigestSchema, type EsignPolicy } from "./esignSchemas.js";

/**
 * The signed, opt-in esign policy (design 3): `.amc/esign-policy.yaml` plus `.sig` (OPS_POLICY signer), each install and
 * removal a sealed journal entry, and a machine high-water mark outside the workspace. It mirrors the native update
 * policy (src/approvals/nativeUpdatePolicyRecord.ts, src/lifecycle/nativeUpdatePolicy.ts) and reuses its journal writer.
 */
export const ESIGN_POLICY_PATH = ".amc/esign-policy.yaml";
export const ESIGN_POLICY_SIGNATURE_PATH = `${ESIGN_POLICY_PATH}.sig`;
export const ESIGN_POLICY_STREAM = { auditType: "ESIGN_POLICY_INSTALLATION", agentId: "@workspace", prefix: "esign-policy-" };
export const MAX_ESIGN_POLICY_BYTES = 64 * 1024;
const MAX_POLICY_BYTES = MAX_ESIGN_POLICY_BYTES;
export const REMOVED_MARK = sha256Hex("amc.esign-policy-removal/v1");
const ESIGN_POLICY_RECOVERY = "An owner can restore the latest signed ledger and esign policy files from a trusted backup, "
  + "or run amc esign policy remove --session-token-file <owner-session-file>.";

/** Where the owner was. Rows from before this field have none: they all came from a terminal. */
const by = z.enum(["terminal", "page"]).optional();
const changeSchema = z.discriminatedUnion("change", [
  z.object({ schema: z.literal("amc.esign-policy-change/v1"), actor: z.string().min(1), change: z.literal("install"), by, policySha256: hexDigestSchema }),
  z.object({ schema: z.literal("amc.esign-policy-change/v1"), actor: z.string().min(1), change: z.literal("remove"), by, policySha256: hexDigestSchema })
]);

export type EsignPolicyState =
  | { state: "absent" }
  | { state: "invalid"; missing: string }
  | { state: "verified"; policy: EsignPolicy; sequence: number; policySha256: string; by: "terminal" | "page" };

/**
 * The high-water kind "esign-policy" is not in the closed HighWaterKind union and src/keys/highWater.ts may not be
 * edited by this lane, so the key is spelled here in the same `<kind>:<id>` form; every highWater function takes a key.
 */
export const esignPolicyMarkKey = (workspace: string): string => `esign-policy:${workspaceScope(workspace)}`;

export function latestEsignPolicyChange(workspace: string) {
  const head = readNativeUpdateJournal(workspace, ESIGN_POLICY_STREAM);
  return head === null ? null : { ...changeSchema.parse(head.meta), sequence: head.sequence };
}

const invalid = (missing: string): EsignPolicyState => ({ state: "invalid", missing });

export function readEsignPolicy(workspace: string): EsignPolicyState {
  try {
    const key = esignPolicyMarkKey(workspace);
    const mark = readHighWater(key);
    const bytes = readContainedOrNull(workspace, ESIGN_POLICY_PATH, MAX_POLICY_BYTES);
    const signature = readContainedOrNull(workspace, ESIGN_POLICY_SIGNATURE_PATH, MAX_POLICY_BYTES);
    // Nothing on disk and no mark on this machine: only the journal head can still show a recorded install (a fresh
    // verifier has no mark). A workspace that never installed the policy has no head and reads as absent.
    if (mark === null && bytes === null && signature === null) {
      // A journal that cannot be read could hide a recorded install, so it fails closed. A healthy ledger with no
      // esign-policy session (or none at all) answers from the index lookup alone and reads as absent.
      let installed: ReturnType<typeof latestEsignPolicyChange>;
      try { installed = latestEsignPolicyChange(workspace); } catch {
        return invalid(`The esign policy journal could not be read, so AMC cannot tell whether a policy was installed. ${ESIGN_POLICY_RECOVERY}`);
      }
      if (installed === null || installed.change === "remove") return { state: "absent" };
      return invalid(`ROLLBACK_DETECTED: The recorded esign policy file is missing. ${ESIGN_POLICY_RECOVERY}`);
    }
    const installed = latestEsignPolicyChange(workspace);
    if (mark !== null && mark.sha256 !== REMOVED_MARK && (installed?.change !== "install" || bytes === null || signature === null)) {
      return invalid(`ROLLBACK_DETECTED: The recorded esign policy, its signature or its signed installation is missing. ${ESIGN_POLICY_RECOVERY}`);
    }
    compareHighWater(key, mark, installed?.sequence ?? 0, installed?.change === "install" ? installed.policySha256 : REMOVED_MARK);
    if (bytes === null && signature === null && installed?.change !== "install") return { state: "absent" };
    if (bytes === null || signature === null) return invalid(`The esign policy or its signature is missing. ${ESIGN_POLICY_RECOVERY}`);
    if (!verifyAuditorSignatureBytes(workspace, "OPS_POLICY", bytes, signature).valid) return invalid("The esign policy signature could not be verified.");
    const parsed = esignPolicySchema.safeParse(YAML.parse(bytes.toString("utf8")));
    if (!parsed.success) return invalid("The signed esign policy has an invalid format.");
    const policySha256 = sha256Hex(bytes);
    if (installed?.change !== "install" || installed.policySha256 !== policySha256) {
      return invalid("The signed esign policy does not match the latest installation. Install it explicitly.");
    }
    return { state: "verified", policy: parsed.data, sequence: installed.sequence, policySha256, by: installed.by ?? "terminal" };
  } catch (error) {
    if (error instanceof AntiRollbackError) return invalid(`${error.code}: The esign policy differs from this machine's record. ${ESIGN_POLICY_RECOVERY}`);
    return invalid(`The esign policy, its signature or its installation record could not be read or verified. ${ESIGN_POLICY_RECOVERY}`);
  }
}

/** The signed journal entry for one sequence, for verifiers checking a signature's `policy` reference; null when absent. */
export function esignPolicyChangeAt(workspace: string, sequence: number): z.infer<typeof changeSchema> | null {
  try {
    const sessionId = `${ESIGN_POLICY_STREAM.prefix}${String(sequence).padStart(16, "0")}`;
    const entry = readUpdateAuditInSession(workspace, sessionId, ESIGN_POLICY_STREAM.auditType, ESIGN_POLICY_STREAM.agentId);
    return entry.meta.sequence === sequence ? changeSchema.parse(entry.meta) : null;
  } catch {
    return null;
  }
}
