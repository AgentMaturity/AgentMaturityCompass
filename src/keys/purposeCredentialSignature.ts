import { getPurposeKeyHistory } from "./signingKeys.js";
import { signingKeyId, verifyWithKey } from "./algorithmPolicy.js";
import { keysetDeclared } from "./keyset.js";
import { assertKeyNotRevoked } from "./keyRevocations.js";
import { builtInDistrust } from "../trust/builtInDistrust.js";
import { distrustAt } from "../trust/admissionRule.js";
import type { LocalPurpose } from "../vault/vaultPayload.js";

function admittedKeys(workspace: string, purpose: LocalPurpose, keys: readonly string[]): boolean {
  const required = keysetDeclared(workspace), now = Date.now(), distrust = builtInDistrust();
  return keys.length > 0 && keys.every(keyId => {
    assertKeyNotRevoked(workspace, required, keyId, purpose);
    return distrustAt(distrust, keyId, now) === undefined;
  });
}

/** Preserve every matching signer of unlabelled bytes. A refused ECDSA match cannot move to another. */
export function currentCredentialSigners(workspace: string, purpose: LocalPurpose, payload: Uint8Array, signature: Uint8Array): string[] {
  try {
    const signers: string[] = [];
    for (const pem of getPurposeKeyHistory(workspace, purpose)) {
      if (!verifyWithKey(payload, pem, signature)) continue;
      const id = signingKeyId(pem);
      if (id === null) return [];
      signers.push(id);
    }
    return admittedKeys(workspace, purpose, signers) ? signers.sort() : [];
  } catch { return []; }
}

/** Revalidate all original signers of a previously verified credential without forwarding the credential. */
export function credentialSignersStillCurrent(workspace: string, purpose: LocalPurpose, ids: readonly string[]): boolean {
  try {
    const history = new Set(getPurposeKeyHistory(workspace, purpose).map(key => signingKeyId(key)));
    return ids.every(id => history.has(id)) && admittedKeys(workspace, purpose, ids);
  } catch { return false; }
}

/** Internal current-credential rule. Each trusted caller supplies its literal purpose, never request data. */
export function verifyCurrentPurposeCredentialSignature(workspace: string, purpose: LocalPurpose, payloadBytes: Uint8Array, signature: Uint8Array): boolean {
  return currentCredentialSigners(workspace, purpose, payloadBytes, signature).length > 0;
}
