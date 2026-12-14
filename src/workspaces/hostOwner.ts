import { factorGeneration, type FactorAccount } from "../auth/ownerFactor.js";
import { listAccessibleWorkspaces } from "./hostDb.js";

export type HostPrincipal = { userId: string; username: string; isHostAdmin: boolean };
export type HostProof = { authentication: "federated" | "password" | "totp"; ownerGeneration?: string; parentSession?: import("./hostSessionLink.js").HostSessionLink };

export function ownerAccount(hostDir: string, user: HostPrincipal): FactorAccount {
  return { root: hostDir, kind: "host", username: user.username, userId: user.userId };
}

export function privilegedHostUser(hostDir: string, user: HostPrincipal): boolean {
  return user.isHostAdmin || listAccessibleWorkspaces(hostDir, user.username).some(ws => ws.roles.includes("OWNER"));
}

/** A role elevation never upgrades a password-only session. Replacing the factor retires its signed generation. */
export function currentHostProof(hostDir: string, user: HostPrincipal, generation?: string): boolean {
  try {
    if (generation === undefined) return !privilegedHostUser(hostDir, user);
    return /^[a-f0-9]{32}$/.test(generation) && factorGeneration(ownerAccount(hostDir, user)) === generation;
  } catch { return false; }
}

export function hostProof(ownerGeneration?: string): HostProof {
  return ownerGeneration ? { authentication: "totp", ownerGeneration } : { authentication: "password" };
}
