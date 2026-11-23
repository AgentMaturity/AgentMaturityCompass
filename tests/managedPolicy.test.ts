/**
 * HP-22: the organisation folder's loader, as a state machine (none, active, refused). The folder path and the owner
 * test are replaced (tests/helpers/managedLayer.ts); modes, links, signatures, expiry and JSON checks run for real.
 */
import { sign } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { installLayer, layer, newLayerDir, orgKey, policyBody, removeLayer, writeLayerFile } from "./helpers/managedLayer.js";
import { loadManagedState, managedSigningBytes, signManagedPolicy, verifyManagedEnvelope, parseManagedRoots } from "../src/managed/managedPolicy.js";

afterEach(() => removeLayer());

const refused = (): string => {
  const state = loadManagedState();
  if (state.state !== "refused") throw new Error(`expected refused, got ${state.state}`);
  return state.reason;
};

describe("organisation folder absent or empty", () => {
  it("is none when the folder does not exist and its parent does", () => {
    const dir = newLayerDir();
    rmSync(dir, { recursive: true });
    expect(loadManagedState()).toEqual({ state: "none" });
  });

  it("is none when several folders on the way are missing", () => {
    const dir = newLayerDir();
    rmSync(dir, { recursive: true });
    layer.dir = join(dir, "deeper", "still");
    expect(loadManagedState()).toEqual({ state: "none" });
  });

  it("is refused when a folder on the way cannot be searched (a permission error is never 'no floor')", () => {
    // MUTATION (mutations.log #1): treat every lookup error as ENOENT in folderAbsent and this reads none.
    const dir = newLayerDir();
    const parent = join(dir, "..");
    layer.dir = join(dir, "hidden", "managed");
    mkdirSync(join(dir, "hidden"));
    chmodSync(join(dir, "hidden"), 0o000);
    try {
      expect(refused()).toMatch(/cannot be checked/);
    } finally {
      chmodSync(join(dir, "hidden"), 0o755);
    }
    expect(parent).toContain("amc-hp22-org-");
  });

  it("is none when the root-owned folder holds neither file", () => {
    newLayerDir();
    expect(loadManagedState()).toEqual({ state: "none" });
  });
});

describe("ownership, modes and links", () => {
  it("refuses a group-writable folder", () => {
    const dir = newLayerDir();
    installLayer({ shell: { allowUnconfined: false } });
    chmodSync(dir, 0o775);
    expect(refused()).toMatch(/must be owned by root and not writable/);
  });

  it("refuses a folder or file owned by another user (the owner check)", () => {
    // MUTATION (#2): drop trustedOwner from checkFolder/readRootOwnedFile and this is active.
    installLayer({ shell: { allowUnconfined: false } });
    layer.foreignUid = true;
    expect(refused()).toMatch(/owned by root/);
  });

  it("refuses a world-writable policy file", () => {
    installLayer({ shell: { allowUnconfined: false } });
    chmodSync(join(layer.dir!, "managed-policy.json"), 0o666);
    expect(refused()).toMatch(/managed-policy\.json must be a plain file owned by root/);
  });

  it("refuses a file this process can write through a route mode bits do not show (an ACL)", () => {
    installLayer({ shell: { allowUnconfined: false } });
    layer.writable.add(join(layer.dir!, "managed-roots.json"));
    expect(refused()).toMatch(/managed-roots\.json must be a plain file/);
  });

  it("refuses a policy file that is a symbolic link", () => {
    const dir = newLayerDir();
    installLayer({ shell: { allowUnconfined: false } });
    writeFileSync(join(dir, "..", "elsewhere.json"), "{}");
    rmSync(join(dir, "managed-policy.json"));
    symlinkSync(join(dir, "..", "elsewhere.json"), join(dir, "managed-policy.json"));
    expect(refused()).toMatch(/symbolic link/);
  });

  it("refuses an organisation folder that is itself a symbolic link", () => {
    const dir = newLayerDir();
    const real = join(dir, "..", "real");
    mkdirSync(real, { mode: 0o755 });
    rmSync(dir, { recursive: true });
    symlinkSync(real, dir);
    expect(refused()).toMatch(/not a symbolic link/);
  });
});

describe("pin and policy", () => {
  it("is active with the signers and the envelope digest", () => {
    const key = orgKey();
    installLayer({ tools: { deny: ["web_fetch"] } }, { keys: [key] });
    const state = loadManagedState();
    expect(state.state).toBe("active");
    if (state.state !== "active") return;
    expect(state.policy.policyId).toBe("acme-eng");
    expect(state.signerKeyIds).toEqual([key.keyId]);
    expect(state.envelopeSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses a pin without a policy", () => {
    installLayer({});
    rmSync(join(layer.dir!, "managed-policy.json"));
    expect(refused()).toMatch(/names an organisation policy that is not installed/);
  });

  it("refuses a policy without a pin", () => {
    // MUTATION (#3): return none for 'policy without pin' and this reads none.
    installLayer({});
    rmSync(join(layer.dir!, "managed-roots.json"));
    expect(refused()).toMatch(/key pin .* is missing/);
  });

  it("refuses a policy signed by a key the pin does not name", () => {
    installLayer({}, { keys: [orgKey()], signers: [orgKey()] });
    expect(refused()).toMatch(/0 valid signature\(s\) by pinned keys; 1 required/);
  });

  it("refuses a tampered policy", () => {
    const envelope = installLayer({ tools: { deny: ["web_fetch"] } });
    writeLayerFile("managed-policy.json", { ...envelope, policy: { ...(envelope.policy as object), floor: {} } });
    expect(refused()).toMatch(/does not verify/);
  });

  it("needs the pin's threshold: 2 of 3 holds, 1 of 3 does not", () => {
    // MUTATION (#4): ignore pin.threshold in verifyManagedEnvelope and the 1-of-3 case is active.
    const keys = [orgKey(), orgKey(), orgKey()];
    installLayer({}, { keys, signers: keys.slice(0, 2), threshold: 2 });
    expect(loadManagedState().state).toBe("active");
    installLayer({}, { keys, signers: keys.slice(0, 1), threshold: 2 });
    expect(refused()).toMatch(/1 valid signature\(s\) by pinned keys; 2 required/);
  });

  it("refuses an expired policy, and accepts one without an expiry", () => {
    // MUTATION (#5): flip the expiry comparison and the expired policy is active.
    installLayer({}, { extra: { expiresAt: new Date(Date.now() - 1000).toISOString() } });
    expect(refused()).toMatch(/expired at/);
    installLayer({}, { extra: { expiresAt: new Date(Date.now() + 3_600_000).toISOString() } });
    expect(loadManagedState().state).toBe("active");
  });

  it("accepts an issue time up to five minutes ahead, and refuses one further ahead", () => {
    installLayer({}, { extra: { issuedAt: new Date(Date.now() + 240_000).toISOString() } });
    expect(loadManagedState().state).toBe("active");
    installLayer({}, { extra: { issuedAt: new Date(Date.now() + 400_000).toISOString() } });
    expect(refused()).toMatch(/not valid until/);
  });

  it("refuses an unknown floor section and names a newer version as an update", () => {
    const key = orgKey();
    newLayerDir();
    const unknown = policyBody({ budgets: { daily: { maxCostUsd: 5 } } });
    writeLayerFile("managed-roots.json", { type: "amc.managed-roots", version: 1, roots: [key.keyId], threshold: 1 });
    writeLayerFile("managed-policy.json", { policy: unknown, signatures: [{ keyId: key.keyId, publicKeyPem: key.publicKeyPem,
      signature: sign(null, managedSigningBytes(unknown as never), key.privateKeyPem).toString("base64") }] });
    expect(refused()).toMatch(/floor Unrecognized key: "budgets"/);
    writeLayerFile("managed-roots.json", { type: "amc.managed-roots", version: 1, roots: [key.keyId], threshold: 1 });
    writeLayerFile("managed-policy.json", { policy: { ...policyBody({}), version: 2 }, signatures: [{ keyId: key.keyId, publicKeyPem: key.publicKeyPem, signature: Buffer.alloc(64).toString("base64") }] });
    expect(refused()).toMatch(/older than the organisation policy \(version 2\); update AMC/);
  });

  it("refuses repeated JSON keys, __proto__ and malformed JSON", () => {
    installLayer({});
    writeLayerFile("managed-roots.json", '{"type":"amc.managed-roots","version":1,"version":1,"roots":[],"threshold":1}');
    expect(refused()).toMatch(/duplicate|repeated/i);
    writeLayerFile("managed-roots.json", '{"__proto__":{},"type":"amc.managed-roots"}');
    expect(refused()).toMatch(/__proto__/);
    writeLayerFile("managed-roots.json", "{not json");
    expect(refused()).toMatch(/managed-roots\.json/);
  });
});

describe("signing and rotation", () => {
  it("signs with two keys during a rotation; either pin verifies it", () => {
    const [oldKey, newKey] = [orgKey(), orgKey()];
    const policy = policyBody({ shell: { allowUnconfined: false } });
    const both = signManagedPolicy(policy, newKey.privateKeyPem, signManagedPolicy(policy, oldKey.privateKeyPem));
    expect(both.signatures.map(row => row.keyId)).toEqual([oldKey.keyId, newKey.keyId]);
    const now = new Date();
    expect(verifyManagedEnvelope(both, parseManagedRoots({ type: "amc.managed-roots", version: 1, roots: [oldKey.keyId], threshold: 1 }), now).signerKeyIds).toEqual([oldKey.keyId]);
    expect(verifyManagedEnvelope(both, parseManagedRoots({ type: "amc.managed-roots", version: 1, roots: [newKey.keyId], threshold: 1 }), now).signerKeyIds).toEqual([newKey.keyId]);
    expect(() => signManagedPolicy(policyBody({}), newKey.privateKeyPem, both)).toThrow(/different policy/);
  });

  it("refuses a non-Ed25519 organisation key", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    expect(() => signManagedPolicy(policyBody({}), ec)).toThrow(/Ed25519/);
  });
});
