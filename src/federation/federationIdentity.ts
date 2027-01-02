import { generateKeyPairSync, sign } from "node:crypto";
import { ensureVaultUnlocked } from "../vault/openVault.js";
import { setVaultSecret, getVaultSecret, vaultStatus } from "../vault/vault.js";
import { sha256Hex } from "../utils/hash.js";

const FED_PRIVATE_KEY = "federation/publisher/privateKeyPem";
const FED_PUBLIC_KEY = "federation/publisher/publicKeyPem";

export function ensureFederationPublisherKey(workspace: string): {
  privateKeyPem: string;
  publicKeyPem: string;
  fingerprint: string;
} {
  ensureVaultUnlocked(workspace);
  let privateKeyPem = getVaultSecret(workspace, FED_PRIVATE_KEY);
  let publicKeyPem = getVaultSecret(workspace, FED_PUBLIC_KEY);
  if (!privateKeyPem || !publicKeyPem) {
    const pair = generateKeyPairSync("ed25519");
    privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    setVaultSecret(workspace, FED_PRIVATE_KEY, privateKeyPem);
    setVaultSecret(workspace, FED_PUBLIC_KEY, publicKeyPem);
  }
  return {
    privateKeyPem,
    publicKeyPem,
    fingerprint: sha256Hex(Buffer.from(publicKeyPem, "utf8"))
  };
}

export function signFederationDigest(workspace: string, digestHex: string): string {
  const { privateKeyPem } = ensureFederationPublisherKey(workspace);
  return sign(null, Buffer.from(digestHex, "hex"), privateKeyPem).toString("base64");
}

/** Negative continuation for the exact custom publisher selected by the real ensure call; never creates or unlocks. */
export function captureFederationPublisherIdentity(workspace: string, selected: ReturnType<typeof ensureFederationPublisherKey>): () => void {
  const privateKeyPem = selected.privateKeyPem, publicKeyPem = selected.publicKeyPem, fingerprint = selected.fingerprint;
  const assertCurrent = () => {
    if (!vaultStatus(workspace).unlocked) throw new Error("federation publisher vault is locked; unlock before publication");
    if (sha256Hex(Buffer.from(publicKeyPem, "utf8")) !== fingerprint
      || getVaultSecret(workspace, FED_PRIVATE_KEY) !== privateKeyPem || getVaultSecret(workspace, FED_PUBLIC_KEY) !== publicKeyPem)
      throw new Error("selected federation publisher identity changed before publication");
  };
  assertCurrent(); return assertCurrent;
}
