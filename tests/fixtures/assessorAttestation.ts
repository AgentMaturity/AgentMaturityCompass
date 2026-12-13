import { awsKmsProvider } from "../../src/keys/providers/awsKms.js";
import { signingKeyId } from "../../src/keys/algorithmPolicy.js";
import { builtInDistrust } from "../../src/trust/builtInDistrust.js";
import { signTrustList, verifySignedTrustList, type TrustList } from "../../src/trust/trustList.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import type { AssessorRegistryV1, AssessorVerificationInputs, ScopedAttestationBody } from "../../src/attest/assessorRegistry.js";
import type { ClaimKind } from "../../src/claims/eligibility/types.js";
import type { KeyRef } from "../../src/keys/provider.js";
import { AWS_ARN, awsFake, fakeKey, publicPem } from "../keys/providerFakes.js";

/** TEST ONLY — synthetic evidence and an in-process KMS emulator, not a real attestation. */
export function assessorFixture(claimKind: ClaimKind = "observed", kind: "p256" | "ed25519" = "p256") {
  const issuer = fakeKey(kind), root = fakeKey("ed25519");
  const publicKeyPem = publicPem(issuer), keyId = signingKeyId(publicKeyPem)!;
  const rootKeyId = signingKeyId(publicPem(root))!;
  const rootPem = root.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const ref = { provider: "aws-kms", id: AWS_ARN("test-only-assessor") } satisfies KeyRef;
  const emulated = awsFake({ [ref.id]: issuer });
  const signer = { provider: awsKmsProvider(emulated.call), ref };
  const time = { now: new Date("2026-06-10T00:00:00Z") };
  const scope = {
    tenantId: "test-only-tenant", workspaceId: "test-only-workspace", subjectId: "test-only-agent",
    snapshotDigest: sha256Hex("TEST ONLY snapshot"),
    deployment: { deploymentId: "test-only-deployment", deploymentDigest: sha256Hex("TEST ONLY deployment") },
    profile: { id: "test-only-profile", version: "1" },
    window: { start: "2026-06-01T00:00:00Z", end: "2026-06-09T00:00:00Z" },
    exclusions: []
  };
  const evidence = new Map<string, Buffer>();
  function store(value: unknown) {
    const bytes = Buffer.from(canonicalize(value)), digest = sha256Hex(bytes);
    evidence.set(digest, bytes);
    return digest;
  }
  const receipt = {
    schema: "amc.action-receipt/v1", executionId: "test-only-execution", workspaceId: scope.workspaceId, agentId: scope.subjectId,
    seq: 3, state: "completed", previousState: "started", reasonCode: "TEST ONLY", effect: "applied", evidenceComplete: true,
    authorizationDigest: null, intentDigest: null, idempotencyKey: null, resolution: null, outcomeDigest: null,
    externalRef: null, at: "2026-06-08T00:00:00Z", prevReceiptDigest: null
  };
  const refDigest = store(receipt);
  const control = {
    type: "amc.control-result", version: 1, controlId: "test-only-control", controlVersion: "1", evaluatedAt: "2026-06-09T00:00:00Z",
    dimensions: { result: "pass", applicability: { state: "applicable" }, evidence: "sufficient", enforcement: { state: "observed" }, review: "approved" },
    claimKind, evidenceRefs: [refDigest], exceptions: []
  };
  const body: ScopedAttestationBody = {
    ...scope, type: "amc.scoped-attestation", version: 2, sequence: 1,
    issuerKeyId: keyId, controlResultsDigest: store([control]), issuedAt: time.now.toISOString(), expiresAt: "2026-07-01T00:00:00Z"
  };
  const assessorId = "test-only-independent-assessor";
  const list: TrustList = {
    type: "amc.trust-list", version: 1, listId: "test-only-assessors", sequence: 1,
    issuedAt: "2026-06-01T00:00:00Z", expiresAt: "2026-10-01T00:00:00Z", distrust: [],
    entries: [{ keyId, publicKeyPem, algorithm: kind === "p256" ? "ecdsa-p256-sha256" : "ed25519", purposes: ["independent-attestation"],
      subject: assessorId, validFrom: "2026-06-01T00:00:00Z", validTo: "2026-09-01T00:00:00Z", source: "operator" }]
  };
  const registry: AssessorRegistryV1 = {
    type: "amc.assessor-registry", version: 1, trustListId: list.listId, issuedAt: "2026-06-09T00:00:00Z", expiresAt: "2026-10-01T00:00:00Z",
    blockedAttestations: {},
    assessors: [{ type: "amc.assessor", version: 1, assessorId, keyId, organizationId: "test-only-assessor-organization",
      status: "active", validFrom: "2026-06-01T00:00:00Z", expiresAt: "2026-08-01T00:00:00Z",
      grants: [{ tenantId: scope.tenantId, workspaceId: scope.workspaceId, subjectId: scope.subjectId, profile: scope.profile,
        subjectOrganizationId: "test-only-subject-owner", evidenceProducerOrganizationId: "test-only-evidence-producer", workspaceKeyIds: [] }] }]
  };
  const signedList = () => signTrustList(list, rootPem);
  const input: AssessorVerificationInputs = {
    expectedScope: scope, minimumSequence: 1, evidence,
    readAuthority: () => {
      const held = verifySignedTrustList(signedList(), { pinnedRootKeyIds: [rootKeyId], now: time.now });
      return { registry, trust: { mode: "pinned", asOf: time.now, lists: [held], explicitPins: [],
        allowUnanchored: false, allowUnpinned: false, distrust: [...builtInDistrust(), ...held.distrust] } };
    }
  };
  return { body, control, receipt, evidence, refDigest, store, input, signer, emulated, time, list, registry, rootKeyId, signedList };
}
