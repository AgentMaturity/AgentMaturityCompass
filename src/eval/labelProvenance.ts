/**
 * HP-36 review: a judge's labelled set must come from someone other than the suite author or the agent acting alone.
 * It counts when either
 * - a person accepted that exact digest at an interactive terminal (`amc eval suite calibrate --accept-labels`, the
 *   same person check as `amc skills review`), recorded outside the workspace in `<AMC home>/state/eval-labels.json`; or
 * - `<labels>.sig.json` beside it signs that digest with a key this machine's trust list admits for the `release`
 *   purpose (as signed skills are admitted, src/skills/skillSignature.ts).
 * A changed byte is a new digest, so an old acceptance or signature no longer applies.
 */
import { mkdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { isWithin } from "../utils/pathSafety.js";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { signHexDigest, verifyHexDigest } from "../crypto/keys.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { agentDecisionRefusal } from "../skills/skillTrustStore.js";
import { loadTrustContext } from "../trust/index.js";
import { checkSignature } from "../trust/signatureCheck.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import type { LabelSetSnapshot } from "./suiteLoader.js";

const STORE_REL = "state/eval-labels.json";
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const acceptanceSchema = z.strictObject({ labelSetSha256: sha, items: z.number().int().min(0), at: z.iso.datetime(), by: z.literal("command") });
const storeSchema = z.strictObject({ type: z.literal("amc.eval-labels"), version: z.literal(1), accepted: z.record(z.string(), acceptanceSchema) });
const signatureSchema = z.strictObject({ type: z.literal("amc.eval-label-signature"), version: z.literal(1), labelSetSha256: sha,
  signature: z.string().min(1).max(512), publicKeyPem: z.string().min(1).max(4096) });

/**
 * Where a labelled set's authority comes from. `root` names the exact trust root that admitted it (HP-36 third review):
 * `person:<sha256 of the acceptance record>` or `trust-list:<key id>:<sha256 of the public key>`. A calibration records
 * it, and stands only while the same root still admits the set.
 */
export type LabelProvenance = { readonly status: "accepted"; readonly at: string; readonly root: string } | { readonly status: "signed"; readonly keyId: string; readonly root: string }
  | { readonly status: "none"; readonly reason: string };
interface StoreOptions { readonly amcHome?: string; readonly env?: NodeJS.ProcessEnv; readonly workspace?: string }
type Store = z.infer<typeof storeSchema>;

const homeOf = (opts: StoreOptions): string => opts.amcHome ?? resolveAmcHome({ env: opts.env });

function readStore(opts: StoreOptions): Store | "corrupt" {
  let bytes: Buffer | null;
  try { bytes = readContainedOrNull(homeOf(opts), STORE_REL, 4 * 1024 * 1024); } catch { return "corrupt"; } // fail closed: nothing counts as accepted
  if (bytes === null) return { type: "amc.eval-labels", version: 1, accepted: {} };
  try { return storeSchema.parse(parseCanonicalJson(bytes)); } catch { return "corrupt"; }
}

/**
 * The acceptance store counts only outside the workspace (HP-36 second review): a home inside the folder the agent works
 * in could be written by the agent. Returns why the store cannot be trusted here, or null.
 */
function storeRefusal(opts: StoreOptions): string | null {
  if (opts.workspace === undefined) return null;
  const real = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } }; // a home not made yet is judged by its spelling
  return isWithin(real(opts.workspace), real(homeOf(opts))) ? "the AMC home holding labelled-set acceptances is inside the workspace, where an agent could write it" : null;
}

/** The person check `amc skills review` uses; the CLI passes `personConfirms`. */
export type PersonDecision = (workspace: string, word: string, what: string) => Promise<string | null>;

/**
 * Records a person's acceptance of this exact labelled set. The one way in: the person check runs here, together with
 * the agent-process refusal and the store location check, so no caller can write an acceptance without them.
 */
export async function acceptLabelsAsPerson(labels: LabelSetSnapshot, items: number, workspace: string, person: PersonDecision, opts: StoreOptions = {}): Promise<void> {
  const refusal = agentDecisionRefusal(workspace, opts.env ?? process.env);
  if (refusal !== null) throw new Error(refusal.replace(/review, accept or un-quarantine a skill/, "accept a judge's labelled set").replace(/amc skills review/g, "amc eval suite calibrate --accept-labels"));
  const location = storeRefusal({ ...opts, workspace });
  if (location !== null) throw new Error(`${location}; set AMC_HOME outside the workspace`);
  const declined = await person(workspace, "accept", `accept labelled set ${labels.sha256.slice(0, 16)} at this digest`);
  if (declined !== null) throw new Error(declined);
  writeAcceptance(labels, items, opts);
}

function writeAcceptance(labels: LabelSetSnapshot, items: number, opts: StoreOptions): void {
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
  // HP-36 fourth review: the root names the operator anchor that admitted the list too, so the same leaf key admitted
  // under another anchor is another root and does not carry an earlier calibration forward.
  const anchor = check.admission.listId === null ? undefined : context.listAnchors?.[check.admission.listId];
  if (anchor === undefined) return { status: "none", reason: "the operator anchor that admitted the label signing key cannot be named" };
  return { status: "signed", keyId: check.admission.keyId, root: `trust-list:${check.admission.keyId}:${sha256Hex(parsed.publicKeyPem.trim())}:anchor:${anchor}` };
}

/** Where this labelled set's authority comes from, or why it has none. */
export function labelProvenance(labels: LabelSetSnapshot, opts: StoreOptions = {}): LabelProvenance {
  const location = storeRefusal(opts);
  // HP-36 third review: both routes load their trust roots from the AMC home, so a home inside the workspace (where an
  // agent could write a trust list or an acceptance) gives no provenance by either route.
  if (location !== null) return { status: "none", reason: `${location}; no person's acceptance or trust-listed signature from there counts` };
  const store = readStore(opts);
  const accepted = store === "corrupt" ? undefined : store.accepted[labels.sha256];
  if (accepted !== undefined) return { status: "accepted", at: accepted.at, root: `person:${sha256Hex(canonicalize(accepted))}` };
  const signed = signedBy(labels);
  return signed.status === "signed" ? signed : { status: "none", reason: `${store === "corrupt" ? "the labelled-set store is unreadable; " : ""}no person accepted this labelled set and ${signed.reason}` };
}

/** The `<labels>.sig.json` text for a labelled set digest, signed with an Ed25519 or P-256 private key. */
export function labelSignatureText(labelSetSha256: string, privateKeyPem: string, publicKeyPem: string): string {
  return canonicalize({ type: "amc.eval-label-signature", version: 1, labelSetSha256, signature: signHexDigest(labelSetSha256, privateKeyPem), publicKeyPem });
}
