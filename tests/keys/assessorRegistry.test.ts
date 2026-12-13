import { afterEach, describe, expect, test, vi } from "vitest";
import { verifyArtifact } from "../../packages/verifier/src/index.js";
import {
  assessorAttestationDigest, issueAssessorAttestation, verifyAssessorAttestation
} from "../../src/attest/assessorRegistry.js";
import { awsKmsProvider } from "../../src/keys/providers/awsKms.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { assessorFixture } from "../fixtures/assessorAttestation.js";
import { awsFake, fakeKey, publicPem } from "./providerFakes.js";

afterEach(() => vi.unstubAllEnvs());

describe("G15b assessor registry (TEST ONLY; no real attestations)", () => {
  test.each(["p256", "ed25519"] as const)("issues a scoped v2 record with a pinned %s provider key", async algorithm => {
    const f = assessorFixture("observed", algorithm);
    const record = await issueAssessorAttestation(f.body, f.input, f.signer);
    expect(verifyAssessorAttestation(record, f.input)).toEqual({
      assessorId: f.registry.assessors[0]!.assessorId, finding: "pass", validAsOf: "2026-06-09T00:00:00.000Z"
    });
    expect(f.emulated.requests.map(request => request.operation)).toEqual(["GetPublicKey", "DescribeKey", "Sign"]);
    const portable = verifyArtifact(Buffer.from(canonicalize(record)), {
      trustLists: [f.signedList()], trustRoots: [f.rootKeyId], asOf: f.time.now, evidence: f.evidence,
      expectScope: { tenant: record.tenantId, subject: record.subjectId, deployment: record.deployment.deploymentId, profile: record.profile.id }
    });
    for (const status of [portable.integrity, portable.issuerAdmission, portable.scope, portable.freshness, portable.completeness, portable.satisfaction]) {
      expect(status.status).toBe("pass");
    }
  });

  test.each([
    ["revoked assessor", /assessor is revoked/, (f: Fixture) => { f.registry.assessors[0]!.status = "revoked"; }],
    ["suspended assessor", /assessor is suspended/, (f: Fixture) => { f.registry.assessors[0]!.status = "suspended"; }],
    ["expired assessor", /assessor term refused/, (f: Fixture) => { f.registry.assessors[0]!.expiresAt = f.body.issuedAt; }],
    ["unregistered assessor", /not pinned/, (f: Fixture) => { f.registry.assessors = []; }],
    ["unpinned assessor key", /no dedicated issuer pin/, (f: Fixture) => { f.list.entries = []; }],
    ["workspace-purpose pin", /no dedicated issuer pin/, (f: Fixture) => { f.list.entries[0]!.purposes = ["artifact-seal"]; }],
    ["revoked issuer key", /issuer key is revoked/, (f: Fixture) => {
      Object.assign(f.list.entries[0]!, { revokedAt: f.body.issuedAt, revocationReason: "cessation" });
    }],
    ["distrusted issuer key", /distrusted/, (f: Fixture) => { f.list.distrust.push({
      keyId: f.body.issuerKeyId, distrustedFrom: null, reason: "exposed-in-public-history", source: "TEST ONLY", note: "TEST ONLY"
    }); }],
    ["subject-owned assessor", /self-issuance/, (f: Fixture) => {
      const record = f.registry.assessors[0]!;
      record.grants[0]!.subjectOrganizationId = record.organizationId;
    }],
    ["producer-owned assessor", /self-issuance/, (f: Fixture) => {
      const record = f.registry.assessors[0]!;
      record.grants[0]!.evidenceProducerOrganizationId = record.organizationId;
    }],
    ["workspace key", /self-issuance/, (f: Fixture) => { f.registry.assessors[0]!.grants[0]!.workspaceKeyIds.push(f.body.issuerKeyId); }],
    ["stale registry", /current pinned assessor registry unavailable/, (f: Fixture) => { f.registry.expiresAt = f.body.issuedAt; }],
    ["revoked attestation", /attestation is revoked/, (f: Fixture) => { f.registry.blockedAttestations[assessorAttestationDigest(f.body)] = "revoked"; }],
    ["suspended attestation", /attestation is suspended/, (f: Fixture) => { f.registry.blockedAttestations[assessorAttestationDigest(f.body)] = "suspended"; }],
    ["expired attestation", /attestation expired/, (f: Fixture) => { f.time.now = new Date(f.body.expiresAt); }],
    ["superseded attestation", /sequence refused/, (f: Fixture) => { f.input.minimumSequence = 2; }]
  ] as const)("refuses issuance and verification for %s", async (_name, reason, change) => {
    const f = assessorFixture();
    const record = await issueAssessorAttestation(f.body, f.input, f.signer);
    f.emulated.requests.length = 0;
    change(f);
    expect(() => verifyAssessorAttestation(record, f.input)).toThrow(reason);
    await expect(issueAssessorAttestation(f.body, f.input, f.signer)).rejects.toThrow(reason);
    expect(f.emulated.requests).toHaveLength(0);
  });

  test("independent authority cannot be replaced by an explicit-key pin or workspace-self trust", async () => {
    const f = assessorFixture();
    const record = await issueAssessorAttestation(f.body, f.input, f.signer);
    const authority = f.input.readAuthority();
    authority.trust = { ...authority.trust, lists: [], allowUnpinned: true,
      explicitPins: [{ keyId: f.body.issuerKeyId, origin: "TEST ONLY", purposes: ["independent-attestation"] }] };
    f.input.readAuthority = () => authority;
    expect(() => verifyAssessorAttestation(record, f.input)).toThrow(/no dedicated issuer pin/);
    authority.trust = { ...authority.trust, mode: "workspace-self" };
    expect(() => verifyAssessorAttestation(record, f.input)).toThrow(/current pinned assessor registry unavailable/);
  });

  test("binds the complete expected scope, the findings digest, the cited bytes, and the pinned public key", async () => {
    const f = assessorFixture();
    const record = await issueAssessorAttestation(f.body, f.input, f.signer);
    const alteredProfile = { ...record.profile, version: "2" };
    expect(() => verifyAssessorAttestation({ ...record, profile: alteredProfile }, f.input)).toThrow(/scope mismatch/);
    const window = { ...record.window, start: "2026-06-02T00:00:00Z" };
    expect(() => verifyAssessorAttestation({ ...record, window }, { ...f.input, expectedScope: { ...f.input.expectedScope, window } }))
      .toThrow(/signature does not match/);
    expect(() => verifyAssessorAttestation({ ...record, controlResultsDigest: sha256Hex("altered") }, f.input)).toThrow(/signature does not match/);
    expect(() => verifyAssessorAttestation({ ...record, signature: { ...record.signature,
      pubkeyB64: Buffer.from(publicPem(fakeKey("p256"))).toString("base64") } }, f.input)).toThrow(/signature does not match/);
    f.evidence.set(f.refDigest, Buffer.from("altered receipt"));
    expect(() => verifyAssessorAttestation(record, f.input)).toThrow(/missing or altered attestation evidence/);
    await expect(issueAssessorAttestation(f.body, f.input, f.signer)).rejects.toThrow(/missing or altered attestation evidence/);
  });

  test("refuses correctly hashed evidence from another workspace", async () => {
    const f = assessorFixture();
    const ref = f.store({ ...f.receipt, workspaceId: "other-workspace" });
    f.body.controlResultsDigest = f.store([{ ...f.control, evidenceRefs: [ref] }]);
    await expect(issueAssessorAttestation(f.body, f.input, f.signer)).rejects.toThrow(/outside attestation scope/);
    expect(f.emulated.requests).toHaveLength(0);
  });

  test.each([["self_reported", "not_evaluated"], ["synthetic_example", "fail"]] as const)(
    "does not promote %s findings", async (kind, finding) => {
      const f = assessorFixture(kind);
      expect(verifyAssessorAttestation(await issueAssessorAttestation(f.body, f.input, f.signer), f.input).finding).toBe(finding);
    }
  );

  test("no-sign, missing signer and file signer refuse before provider operations; outage never falls back", async () => {
    const f = assessorFixture();
    vi.stubEnv("AMC_NO_SIGN", "1");
    await expect(issueAssessorAttestation(f.body, f.input, f.signer)).rejects.toThrow(/no-sign mode/);
    vi.unstubAllEnvs();
    await expect(issueAssessorAttestation(f.body, f.input)).rejects.toThrow(/explicit external assessor signer/);
    const fileSigner = { provider: { ...f.signer.provider, id: "file" as const }, ref: { provider: "file" as const, id: "artifact-seal" } };
    await expect(issueAssessorAttestation(f.body, f.input, fileSigner)).rejects.toThrow(/explicit external assessor signer/);
    expect(f.emulated.requests).toHaveLength(0);
    const provider = { ...f.signer.provider, sign: vi.fn(async () => { throw new Error("offline"); }) };
    await expect(issueAssessorAttestation(f.body, f.input, { ...f.signer, provider })).rejects.toThrow(/KEY_PROVIDER_UNAVAILABLE/);
    expect(provider.sign).toHaveBeenCalledOnce();
    expect(f.emulated.requests.map(request => request.operation)).toEqual(["GetPublicKey", "DescribeKey"]);
  });

  test("refuses a provider that describes a different key without using Sign", async () => {
    const f = assessorFixture();
    const wrong = awsFake({ [f.signer.ref.id]: fakeKey("p256") });
    await expect(issueAssessorAttestation(f.body, f.input, { ...f.signer, provider: awsKmsProvider(wrong.call) }))
      .rejects.toThrow(/does not match the pinned assessor issuer/);
    expect(wrong.requests.map(request => request.operation)).toEqual(["GetPublicKey", "DescribeKey"]);
  });

  test.each(["describe", "sign"] as const)("revocation during provider %s never releases a record", async phase => {
    const f = assessorFixture();
    const provider = awsKmsProvider(async (operation, input, region) => {
      const response = await f.emulated.call(operation, input, region);
      if (operation === (phase === "describe" ? "DescribeKey" : "Sign")) f.registry.assessors[0]!.status = "revoked";
      return response;
    });
    await expect(issueAssessorAttestation(f.body, f.input, { ...f.signer, provider })).rejects.toThrow(/assessor is revoked/);
    expect(f.emulated.requests.some(request => request.operation === "Sign")).toBe(phase === "sign");
  });
});

type Fixture = ReturnType<typeof assessorFixture>;
