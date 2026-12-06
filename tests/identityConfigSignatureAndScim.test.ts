/**
 * identityConfig.ts in-process: each reason the identity signature check gives, the verified read, vault secret
 * refs, and the SCIM token index (including a corrupt index). Synthetic host vault under os.tmpdir().
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canonicalIdentityConfigJson, createScimToken, initIdentityConfig, listScimTokenIds, loadIdentityConfig,
  readVerifiedIdentityConfig, resolveIdentitySecretRef, saveIdentityConfig, validateScimBearerToken,
  verifyIdentityConfigSignature
} from "../src/identity/identityConfig.js";
import { lockHostVault, setHostVaultSecret } from "../src/identity/hostVault.js";
import { canonicalize } from "../src/utils/json.js";

let hostDir = "";
beforeEach(() => {
  vi.stubEnv("AMC_HOST_VAULT_PASSPHRASE", "identity-config-test-passphrase");
  hostDir = mkdtempSync(join(tmpdir(), "amc-identity-config-"));
});
afterEach(() => {
  try { lockHostVault(hostDir); } catch { /* vault may not exist */ }
  rmSync(hostDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const sigPath = () => join(hostDir, "identity", "identity.yaml.sig");
const yamlPath = () => join(hostDir, "identity", "identity.yaml");

describe("identity config signature", () => {
  it("names a missing config and a missing signature", () => {
    expect(verifyIdentityConfigSignature(hostDir)).toMatchObject({ valid: false, signatureExists: false, reason: "identity config missing" });
    expect(readVerifiedIdentityConfig(hostDir)).toBeNull();
    initIdentityConfig(hostDir);
    rmSync(sigPath());
    expect(verifyIdentityConfigSignature(hostDir)).toMatchObject({ valid: false, signatureExists: false, reason: "identity signature missing" });
  });

  it("verifies a saved config, also when the vault already exists, and reads it back canonically", () => {
    initIdentityConfig(hostDir);
    const again = initIdentityConfig(hostDir);
    expect(again.sigPath).toBe(sigPath());
    expect(verifyIdentityConfigSignature(hostDir)).toMatchObject({ valid: true, signatureExists: true, reason: null });
    const verified = readVerifiedIdentityConfig(hostDir);
    expect(verified).toEqual(loadIdentityConfig(hostDir));
    expect(canonicalIdentityConfigJson(hostDir)).toBe(canonicalize(verified));
  });

  it("saves into a host dir with no vault yet, creating it and signing", () => {
    const config = loadIdentityConfig(hostDir);
    const saved = saveIdentityConfig(hostDir, config);
    expect(saved.path).toBe(yamlPath());
    expect(verifyIdentityConfigSignature(hostDir).valid).toBe(true);
  });

  it("gives the reason for a bad envelope, a changed config, a different key, a bad signature and unreadable JSON", () => {
    initIdentityConfig(hostDir);
    const envelope = JSON.parse(readFileSync(sigPath(), "utf8")) as Record<string, unknown>;
    const write = (value: unknown) => writeFileSync(sigPath(), typeof value === "string" ? value : JSON.stringify(value));

    write({ ...envelope, v: 2 });
    expect(verifyIdentityConfigSignature(hostDir)).toMatchObject({ valid: false, signatureExists: true, reason: "invalid signature envelope" });
    write(envelope);
    expect(verifyIdentityConfigSignature(hostDir, Buffer.from("other bytes"))).toMatchObject({ valid: false, reason: "digest mismatch" });
    write({ ...envelope, pubkeyFingerprint: "0".repeat(64) });
    expect(verifyIdentityConfigSignature(hostDir)).toMatchObject({ valid: false, reason: "auditor public key fingerprint mismatch" });
    write({ ...envelope, signature: Buffer.alloc(64).toString("base64url") });
    expect(verifyIdentityConfigSignature(hostDir)).toMatchObject({ valid: false, signatureExists: true, reason: "signature verification failed" });
    expect(readVerifiedIdentityConfig(hostDir)).toBeNull();
    write("{not json");
    const broken = verifyIdentityConfigSignature(hostDir);
    expect(broken).toMatchObject({ valid: false, signatureExists: true });
    expect(broken.reason).toMatch(/SyntaxError/);
  });
});

describe("identity secret refs", () => {
  it("refuses a non-vault ref and a vault ref with no secret, and returns a stored secret", () => {
    initIdentityConfig(hostDir);
    expect(() => resolveIdentitySecretRef(hostDir, "env:SECRET")).toThrow("Unsupported secret ref: env:SECRET");
    expect(() => resolveIdentitySecretRef(hostDir, "vault:oidc/missing")).toThrow("Missing secret for ref vault:oidc/missing");
    setHostVaultSecret(hostDir, "oidc/client", "synthetic-client-secret");
    expect(resolveIdentitySecretRef(hostDir, "vault:oidc/client")).toBe("synthetic-client-secret");
  });
});

describe("SCIM token index", () => {
  it("lists nothing and validates nothing before any token, and refuses short tokens", () => {
    initIdentityConfig(hostDir);
    expect(listScimTokenIds(hostDir)).toEqual([]);
    expect(validateScimBearerToken(hostDir, "long-enough-token")).toEqual({ ok: false, tokenId: null });
    expect(validateScimBearerToken(hostDir, "short")).toEqual({ ok: false, tokenId: null });
    expect(validateScimBearerToken(hostDir, "")).toEqual({ ok: false, tokenId: null });
  });

  it("refuses empty and unsafe token ids", () => {
    initIdentityConfig(hostDir);
    expect(() => createScimToken(hostDir, "   ")).toThrow("token id is required");
    expect(() => createScimToken(hostDir, "__proto__")).toThrow("token id contains unsafe key name");
  });

  it("adds tokens to the index in sorted order, validates them, and rejects an unknown token", () => {
    initIdentityConfig(hostDir);
    const b = createScimToken(hostDir, " beta ");
    const a = createScimToken(hostDir, "alpha");
    expect(b.tokenId).toBe("beta");
    expect(listScimTokenIds(hostDir)).toEqual(["alpha", "beta"]);
    expect(validateScimBearerToken(hostDir, a.token)).toEqual({ ok: true, tokenId: "alpha" });
    expect(validateScimBearerToken(hostDir, b.token)).toEqual({ ok: true, tokenId: "beta" });
    expect(validateScimBearerToken(hostDir, "not-an-issued-token")).toEqual({ ok: false, tokenId: null });
  });

  it("treats a corrupt index as empty and drops unsafe or non-string entries", () => {
    initIdentityConfig(hostDir);
    setHostVaultSecret(hostDir, "scim/tokens/_index", "{not json");
    expect(listScimTokenIds(hostDir)).toEqual([]);
    setHostVaultSecret(hostDir, "scim/tokens/_index", JSON.stringify(["array"]));
    expect(listScimTokenIds(hostDir)).toEqual([]);
    setHostVaultSecret(hostDir, "scim/tokens/_index", "null");
    expect(listScimTokenIds(hostDir)).toEqual([]);
    setHostVaultSecret(hostDir, "scim/tokens/_index", '{"constructor":"h1","ok":"h2","num":3,"empty":""}');
    expect(listScimTokenIds(hostDir)).toEqual(["ok"]);
    const created = createScimToken(hostDir, "next");
    expect(listScimTokenIds(hostDir)).toEqual(["next", "ok"]);
    expect(validateScimBearerToken(hostDir, created.token).tokenId).toBe("next");
  });
});
