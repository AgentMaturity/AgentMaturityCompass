import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { z } from "zod";
import { ensureSigningKeys } from "../crypto/keys.js";
import { signDigestWithPolicy, signDigestWithPolicyAsync, verifySignedDigest } from "../crypto/signing/signer.js";
import type { SignatureEnvelope, SignedDigest } from "../crypto/signing/signerTypes.js";
import { pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";

const artifactKindSchema = z.enum([
    "lifecycle-artifact",
    "lifecycle-receipt-bundle",
    "enforce-resource-manifest",
    "enforce-resource-snapshot",
    "enforce-resource-lifecycle-receipt",
    "enforce-resource-restore-receipt",
    "observability-lane",
    "org-run-artifact",
    "runtime-firewall-policy",
    "runtime-firewall-decision",
    "guardrail-control-state",
    "guardrail-control-head",
    "runtime-autonomy-boundary-decision",
    "runtime-run-state",
    "runtime-run-event",
    "runtime-lifecycle-graph",
    "runtime-state-checkpoint",
    "runtime-state-restore-proof",
    "partner-interoperability-fixture",
    "rag-grounding-eval-receipt",
    "fleet-lifecycle-run",
    "trace-failure-index",
    "fixer-rca-report",
    "governed-optimizer-run",
    "reasoning-memory-item",
    "reasoning-memory-receipt",
    "knowledge-refresh-lineage-receipt",
    "exploit-confirmation-scope",
    "exploit-confirmation-proof",
    "neutral-import-artifact",
    "inference-strategy-run",
    "evaluator-registry-manifest",
    "effective-policy-receipt",
    "a4-stage-output",
    "legal-hold",
    "a4-binder",
    "a4-package",
    "a4-deployment-plan",
    "a4-deployment-receipt",
    "a4-rollback-receipt",
    "a4-amc-check",
    "a4-context-plugin",
    "scoped-exception",
    "scoped-exception-revocation",
    "standing-yes",
    "standing-yes-end",
    "small-changes-permission",
    "editor-permission",
    "break-glass",
    "review-record",
    "change-envelope"
]);

const artifactSignatureFields = {
  artifactKind: artifactKindSchema,
  artifactSha256: z.string().length(64),
  signature: z.string().min(1),
  signedTs: z.number().int(),
  signer: z.literal("auditor"),
  envelope: z.unknown().optional()
};

const artifactSignatureSchema = z.discriminatedUnion("schemaVersion", [
  z.object({
    schemaVersion: z.literal("2026-05-22"),
    ...artifactSignatureFields
  }),
  z.object({
    schemaVersion: z.literal("2026-07-10"),
    ...artifactSignatureFields
  })
]);

export type ArtifactSignature = z.infer<typeof artifactSignatureSchema>;

export interface ArtifactSignatureVerification {
  valid: boolean;
  signatureExists: boolean;
  artifactPath: string;
  sigPath: string;
  reason: string | null;
  artifactSha256: string | null;
}

export interface ArtifactSignatureSnapshotVerification extends ArtifactSignatureVerification {
  artifactBytes: Buffer | null;
  signature: ArtifactSignature | null;
}

export function artifactSigPath(path: string): string {
  return `${path}.sig`;
}

function domainSeparatedArtifactDigest(input: {
  artifactKind: ArtifactSignature["artifactKind"];
  artifactSha256: string;
}): string {
  return sha256Hex(Buffer.from(
    `AMC_ARTIFACT_SIGNATURE_V2\0${input.artifactKind}\0${input.artifactSha256}`,
    "utf8"
  ));
}

type ArtifactBytes = { workspace: string; artifactKind: ArtifactSignature["artifactKind"]; bytes: Buffer };

function artifactDigest(input: ArtifactBytes): { artifactSha256: string; digestHex: string } {
  const artifactSha256 = sha256Hex(Buffer.from(input.bytes));
  return { artifactSha256, digestHex: domainSeparatedArtifactDigest({ artifactKind: input.artifactKind, artifactSha256 }) };
}

function artifactSignatureOf(input: ArtifactBytes, artifactSha256: string, signed: SignedDigest): ArtifactSignature {
  return artifactSignatureSchema.parse({ schemaVersion: "2026-07-10", artifactKind: input.artifactKind, artifactSha256,
    signature: signed.signature, signedTs: signed.signedTs, signer: "auditor", envelope: signed.envelope });
}

/** Sign exact bytes using existing workspace keys, without publishing an artifact or signature file. */
export function signArtifactBytes(input: ArtifactBytes): ArtifactSignature {
  const { artifactSha256, digestHex } = artifactDigest(input);
  return artifactSignatureOf(input, artifactSha256, signDigestWithPolicy({ workspace: input.workspace, kind: "BUNDLE", digestHex }));
}

/** `signArtifactBytes` through the awaitable policy signer (P2-08 key providers); refuses in no-sign mode and without a key. */
export async function signArtifactBytesAsync(input: ArtifactBytes): Promise<ArtifactSignature> {
  const { artifactSha256, digestHex } = artifactDigest(input);
  return artifactSignatureOf(input, artifactSha256, await signDigestWithPolicyAsync({ workspace: input.workspace, kind: "BUNDLE", digestHex }));
}

/** Verify a prepared signature against its exact bytes before publishing either file. */
export function verifyArtifactBytesSignature(input: {
  workspace: string;
  artifactKind: ArtifactSignature["artifactKind"];
  bytes: Buffer;
  signature: ArtifactSignature;
}): boolean {
  try {
    const signature = artifactSignatureSchema.parse(input.signature);
    const artifactSha256 = sha256Hex(Buffer.from(input.bytes));
    if (signature.schemaVersion !== "2026-07-10" || signature.artifactKind !== input.artifactKind ||
        signature.artifactSha256 !== artifactSha256) return false;
    return verifySignedDigest({
      workspace: input.workspace,
      digestHex: domainSeparatedArtifactDigest({ artifactKind: input.artifactKind, artifactSha256 }),
      signed: signature
    });
  } catch { return false; }
}

export function signArtifactFile(input: {
  workspace: string;
  path: string;
  artifactKind: ArtifactSignature["artifactKind"];
  /** Optional exact publication bytes; callers that omit them keep the existing file-read path. */
  bytes?: Buffer;
}): { sigPath: string; signature: ArtifactSignature } {
  const publicationBytes = input.bytes === undefined ? undefined : Buffer.from(input.bytes);
  ensureSigningKeys(input.workspace);
  const signature = signArtifactBytes({
    workspace: input.workspace,
    artifactKind: input.artifactKind,
    bytes: publicationBytes ?? readFileSync(input.path)
  });
  const sigPath = artifactSigPath(input.path);
  writeFileAtomic(sigPath, `${JSON.stringify(signature, null, 2)}\n`, 0o644);
  return { sigPath, signature };
}

export function trySignArtifactFile(input: {
  workspace: string;
  path: string;
  artifactKind: ArtifactSignature["artifactKind"];
  /** The exact bytes just written: signed instead of re-reading a file someone else may have replaced. */
  bytes?: Buffer;
}): { sigPath: string; signature: ArtifactSignature } | null {
  try {
    return signArtifactFile(input);
  } catch {
    return null;
  }
}

/** Opt-in limits bound the actual descriptor read, including a file that grows after stat. */
function readArtifactSnapshot(path: string, maxBytes?: number): Buffer {
  if (maxBytes === undefined) return readFileSync(path);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024) {
    throw new Error("artifact snapshot bound must be 1 through 67108864 bytes");
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("artifact snapshot exceeds its bound or is not a regular file");
    const bytes = Buffer.alloc(maxBytes + 1);
    let size = 0;
    while (size < bytes.length) {
      const count = readSync(fd, bytes, size, bytes.length - size, null);
      if (count === 0) break;
      size += count;
    }
    if (size > maxBytes) throw new Error("artifact snapshot exceeds its bound");
    return bytes.subarray(0, size);
  } finally { closeSync(fd); }
}

export function readAndVerifyArtifactFileSignature(input: {
  workspace: string;
  path: string;
  artifactKind?: ArtifactSignature["artifactKind"];
  requireDomainSeparated?: boolean;
  /** Optional bounds; callers that omit them retain the existing read behavior. */
  maxArtifactBytes?: number;
  maxSignatureBytes?: number;
}): ArtifactSignatureSnapshotVerification {
  const sigPath = artifactSigPath(input.path);
  if (!pathExists(input.path)) {
    return {
      valid: false,
      signatureExists: pathExists(sigPath),
      artifactPath: input.path,
      sigPath,
      reason: "artifact missing",
      artifactSha256: null,
      artifactBytes: null,
      signature: null
    };
  }
  if (!pathExists(sigPath)) {
    return {
      valid: false,
      signatureExists: false,
      artifactPath: input.path,
      sigPath,
      reason: "signature missing",
      artifactSha256: null,
      artifactBytes: null,
      signature: null
    };
  }
  try {
    const artifactBytes = readArtifactSnapshot(input.path, input.maxArtifactBytes);
    const signatureText = input.maxSignatureBytes === undefined ? readUtf8(sigPath)
      : readArtifactSnapshot(sigPath, input.maxSignatureBytes).toString("utf8");
    const signature = artifactSignatureSchema.parse(JSON.parse(signatureText) as unknown);
    if (input.artifactKind && signature.artifactKind !== input.artifactKind) {
      return {
        valid: false,
        signatureExists: true,
        artifactPath: input.path,
        sigPath,
        reason: `artifact kind mismatch: expected ${input.artifactKind}, got ${signature.artifactKind}`,
        artifactSha256: null,
        artifactBytes,
        signature
      };
    }
    if (input.requireDomainSeparated && signature.schemaVersion !== "2026-07-10") {
      return {
        valid: false,
        signatureExists: true,
        artifactPath: input.path,
        sigPath,
        reason: "legacy artifact signature is not domain-separated",
        artifactSha256: null,
        artifactBytes,
        signature
      };
    }
    const artifactSha256 = sha256Hex(artifactBytes);
    if (artifactSha256 !== signature.artifactSha256) {
      return {
        valid: false,
        signatureExists: true,
        artifactPath: input.path,
        sigPath,
        reason: "digest mismatch",
        artifactSha256,
        artifactBytes,
        signature
      };
    }
    const digestHex = signature.schemaVersion === "2026-07-10"
      ? domainSeparatedArtifactDigest({ artifactKind: signature.artifactKind, artifactSha256 })
      : artifactSha256;
    const valid = verifySignedDigest({
      workspace: input.workspace,
      digestHex,
      signed: {
        signature: signature.signature,
        envelope: signature.envelope as SignatureEnvelope | undefined
      }
    });
    return {
      valid,
      signatureExists: true,
      artifactPath: input.path,
      sigPath,
      reason: valid ? null : "signature verification failed",
      artifactSha256,
      artifactBytes,
      signature
    };
  } catch (error) {
    return {
      valid: false,
      signatureExists: true,
      artifactPath: input.path,
      sigPath,
      reason: error instanceof Error ? error.message : String(error),
      artifactSha256: null,
      artifactBytes: null,
      signature: null
    };
  }
}

export function verifyArtifactFileSignature(input: {
  workspace: string;
  path: string;
  artifactKind?: ArtifactSignature["artifactKind"];
  requireDomainSeparated?: boolean;
}): ArtifactSignatureVerification {
  const { artifactBytes: _artifactBytes, signature: _signature, ...verification } = readAndVerifyArtifactFileSignature(input);
  return verification;
}
