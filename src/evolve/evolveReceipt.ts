/**
 * HP-37: the signed receipt of one evolution loop, `amc.evolve-receipt/v1`, signed by this (evaluation) workspace's
 * auditor key. A signature shows which workspace wrote the receipt and that it is unchanged; it does not show that the
 * persona is better for a real agent. `isolation: "same-user"` is a signed field: the evaluation and deployment
 * workspaces belong to one OS user, and anyone with that user's file access can read the held-out cases.
 */
import { mkdirSync } from "node:fs";
import { readFileBounded } from "../utils/boundedRead.js";
import { join } from "node:path";
import { getPublicKeyHistory, getSigningKey, getSigningPublicKeyPem, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { EvolveVerdict, TestNumbers } from "./evolveVerdict.js";

const EVOLVE_RECEIPT_SCHEMA = "amc.evolve-receipt/v1";
const MAX_RECEIPT_BYTES = 4 * 1024 * 1024;
export function evolutionScopeNote(providerId: string): string {
  const scope = providerId === "stub"
    ? "This loop used the built-in stub. It cannot show a real model improved."
    : "Results cover only the selected cases and the recorded route. They do not establish a general improvement.";
  return scope + " Signing this receipt does not verify the whole workspace ledger. Run amc evolve export to check the recorded runs and the full ledger.";
}

/** A run the receipt names: its id, the digest of its results file, and how many provider requests the runtime retried in it. */
export interface RunRef { readonly runId: string; readonly resultsSha256: string; readonly retries: number }

export interface VariantSummary {
  readonly id: string;
  readonly parent: string | null;
  readonly personaDigest: string | null;
  readonly patchDigest: string | null;
  readonly outcome: "baseline" | "ran" | "refused" | "invalid-edit";
  readonly refusal: string | null;
  readonly trainPassRate: number | null;
  /** Exploratory: SELECT results steer the search and are never evidence. */
  readonly selectPassRate: number | null;
  readonly safetyPassed: boolean | null;
  readonly excluded: string | null;
  /** Every run this variant had, with the digest of its results file. */
  readonly runs: { readonly train: RunRef | null; readonly safety: RunRef | null; readonly select: RunRef | null };
}

export interface EvolveReceiptBody {
  readonly schema: typeof EVOLVE_RECEIPT_SCHEMA;
  readonly loopId: string;
  readonly createdAt: number;
  readonly amcVersion: string;
  readonly isolation: "same-user";
  /** Inputs that differ between runs by nature and are not pinned: the time section of each session. */
  readonly unpinnedInputs: readonly string[];
  readonly note: string;
  readonly verdict: EvolveVerdict;
  readonly reason: string;
  readonly numbers: TestNumbers | null;
  readonly baseline: { readonly personaDigest: string; readonly preset: { readonly id: string; readonly digest: string } | null };
  readonly candidate: { readonly id: string; readonly personaDigest: string; readonly persona: string; readonly patchDigest: string; readonly editorSessionId: string | null } | null;
  readonly corpus: { readonly suiteId: string; readonly suitePin: string; readonly partitionDigest: string; readonly digests: Readonly<Record<"train" | "select" | "test", readonly string[]>>;
    readonly promptDigests: Readonly<Record<"train" | "select" | "test", readonly string[]>>;
    /** The test families (their task ids), so the verdict can be recomputed from the test runs. */
    readonly testFamilies: ReadonlyArray<readonly string[]> };
  readonly testClaim: { readonly claimDigest: string; readonly sessionId: string } | null;
  readonly safety: { readonly suitePin: string; readonly baselineRun: RunRef | null; readonly candidateRun: RunRef | null; readonly candidatePassed: boolean | null };
  /** The route as resolved (provider, model, endpoint), the credential reference by name (never a secret) and the token limit. */
  readonly route: EvolveRoute;
  readonly attemptSettings: { readonly attempts: number; readonly maxSteps: number; readonly generations: number; readonly population: number; readonly agentId: string };
  readonly testRuns: { readonly baseline: RunRef; readonly candidate: RunRef } | null;
  readonly variants: readonly VariantSummary[];
  readonly journal: { readonly sessionId: string; readonly lastStageEventHash: string | null };
  /**
   * Present only on a pack loop of `amc evolve meta` (src/evolve/evolveMeta.ts): the meta loop it belongs to, its role
   * (a search pack ends after SELECT; a held-out pack measures one frozen candidate on TEST), and whether the candidates
   * were given rather than written by the editor. Ordinary loops omit it, so their receipts are unchanged.
   */
  readonly meta?: EvolveMetaRole;
}

interface EvolveMetaRole { readonly metaLoopId: string; readonly role: "search" | "held-out"; readonly given: boolean }

export interface EvolveRoute { readonly providerId: string; readonly model: string; readonly baseUrl: string; readonly credential: string | null; readonly maxTokens: number }

export interface EvolveReceipt extends EvolveReceiptBody {
  readonly signature: { readonly digestSha256: string; readonly signature: string; readonly signer: "auditor"; readonly publicKeyPem: string };
}

export const receiptPath = (workspace: string, loopId: string): string => join(workspace, ".amc", "evolve", loopId, "receipt.json");

/** Signs and writes the receipt; returns its path. */
export function writeReceipt(workspace: string, body: EvolveReceiptBody): string {
  const digestSha256 = sha256Hex(canonicalize(body));
  const receipt: EvolveReceipt = { ...body, signature: { digestSha256, signature: signHexDigest(digestSha256, getSigningKey(workspace, "config-signature")), signer: "auditor",
    publicKeyPem: getSigningPublicKeyPem(workspace, "config-signature") } };
  const path = receiptPath(workspace, body.loopId);
  mkdirSync(join(workspace, ".amc", "evolve", body.loopId), { recursive: true });
  // Keys in canonical order, so a receipt rebuilt from the journal is byte-for-byte the one first written.
  writeFileAtomic(path, `${JSON.stringify(JSON.parse(canonicalize(receipt)) as unknown, null, 2)}\n`, 0o600);
  return path;
}

/** Reads a receipt and checks its digest and signature against this workspace's auditor keys. */
export function readReceipt(workspace: string, loopId: string): { receipt: EvolveReceipt; signatureValid: boolean } {
  let bytes: Buffer;
  try { bytes = readFileBounded(receiptPath(workspace, loopId), MAX_RECEIPT_BYTES); }
  catch (error) { throw new Error(`the receipt of loop ${loopId} cannot be read as a plain file of at most 4 MiB (${error instanceof Error ? error.message : String(error)})`); }
  const receipt = JSON.parse(bytes.toString("utf8")) as EvolveReceipt;
  return { receipt, signatureValid: receiptSignedBy(receipt, getPublicKeyHistory(workspace, "auditor")) };
}

/** Whether the receipt's digest recomputes and one of these public keys signed it. The key the receipt carries is never consulted. */
export function receiptSignedBy(receipt: EvolveReceipt, publicKeys: readonly string[]): boolean {
  if (receipt?.schema !== EVOLVE_RECEIPT_SCHEMA || typeof receipt.signature?.signature !== "string") return false;
  const { signature, ...body } = receipt;
  const digest = sha256Hex(canonicalize(body));
  return digest === signature.digestSha256 && verifyHexDigestAny(digest, signature.signature, [...publicKeys]);
}
