/**
 * HP-37: the signed receipt of one evolution loop, `amc.evolve-receipt/v1`, signed by this (evaluation) workspace's
 * auditor key. A signature shows which workspace wrote the receipt and that it is unchanged; it does not show that the
 * persona is better for a real agent. `isolation: "same-user"` is a signed field: the evaluation and deployment
 * workspaces belong to one OS user, and anyone with that user's file access can read the held-out cases.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPublicKeyHistory, getSigningKey, getSigningPublicKeyPem, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { EvolveVerdict, TestNumbers } from "./evolveVerdict.js";

export const EVOLVE_RECEIPT_SCHEMA = "amc.evolve-receipt/v1";
const MAX_RECEIPT_BYTES = 4 * 1024 * 1024;
export const STUB_ONLY_NOTE = "Only stub workflows are verified; no real improvement has been measured.";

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
}

export interface EvolveReceiptBody {
  readonly schema: typeof EVOLVE_RECEIPT_SCHEMA;
  readonly loopId: string;
  readonly createdAt: number;
  readonly amcVersion: string;
  readonly isolation: "same-user";
  readonly note: string;
  readonly verdict: EvolveVerdict;
  readonly reason: string;
  readonly numbers: TestNumbers | null;
  readonly baseline: { readonly personaDigest: string; readonly preset: { readonly id: string; readonly digest: string } | null };
  readonly candidate: { readonly id: string; readonly personaDigest: string; readonly persona: string; readonly patchDigest: string; readonly editorSessionId: string | null } | null;
  readonly corpus: { readonly suiteId: string; readonly partitionDigest: string; readonly digests: Readonly<Record<"train" | "select" | "test", readonly string[]>> };
  readonly testClaim: { readonly claimDigest: string; readonly sessionId: string } | null;
  readonly safety: { readonly suiteSha256: string; readonly baselineRun: string | null; readonly candidateRun: string | null; readonly candidatePassed: boolean | null };
  readonly route: { readonly providerId: string; readonly model: string | null };
  readonly attemptSettings: { readonly attempts: number; readonly maxSteps: number; readonly generations: number; readonly population: number; readonly agentId: string };
  readonly testRuns: { readonly baseline: { readonly runId: string; readonly resultsSha256: string }; readonly candidate: { readonly runId: string; readonly resultsSha256: string } } | null;
  readonly variants: readonly VariantSummary[];
  readonly journal: { readonly sessionId: string; readonly lastStageEventHash: string | null };
}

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
  writeFileAtomic(path, `${JSON.stringify(receipt, null, 2)}\n`, 0o600);
  return path;
}

/** Reads a receipt and checks its digest and signature against this workspace's auditor keys. */
export function readReceipt(workspace: string, loopId: string): { receipt: EvolveReceipt; signatureValid: boolean } {
  const bytes = readFileSync(receiptPath(workspace, loopId));
  if (bytes.length > MAX_RECEIPT_BYTES) throw new Error("the evolve receipt is too large to read");
  const receipt = JSON.parse(bytes.toString("utf8")) as EvolveReceipt;
  if (receipt.schema !== EVOLVE_RECEIPT_SCHEMA || typeof receipt.signature?.signature !== "string") return { receipt, signatureValid: false };
  const { signature, ...body } = receipt;
  const digest = sha256Hex(canonicalize(body));
  return { receipt, signatureValid: digest === signature.digestSha256 && verifyHexDigestAny(digest, signature.signature, getPublicKeyHistory(workspace, "auditor")) };
}
