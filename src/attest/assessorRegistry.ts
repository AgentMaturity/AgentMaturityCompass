import { createHash } from "node:crypto";
import { z } from "zod";
import { isoTimeSchema, nonEmpty, sha256HexSchema } from "../contracts/v1/common.js";
import { scopedAttestationV2Schema } from "../contracts/v2/scopedAttestation.js";
import { verifySignatureEnvelope } from "../crypto/signing/signatureEnvelope.js";
import { SIGNING_ALGORITHMS } from "../keys/algorithmPolicy.js";
import { attempt, checkedDescription, signChecked, type KeyProvider, type KeyRef } from "../keys/provider.js";
import { admitKey } from "../trust/admission.js";
import type { TrustContext } from "../trust/trustContext.js";
import { canonicalize, isCanonicalSignatureBase64 } from "../utils/json.js";
import { assessEvidence } from "./assessorEvidence.js";

const PURPOSE = "independent-attestation" as const;
const scopedBodySchema = scopedAttestationV2Schema.omit({ signature: true });
const scopeSchema = scopedBodySchema.pick({
  tenantId: true, workspaceId: true, subjectId: true, snapshotDigest: true, deployment: true, profile: true, window: true, exclusions: true
});
const targetSchema = scopeSchema.pick({ tenantId: true, workspaceId: true, subjectId: true, profile: true });
const statusSchema = z.enum(["active", "suspended", "revoked"]);
const scopeGrantSchema = targetSchema.extend({
  subjectOrganizationId: nonEmpty,
  evidenceProducerOrganizationId: nonEmpty,
  workspaceKeyIds: z.array(sha256HexSchema)
});
export const assessorRecordV1Schema = z.strictObject({
  type: z.literal("amc.assessor"),
  version: z.literal(1),
  assessorId: nonEmpty,
  organizationId: nonEmpty,
  keyId: sha256HexSchema,
  status: statusSchema,
  validFrom: isoTimeSchema,
  expiresAt: isoTimeSchema,
  grants: z.array(scopeGrantSchema).min(1)
});

export const assessorRegistryV1Schema = z.strictObject({
  type: z.literal("amc.assessor-registry"),
  version: z.literal(1),
  trustListId: nonEmpty,
  issuedAt: isoTimeSchema,
  expiresAt: isoTimeSchema,
  assessors: z.array(assessorRecordV1Schema),
  blockedAttestations: z.record(sha256HexSchema, z.enum(["suspended", "revoked"]))
}).refine(({ assessors }) =>
  new Set(assessors.map(a => a.keyId)).size === assessors.length &&
  new Set(assessors.map(a => a.assessorId)).size === assessors.length, "duplicate assessor or issuer key");

export type AssessorRegistryV1 = z.infer<typeof assessorRegistryV1Schema>;
export type ScopedAttestationBody = z.infer<typeof scopedBodySchema>;
export type ScopedAttestation = z.infer<typeof scopedAttestationV2Schema>;

export interface AssessorVerificationInputs {
  /** Operator-controlled sources, never read from the artifact or evidence. Reload on each call. */
  readAuthority: () => { registry: unknown; trust: TrustContext };
  expectedScope: z.infer<typeof scopeSchema>;
  minimumSequence: number;
  /** Evidence obtained and provenance-checked independently; digests don't establish provenance. */
  evidence: ReadonlyMap<string, Uint8Array>;
}

/** The v2 wire spec commits to the body, not provider metadata in the signature envelope. */
export function assessorAttestationDigest(body: ScopedAttestationBody): string {
  return createHash("sha256").update("AMC_SCOPED_ATTESTATION_V2\0").update(canonicalize(scopedBodySchema.parse(body))).digest("hex");
}

function authorize(body: ScopedAttestationBody, digest: string, input: AssessorVerificationInputs) {
  const { registry: rawRegistry, trust } = input.readAuthority();
  const registry = assessorRegistryV1Schema.parse(rawRegistry);
  const asOf = trust.asOf.getTime();
  const at = Date.parse;
  if (trust.mode !== "pinned" || !Number.isFinite(asOf) || !(at(registry.issuedAt) <= asOf && asOf < at(registry.expiresAt))) {
    throw new Error("current pinned assessor registry unavailable");
  }
  if (!Number.isSafeInteger(input.minimumSequence) || input.minimumSequence < 0 || body.sequence < input.minimumSequence) {
    throw new Error("attestation sequence refused");
  }
  const { tenantId, workspaceId, subjectId, snapshotDigest, deployment, profile, window, exclusions } = body;
  if (canonicalize(scopeSchema.parse(input.expectedScope)) !==
      canonicalize({ tenantId, workspaceId, subjectId, snapshotDigest, deployment, profile, window, exclusions })) {
    throw new Error("attestation scope mismatch");
  }
  if (!(at(body.window.start) < at(body.window.end) && at(body.window.end) <= at(body.issuedAt) && at(body.issuedAt) <= asOf &&
      asOf < at(body.expiresAt))) throw new Error("invalid attestation time or attestation expired");

  const assessor = registry.assessors.find(record => record.keyId === body.issuerKeyId);
  if (!assessor) throw new Error("assessor is not pinned");
  if (assessor.status !== "active") throw new Error(`assessor is ${assessor.status}`);
  if (!(at(assessor.validFrom) <= at(body.issuedAt) && asOf < at(assessor.expiresAt) &&
      at(body.expiresAt) <= at(assessor.expiresAt))) throw new Error("assessor term refused (not yet active, expired or too short)");
  const blocked = registry.blockedAttestations[digest];
  if (blocked !== undefined) throw new Error(`attestation is ${blocked}`);

  const grants = assessor.grants.filter(grant => grant.tenantId === body.tenantId && grant.workspaceId === body.workspaceId &&
    grant.subjectId === body.subjectId && grant.profile.id === body.profile.id && grant.profile.version === body.profile.version);
  const grant = grants[0];
  if (!grant || grants.length !== 1) throw new Error("assessor is not admitted for this scope");
  if (assessor.organizationId === grant.subjectOrganizationId || assessor.organizationId === grant.evidenceProducerOrganizationId ||
      grant.workspaceKeyIds.includes(body.issuerKeyId)) throw new Error("self-issuance is not authorized");

  const lists = trust.lists.filter(list => list.listId === registry.trustListId);
  const list = lists[0];
  const entry = list?.entries.find(pin => pin.keyId === body.issuerKeyId);
  if (lists.length !== 1 || !list || !entry || entry.subject !== assessor.assessorId ||
      !(at(list.issuedAt) <= asOf && asOf < at(list.expiresAt)) ||
      trust.lists.some(other => other.entries.some(pin => pin.keyId === body.issuerKeyId &&
        (pin.purposes.length !== 1 || pin.purposes[0] !== PURPOSE)))) {
    throw new Error("assessor has no dedicated issuer pin in the program trust list");
  }
  if (trust.lists.some(other => other.entries.some(pin => pin.keyId === body.issuerKeyId &&
    pin.revokedAt !== undefined && (pin.revocationReason === "key-compromise" || asOf >= at(pin.revokedAt))))) {
    throw new Error("assessor issuer key is revoked");
  }
  const admission = admitKey({ publicKeyPem: entry.publicKeyPem, purpose: PURPOSE,
    signature: "scoped attestation", claimedSignedAt: body.issuedAt,
    context: { ...trust, lists, explicitPins: [], allowUnpinned: false } });
  if (admission.status !== "admitted" || admission.source !== "trust-list" ||
      (entry.validTo !== null && at(body.expiresAt) > at(entry.validTo))) {
    throw new Error(`assessor issuer key refused: ${admission.status === "admitted" ? "term too short" : admission.status}`);
  }
  return { entry, assessorId: assessor.assessorId, validAsOf: new Date(Math.max(at(registry.issuedAt), at(list.issuedAt))).toISOString() };
}

/** Verifies the record and recomputes its scoped findings, against independently held inputs. Throws on refusal. */
export function verifyAssessorAttestation(value: unknown, input: AssessorVerificationInputs) {
  const { signature, ...body } = scopedAttestationV2Schema.parse(value);
  const digest = assessorAttestationDigest(body);
  const { entry, assessorId, validAsOf } = authorize(body, digest, input);
  if (signature.pubkeyB64 !== Buffer.from(entry.publicKeyPem).toString("base64") || signature.alg !== entry.algorithm ||
      signature.fingerprint !== entry.keyId || signature.signedTs !== Date.parse(body.issuedAt) ||
      signature.signer.type !== "NOTARY" || signature.signer.notaryFingerprint !== entry.keyId ||
      !isCanonicalSignatureBase64(signature.sigB64) ||
      !verifySignatureEnvelope(digest, signature, { trustedPublicKeys: [entry.publicKeyPem], requireTrustedKey: true })) {
    throw new Error("attestation signature does not match the pinned issuer");
  }
  return { assessorId, validAsOf, finding: assessEvidence(body, input.evidence) };
}

function assertSigningEnabled(): void {
  if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode does not authorize assessor issuance");
}

/** No default signer: the independent operator supplies an explicit external provider and its ref. */
export async function issueAssessorAttestation(value: unknown, input: AssessorVerificationInputs,
  signer?: { provider: KeyProvider; ref: KeyRef }): Promise<ScopedAttestation> {
  assertSigningEnabled();
  if (!signer || signer.provider.id === "file" || signer.ref.provider !== signer.provider.id) {
    throw new Error("an explicit external assessor signer is required");
  }
  const { provider } = signer, ref = { ...signer.ref };
  const body = scopedBodySchema.parse(value);
  const digest = assessorAttestationDigest(body);
  const initial = authorize(body, digest, input);
  assessEvidence(body, input.evidence);
  const described = await attempt(ref.provider, "describe", () => provider.describe({ ...ref }));
  const key = checkedDescription({ ...described, ref: { ...described.ref } }, { allowed: SIGNING_ALGORITHMS, requireNonExportable: true });
  const checkCurrent = () => {
    assertSigningEnabled();
    const { entry, assessorId } = authorize(body, digest, input);
    if (assessorId !== initial.assessorId || key.ref.provider !== ref.provider || key.ref.id !== ref.id ||
        key.ref.version !== ref.version || key.keyId !== entry.keyId || key.algorithm !== entry.algorithm ||
        key.publicKeyPem !== entry.publicKeyPem) throw new Error("provider key does not match the pinned assessor issuer");
  };
  checkCurrent();
  const signed = await signChecked(provider, key, Buffer.from(digest, "hex"));
  checkCurrent();
  assessEvidence(body, input.evidence);
  return {
    ...body,
    signature: { v: 1, alg: key.algorithm, pubkeyB64: Buffer.from(key.publicKeyPem).toString("base64"),
      fingerprint: key.keyId, sigB64: signed.toString("base64"), signedTs: Date.parse(body.issuedAt),
      signer: { type: "NOTARY", attestationLevel: key.protection === "hsm" ? "HARDWARE" : "SOFTWARE",
        attestationBasis: key.protectionBasis, notaryFingerprint: key.keyId } }
  };
}
