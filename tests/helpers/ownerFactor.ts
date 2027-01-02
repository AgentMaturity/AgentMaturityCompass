import { initHostVault, hostVaultExists } from "../../src/identity/hostVault.js";
import { listHostUsers } from "../../src/workspaces/hostDb.js";
import { privilegedHostUser } from "../../src/workspaces/hostOwner.js";
import { unlockVault, vaultStatus } from "../../src/vault/vault.js";
import { listVerifiedUsers } from "../../src/auth/authApi.js";
import { beginEnrollment, type FactorAccount } from "../../src/auth/ownerFactor.js";
import { authenticatorCode } from "../../src/auth/totp.js";

const accounts = new Map<string, { manualKey: string; previous: number }>();

/** Enroll the fixture through the real verifier. Each login gets its own 30-second step. */
export function nextFixtureCode(account: FactorAccount): string {
  const id = JSON.stringify(account);
  let device = accounts.get(id);
  if (!device) {
    const setup = beginEnrollment(account);
    const previous = Math.floor(Date.now() / 30000) - 1;
    if (!setup.confirm(authenticatorCode(setup.view.manualKey, previous * 30000))) throw new Error("Pair fixture authenticator");
    device = { manualKey: setup.view.manualKey, previous };
    accounts.set(id, device);
  }
  const step = Math.max(device.previous + 1, Math.floor(Date.now() / 30000));
  if (step > Math.floor(Date.now() / 30000) + 1) throw new Error("Use a new account for further sign-ins in the same test interval.");
  device.previous = step;
  return authenticatorCode(device.manualKey, step * 30000);
}

export function fixtureLogin(workspace: string, username = "owner"): { oneTimeCode?: string } {
  const user = listVerifiedUsers(workspace).users.find(u => u.username === username);
  if (!user?.roles.includes("OWNER")) return {};
  if (!vaultStatus(workspace).unlocked) unlockVault(workspace);
  return { oneTimeCode: nextFixtureCode({ kind: "workspace", root: workspace, username, userId: user.userId }) };
}

export function hostFixtureLogin(root: string, username = "admin"): { oneTimeCode?: string } {
  const user = listHostUsers(root).find(u => u.username === username);
  if (!user || !privilegedHostUser(root, user)) return {};
  if (!hostVaultExists(root)) initHostVault(root);
  return { oneTimeCode: nextFixtureCode({ kind: "host", root, username, userId: user.userId }) };
}

/** A real authenticated Studio cookie, including a paired authenticator when required. */
export async function fixtureSessionCookie(workspace: string, url: string, username: string, password: string) {
  const login = await fetch(`${url}/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password, ...fixtureLogin(workspace, username) })
  });
  const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
  if (login.status !== 200 || !cookie) throw new Error(`Studio test sign-in failed for ${username} (HTTP ${login.status}).`);
  return cookie;
}

/** Somebody else made the password of this sign-in. The person chooses an own one and goes on with a new sign-in. */
export async function ownPasswordChosen(url: string, cookie: string, password: string, newPassword: string): Promise<string> {
  const answer = await fetch(`${url}/auth/own-password`, {
    method: "POST", headers: { "content-type": "application/json", origin: new URL(url).origin, cookie }, body: JSON.stringify({ password, newPassword })
  });
  const next = answer.headers.getSetCookie().map((line) => line.split(";", 1)[0]!).find((pair) => !pair.endsWith("="));
  if (answer.status !== 200 || !next) throw new Error(`Studio test sign-in kept no own password (HTTP ${answer.status}).`);
  return next;
}
