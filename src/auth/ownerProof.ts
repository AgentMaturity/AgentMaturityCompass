import { unlockVault, vaultStatus } from "../vault/vault.js";
import { checkOwnerCode, factorConfigured, type FactorAccount } from "./ownerFactor.js";
import { signInRule } from "./authApi.js";
import { SECOND_STEP_LOST, secondStepOf } from "./secondStep.js";
import { needsSecondStep, type UserRecord } from "./userSchema.js";

export type AuthenticatorPrompt = () => Promise<string>;

/** Whoever needs a second step in Studio needs it in a terminal too. */
export async function provePasswordOwner(workspace: string, user: UserRecord, read?: AuthenticatorPrompt) {
  if (!needsSecondStep(user, signInRule(workspace))) return undefined;
  if (!vaultStatus(workspace).unlocked) unlockVault(workspace);
  const account: FactorAccount = { kind: "workspace", root: workspace, username: user.username, userId: user.userId };
  const step = secondStepOf(workspace, user);
  if (step === "lost") throw new Error(SECOND_STEP_LOST);
  if (step === "unlinked") throw new Error("Your workspace asks for a second step. Sign in once on the page of AMC and link your phone.");
  if (!factorConfigured(account)) throw new Error("Link an authenticator in Studio first. Start with amc user protect <username>.");
  if (!read) throw new Error("Enter a current authenticator code or use --authenticator-file with a private file.");
  const generation = checkOwnerCode(account, await read());
  if (!generation) throw new Error("Authenticator code refused. Try a new code.");
  return generation;
}
