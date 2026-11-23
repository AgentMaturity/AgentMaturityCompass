import { z } from "zod";
import { signHexDigest, verifyHexDigest } from "../crypto/keys.js";
import { loadTrustContext, type TrustContext } from "../trust/index.js";
import { checkSignature } from "../trust/signatureCheck.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { SKILL_SIGNATURE_FILE } from "./skillTree.js";

/**
 * HP-29 `signed` tier: `SKILL.sig.json` beside SKILL.md signs the skill's tree digest (src/skills/skillTree.ts). It
 * counts only when the signing key is admitted for the `release` purpose by an entry of this machine's signed trust
 * list (`<AMC home>/trust/amc-trust-list.json` under its pinned roots), the way catalog review records are admitted
 * (src/catalog/governance/support.ts). The key the file carries only finds the signer; it never vouches for itself, and
 * a workspace pin or `--pubkey` never makes a skill signed. ponytail: `release` until a dedicated purpose exists (that
 * changes the verifier package's purpose list too).
 */
const sigSchema = z.strictObject({ type: z.literal("amc.skill-signature"), version: z.literal(1),
  treeSha256: z.string().regex(/^[0-9a-f]{64}$/), signature: z.string().min(1).max(512), publicKeyPem: z.string().min(1).max(4096) });
export type SkillSignatureFile = z.infer<typeof sigSchema>;
export type SignatureVerdict = { readonly signed: true; readonly keyId: string } | { readonly signed: false; readonly reason: string };

/** The machine's trust context, read only for a skill that carries a signature. */
function machineTrust(): TrustContext | string {
  try { return loadTrustContext(); } catch (error) { return `the trust list could not be read (${error instanceof Error ? error.message : String(error)})`; }
}

export function verifySkillSignature(skill: { readonly directory?: string }, treeSha256: string, trust: TrustContext | string = "lazy"): SignatureVerdict {
  if (skill.directory === undefined) return { signed: false, reason: "no signature" };
  let raw: Buffer | null;
  try { raw = readContainedOrNull(skill.directory, SKILL_SIGNATURE_FILE, 16 * 1024); }
  catch (error) { return { signed: false, reason: `${SKILL_SIGNATURE_FILE} could not be read (${error instanceof Error ? error.message : "error"})` }; }
  if (raw === null) return { signed: false, reason: "no signature" };
  const parsed = (() => { try { return sigSchema.safeParse(parseCanonicalJson(raw)); } catch { return null; } })();
  if (parsed === null || !parsed.success) return { signed: false, reason: `${SKILL_SIGNATURE_FILE} is not a valid skill signature` };
  if (parsed.data.treeSha256 !== treeSha256) return { signed: false, reason: "the signature is for other contents (the skill changed after it was signed)" };
  const context = trust === "lazy" ? machineTrust() : trust;
  if (typeof context === "string") return { signed: false, reason: context };
  const check = checkSignature({ signature: SKILL_SIGNATURE_FILE, purpose: "release", context, candidates: [parsed.data.publicKeyPem],
    verify: pem => verifyHexDigest(treeSha256, parsed.data.signature, pem) });
  if (!check.verified) return { signed: false, reason: "the signature does not verify" };
  if (check.admission.status !== "admitted" || check.admission.source !== "trust-list" || check.admission.keyId === null)
    return { signed: false, reason: `the signing key is not admitted by this machine's trust list (${check.admission.status})` };
  return { signed: true, keyId: check.admission.keyId };
}

/** The SKILL.sig.json text for a tree digest, signed with an Ed25519 or P-256 private key (`amc skills sign`). */
export function skillSignatureText(treeSha256: string, privateKeyPem: string, publicKeyPem: string): string {
  return canonicalize({ type: "amc.skill-signature", version: 1, treeSha256, signature: signHexDigest(treeSha256, privateKeyPem), publicKeyPem });
}
