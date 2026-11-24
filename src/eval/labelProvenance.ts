/**
 * HP-36 review: a judge's labelled set must come from someone other than the suite author or the agent acting alone.
 * It counts when either
 * - a person accepted that exact digest at an interactive terminal (`amc eval suite calibrate --accept-labels`, the
 *   same person check as `amc skills review`), recorded outside the workspace in `<AMC home>/state/eval-labels.json`; or
 * - `<labels>.sig.json` beside it signs that digest with a key this machine's trust list admits for the `release`
 *   purpose (as signed skills are admitted, src/skills/skillSignature.ts).
 * A changed byte is a new digest, so an old acceptance or signature no longer applies.
 */
import { mkdirSync } from "node:fs";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { signHexDigest, verifyHexDigest } from "../crypto/keys.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { agentDecisionRefusal } from "../skills/skillTrustStore.js";
import { loadTrustContext } from "../trust/index.js";
import { checkSignature } from "../trust/signatureCheck.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import type { LabelSetSnapshot } from "./suiteLoader.js";

const STORE_REL = "state/eval-labels.json";
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const acceptanceSchema = z.strictObject({ labelSetSha256: sha, items: z.number().int().min(0), at: z.iso.datetime(), by: z.literal("command") });
const storeSchema = z.strictObject({ type: z.literal("amc.eval-labels"), version: z.literal(1), accepted: z.record(z.string(), acceptanceSchema) });
const signatureSchema = z.strictObject({ type: z.literal("amc.eval-label-signature"), version: z.literal(1), labelSetSha256: sha,
  signature: z.string().min(1).max(512), publicKeyPem: z.string().min(1).max(4096) });

export type LabelProvenance = { readonly status: "accepted"; readonly at: string } | { readonly status: "signed"; readonly keyId: string } | { readonly status: "none"; readonly reason: string };
interface StoreOptions { readonly amcHome?: string; readonly env?: NodeJS.ProcessEnv }
type Store = z.infer<typeof storeSchema>;

const homeOf = (opts: StoreOptions): string => opts.amcHome ?? resolveAmcHome({ env: opts.env });

function readStore(opts: StoreOptions): Store | "corrupt" {
  let bytes: Buffer | null;
  try { bytes = readContainedOrNull(homeOf(opts), STORE_REL, 4 * 1024 * 1024); } catch { return "corrupt"; } // fail closed: nothing counts as accepted
  if (bytes === null) return { type: "amc.eval-labels", version: 1, accepted: {} };
  try { return storeSchema.parse(parseCanonicalJson(bytes)); } catch { return "corrupt"; }
}

/** Records a person's acceptance of this exact labelled set. Throws for an agent's process or an unwritable store. */
export function recordLabelAcceptance(labels: LabelSetSnapshot, items: number, workspace: string, opts: StoreOptions = {}): void {
  const refusal = agentDecisionRefusal(workspace, opts.env ?? process.env);
  if (refusal !== null) throw new Error(refusal.replace(/review, accept or un-quarantine a skill/, "accept a judge's labelled set").replace(/amc skills review/g, "amc eval suite calibrate --accept-labels"));
  const home = homeOf(opts);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  ensureContainedDir(home, "state");
  withControlFileLock({ root: `${home}/state`, name: "eval-labels", operation: () => {
    const current = readStore(opts);
    if (current === "corrupt") throw new Error(`the labelled-set store at ${home}/${STORE_REL} is unreadable; move it aside and accept the sets again`);
    const record = { labelSetSha256: labels.sha256, items, at: new Date().toISOString(), by: "command" as const };
    writeContained(home, STORE_REL, canonicalize(storeSchema.parse({ ...current, accepted: { ...current.accepted, [labels.sha256]: record } })), 0o600);
  } });
}

function signedBy(labels: LabelSetSnapshot): Extract<LabelProvenance, { status: "signed" | "none" }> {
  if (labels.signature === null) return { status: "none", reason: "no signature beside the labelled set" };
  let parsed: z.infer<typeof signatureSchema>;
  try { parsed = signatureSchema.parse(parseCanonicalJson(labels.signature)); } catch { return { status: "none", reason: "the signature beside the labelled set is not a valid label signature" }; }
  if (parsed.labelSetSha256 !== labels.sha256) return { status: "none", reason: "the signature is for other contents (the labelled set changed after it was signed)" };
  let context;
  try { context = loadTrustContext(); } catch (error) { return { status: "none", reason: `the trust list could not be read (${error instanceof Error ? error.message : String(error)})` }; }
  const check = checkSignature({ signature: "labelled-set signature", purpose: "release", context, candidates: [parsed.publicKeyPem],
    verify: (pem) => verifyHexDigest(labels.sha256, parsed.signature, pem) });
  if (!check.verified) return { status: "none", reason: "the label signature does not verify" };
  if (check.admission.status !== "admitted" || check.admission.source !== "trust-list" || check.admission.keyId === null) {
    return { status: "none", reason: `the label signing key is not admitted by this machine's trust list (${check.admission.status})` };
  }
  return { status: "signed", keyId: check.admission.keyId };
}

/** Where this labelled set's authority comes from, or why it has none. */
export function labelProvenance(labels: LabelSetSnapshot, opts: StoreOptions = {}): LabelProvenance {
  const store = readStore(opts);
  const accepted = store === "corrupt" ? undefined : store.accepted[labels.sha256];
  if (accepted !== undefined) return { status: "accepted", at: accepted.at };
  const signed = signedBy(labels);
  return signed.status === "signed" ? signed : { status: "none", reason: `${store === "corrupt" ? "the labelled-set store is unreadable; " : ""}no person accepted this labelled set and ${signed.reason}` };
}

/** The `<labels>.sig.json` text for a labelled set digest, signed with an Ed25519 or P-256 private key. */
export function labelSignatureText(labelSetSha256: string, privateKeyPem: string, publicKeyPem: string): string {
  return canonicalize({ type: "amc.eval-label-signature", version: 1, labelSetSha256, signature: signHexDigest(labelSetSha256, privateKeyPem), publicKeyPem });
}
