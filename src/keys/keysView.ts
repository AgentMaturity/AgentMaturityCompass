/**
 * The keys that sign for this workspace, in words, for the page "Keys for signing" (docs/KEY_LIFECYCLE.md). It reads public files
 * only: no key store is opened, and no private key is near. Making a new key or withdrawing one stays in the terminal with the password.
 */
import { loadAMCConfig, verifyAmcConfigSignature } from "../workspace.js";
import { boundProviderKey } from "./keyset.js";
import { getSigningPublicKeyPem, lastKeyChange, listKeys } from "./purposeKeys.js";

type Purpose = ReturnType<typeof listKeys>["purposes"][number]["purpose"];
const SIGNS: Readonly<Record<Purpose, string>> = {
  "ledger-row": "Records", receipt: "Receipts of calls", "artifact-seal": "Case files and other sealed files", "revocation-list": "The list of withdrawn keys",
  "config-signature": "Rules and settings of the workspace", lease: "Passes for agents", session: "Sign-ins"
};
const HOLDERS: Readonly<Record<string, string>> = { file: "This computer" };

export interface SigningKey {
  readonly fingerprint: string;
  readonly signs: readonly string[];
  readonly purposes: readonly string[];
  readonly place: string;
  /** When this key took the place of the one before it. Null for the first key of the workspace. */
  readonly since: string | null;
  /** Keys that this one replaced. Old records still check with them. */
  readonly before: number;
  readonly publicKey: string;
}
export interface SigningKeys {
  readonly keys: readonly SigningKey[];
  /** False when a part of the set is missing or does not fit together. */
  readonly complete: boolean;
  /** up: the signed file of the workspace says that agents cannot reach the keys. */
  readonly wall: "up" | "down" | "unknown";
}

function wall(workspace: string): SigningKeys["wall"] {
  try { return !verifyAmcConfigSignature(workspace).valid ? "unknown" : loadAMCConfig(workspace).security.trustBoundaryMode === "isolated" ? "up" : "down"; }
  catch { return "unknown"; }
}

export function signingKeys(workspace: string): SigningKeys {
  const listed = listKeys(workspace), keys = new Map<string, SigningKey>();
  let missing = false;
  for (const { purpose, provider, historyKeys } of listed.purposes) {
    try {
      const held = boundProviderKey(workspace, purpose), publicKey = held?.publicKeyPem ?? getSigningPublicKeyPem(workspace, purpose);
      const fingerprint = held?.binding.keyId ?? listed.purposes.find(one => one.purpose === purpose)?.keyId;
      if (!fingerprint) { missing = true; continue; }
      const since = lastKeyChange(workspace, purpose), known = keys.get(fingerprint);
      keys.set(fingerprint, { fingerprint, signs: [...known?.signs ?? [], SIGNS[purpose]], purposes: [...known?.purposes ?? [], purpose], place: HOLDERS[provider] ?? `Key service (${provider})`,
        since: known?.since ?? since, before: Math.max(known?.before ?? 0, historyKeys - 1), publicKey });
    } catch { missing = true; }
  }
  return { keys: [...keys.values()], complete: listed.complete && !missing, wall: wall(workspace) };
}
