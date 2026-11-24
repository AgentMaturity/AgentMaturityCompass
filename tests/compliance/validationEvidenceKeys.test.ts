import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureValidationEvidenceKeys, validationEvidenceKeySchema } from "../../src/compliance/validationEvidenceKeys.js";
import { signingKeyId } from "../../src/keys/algorithmPolicy.js";
import { keyRevocationLocation } from "../../src/keys/keyRevocations.js";
import { encodeSignedRevocationList, nextRevocationList, readAnchoredRevocationList, revocationListSha256, signRevocationList } from "../../src/keys/revocationList.js";
import { getSigningKey, getSigningPublicKeyPem } from "../../src/keys/signingKeys.js";
import { admitKey } from "../../src/trust/admission.js";
import { initWorkspace } from "../../src/workspace.js";
import { operatorTrustHome } from "../helpers/trustContext.js";
import { context, distrustEntry, listEntry, testKey, trustList } from "../trust/trustFixtures.js";

let root: string;
let workspace: string;
let home: string;
const extraHomes: string[] = [];
const ledger = "ledger-row" as const;
const config = "config-signature" as const;
const artifact = "artifact-seal" as const;
const publicKey = (purpose: typeof ledger | typeof config | typeof artifact) => getSigningPublicKeyPem(workspace, purpose);
const key = (purpose: Parameters<typeof publicKey>[0]) => {
  const publicKeyPem = publicKey(purpose);
  return { publicKeyPem, keyId: signingKeyId(publicKeyPem)!, privateKeyPem: "" };
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-validation-authority-"));
  workspace = join(root, "workspace");
  home = join(root, "home");
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of [root, ...extraHomes.splice(0)]) rmSync(path, { recursive: true, force: true });
});

describe("validation evidence key admission", () => {
  it("records the exact workspace key fingerprints and the machine-only anchor", () => {
    const authority = captureValidationEvidenceKeys(workspace);
    expect(authority.evidenceKeys).toEqual([ledger, config, artifact].map(purpose => ({
      purpose, fingerprint: key(purpose).keyId, anchor: "machine-key-record", trustListCheck: "not-configured",
      trustListId: null, refusal: null
    })));
    expect(authority.evidenceKeys.map(value => validationEvidenceKeySchema.parse(value))).toEqual(authority.evidenceKeys);
    expect(admitKey({ publicKeyPem: authority.publicKey(ledger), purpose: ledger, signature: "session", context: authority.ledgerTrust }).status).toBe("admitted");
  });

  it("uses a verified operator trust list as the independent ledger anchor and records its ID", () => {
    const trustHome = operatorTrustHome([{ publicKeyPem: publicKey(ledger), purposes: [ledger] }]);
    extraHomes.push(trustHome);
    vi.stubEnv("AMC_HOME", trustHome);
    const authority = captureValidationEvidenceKeys(workspace);
    expect(authority.publicKey(ledger)).toBe(publicKey(ledger));
    expect(authority.evidenceKeys[0]).toMatchObject({
      purpose: ledger, fingerprint: key(ledger).keyId, anchor: "trust-list", trustListCheck: "admitted", trustListId: "test-operator"
    });
    expect(authority.evidenceKeys[1]).toMatchObject({ purpose: config, anchor: "none", trustListCheck: "not-listed" });
    expect(() => authority.publicKey(config)).toThrow(/committed/);
  });

  it("requires an independent pin when the machine has no ledger key record", () => {
    vi.stubEnv("AMC_HOME", join(root, "new-machine"));
    const unpinned = captureValidationEvidenceKeys(workspace);
    expect(() => unpinned.publicKey(ledger)).toThrow(/independent pin/);
    expect(() => unpinned.ledgerTrust).toThrow(/independent pin/);
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", key(ledger).keyId);
    const pinned = captureValidationEvidenceKeys(workspace);
    expect(pinned.evidenceKeys[0]).toMatchObject({ purpose: ledger, anchor: "independent-pin", trustListCheck: "not-configured" });
    expect(pinned.publicKey(ledger)).toBe(publicKey(ledger));
  });

  it("does not replace a mismatched monitor pin with the machine key", () => {
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", testKey().keyId);
    const authority = captureValidationEvidenceKeys(workspace);
    expect(() => authority.publicKey(ledger)).toThrow(/does not match/);
  });

  it("keeps a caller's workspace self-check keys out of the session verifier pins", () => {
    const authority = captureValidationEvidenceKeys(workspace, context({ mode: "workspace-self", explicitPins: [
      { keyId: key(config).keyId, purposes: [config], origin: "workspace-self" }
    ] }));
    expect(authority.evidenceKeys[1]).toMatchObject({ anchor: "machine-key-record" });
    expect(authority.ledgerTrust.explicitPins).toEqual([
      { keyId: key(ledger).keyId, purposes: [ledger], origin: "validation-machine-key-record" }
    ]);
  });

  it("refuses a trust-list revocation even with an explicit pin and another admitting list", () => {
    const target = key(ledger);
    const listed = listEntry(target, { purposes: [ledger] });
    const current = context({
      explicitPins: [{ keyId: target.keyId, purposes: [ledger], origin: "test" }],
      lists: [trustList([listed]), trustList([{ ...listed, revokedAt: "2026-09-01T00:00:00.000Z",
        revocationReason: "cessation" }], { listId: "withdrawn" })]
    });
    const authority = captureValidationEvidenceKeys(workspace, current);
    expect(authority.evidenceKeys[0]).toMatchObject({ purpose: ledger, anchor: "none", trustListCheck: "revoked", trustListId: "withdrawn" });
    expect(() => authority.publicKey(ledger)).toThrow(/revoked/);
  });

  it("records distrust from a signed operator trust list with the list ID", () => {
    const trustHome = operatorTrustHome([{ publicKeyPem: publicKey(ledger), purposes: [ledger] }], [distrustEntry(key(ledger).keyId)]);
    extraHomes.push(trustHome);
    vi.stubEnv("AMC_HOME", trustHome);
    const authority = captureValidationEvidenceKeys(workspace);
    expect(authority.evidenceKeys[0]).toMatchObject({
      purpose: ledger, anchor: "none", trustListCheck: "distrusted", trustListId: "test-operator"
    });
    expect(() => authority.publicKey(ledger)).toThrow(/distrusted/);
  });

  it("refuses operator distrust and current workspace revocations for artifact keys", () => {
    const authority = captureValidationEvidenceKeys(workspace, context({ distrust: [distrustEntry(key(config).keyId)] }));
    expect(() => authority.publicKey(config)).toThrow(/distrusted/);
    expect(authority.publicKey(ledger)).toBe(publicKey(ledger));

    const location = keyRevocationLocation(workspace);
    const previous = readAnchoredRevocationList(location)!;
    const next = nextRevocationList(location.listId, { sequence: previous.list.sequence, sha256: revocationListSha256(previous.list) }, [{
      kind: "key", id: key(artifact).keyId, reason: "key-compromise: test", revokedAt: new Date().toISOString()
    }], 0);
    writeFileSync(join(workspace, `${location.rel}.pending`),
      encodeSignedRevocationList(signRevocationList(next, getSigningKey(workspace, "revocation-list"))));
    expect(() => captureValidationEvidenceKeys(workspace).publicKey(artifact)).toThrow(/revoked/);
  });

  it("records unavailable trust and admits no key if the configured list cannot be verified", () => {
    mkdirSync(join(home, "trust"), { recursive: true });
    writeFileSync(join(home, "trust", "amc-trust-list.json"), "not a valid signed list");
    const authority = captureValidationEvidenceKeys(workspace);
    expect(authority.trust).toBeNull();
    expect(authority.evidenceKeys.map(row => row.trustListCheck)).toEqual(["unavailable", "unavailable", "unavailable"]);
    expect(() => authority.publicKey(config)).toThrow(/trust/);
  });
});
