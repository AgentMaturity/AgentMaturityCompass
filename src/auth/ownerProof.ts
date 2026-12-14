import { unlockVault, vaultStatus } from "../vault/vault.js";
import { checkOwnerCode, factorConfigured, type FactorAccount } from "./ownerFactor.js";
import type { UserRecord } from "./userSchema.js";

export type AuthenticatorPrompt = () => Promise<string>;

/** Interactive and non-interactive owner passwords require the same proof as Studio. */
export async function provePasswordOwner(workspace: string, user: UserRecord, read?: AuthenticatorPrompt) {
  if (!user.roles.includes("OWNER")) return undefined;
  if (!vaultStatus(workspace).unlocked) unlockVault(workspace);
  const account: FactorAccount = { kind: "workspace", root: workspace, username: user.username, userId: user.userId };
  if (!factorConfigured(account)) throw new Error("Link an authenticator in Studio first. Start with amc user protect <username>.");
  if (!read) throw new Error("Enter a current authenticator code or use --authenticator-file with a private file.");
  const generation = checkOwnerCode(account, await read());
  if (!generation) throw new Error("Authenticator code refused. Try a new code.");
  return generation;
}
