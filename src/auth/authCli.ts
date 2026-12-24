import { initUsersConfig, addUser, listUsers, revokeUser, setUserRoles, verifyUsersConfigSignature } from "./authApi.js";
import { assertNoOwner } from "./firstPerson.js";
import { initUsersConfigAsync, addUserAsync, revokeUserAsync, setUserPasswordAsync, setUserRolesAsync } from "./authApi.js";
import { parseUserRoles, type UserRole } from "./roles.js";
import type { UserRecord } from "./userSchema.js";
import { withPasswordSession, type PasswordProof } from "./passwordSession.js";
import { cliActor } from "./userAudit.js";

export function parseRolesCsv(raw: string): UserRole[] {
  const roles = parseUserRoles(raw.split(",").map((value) => value.trim()));
  if (roles.length === 0) {
    throw new Error("at least one valid role is required");
  }
  return roles;
}

export function userInitCli(params: {
  workspace: string;
  username: string;
  password: string;
}): { username: string; roles: UserRole[]; path: string; sigPath: string } {
  const out = initUsersConfig({
    workspace: params.workspace,
    username: params.username,
    password: params.password
  });
  return {
    username: out.owner.username,
    roles: out.owner.roles,
    path: out.path,
    sigPath: out.sigPath
  };
}

export function userAddCli(params: {
  workspace: string;
  username: string;
  roles: UserRole[];
  password: string;
  fullName?: string;
  endsTs?: number;
}): { username: string; roles: UserRole[] } {
  const user = addUser(params);
  return {
    username: user.username,
    roles: user.roles
  };
}

export function userListCli(workspace: string): Array<{
  username: string;
  roles: UserRole[];
  status: "ACTIVE" | "REVOKED";
  createdTs: number;
  endsTs?: number;
  ended?: true;
  lent?: UserRecord["lent"];
}> {
  return listUsers(workspace).map((user) => ({
    username: user.username,
    roles: user.ownRoles ?? user.roles,
    status: user.status,
    createdTs: user.createdTs,
    ...(user.endsTs !== undefined && { endsTs: user.endsTs }),
    ...(user.ended && { ended: user.ended }),
    ...(user.lent && { lent: user.lent })
  }));
}

export function userRevokeCli(params: {
  workspace: string;
  username: string;
}): { username: string; status: "ACTIVE" | "REVOKED" } {
  const user = revokeUser(params);
  return {
    username: user.username,
    status: user.status
  };
}

export function userRoleSetCli(params: {
  workspace: string;
  username: string;
  roles: UserRole[];
}): { username: string; roles: UserRole[] } {
  const user = setUserRoles(params);
  return {
    username: user.username,
    roles: user.roles
  };
}

export function userVerifyCli(workspace: string): ReturnType<typeof verifyUsersConfigSignature> {
  return verifyUsersConfigSignature(workspace);
}

/** Maintained CLI authoring paths; synchronous wrapper exports above retain their original contracts. Each records its change (LIVE-VAULT-09). */
export async function userInitCliAsync(params: Parameters<typeof userInitCli>[0], force = false, proof?: PasswordProof): Promise<ReturnType<typeof userInitCli>> {
  const workspace = params.workspace;
  const input = { ...params };
  const create = (assertAuthorized: () => void, by?: { userId: string; username: string }) => initUsersConfigAsync(input, { actor: cliActor(by), assertAuthorized });
  const out = await (force ? withPasswordSession(workspace, input.username, true, proof, create) : create(() => assertNoOwner(workspace)));
  return { username: out.owner.username, roles: out.owner.roles, path: out.path, sigPath: out.sigPath };
}
export async function userAddCliAsync(params: Parameters<typeof userAddCli>[0]): Promise<ReturnType<typeof userAddCli>> {
  const user = await addUserAsync({ ...params, roles: [...params.roles] }, { actor: cliActor() });
  return { username: user.username, roles: user.roles };
}
export async function userRevokeCliAsync(params: Parameters<typeof userRevokeCli>[0]): Promise<ReturnType<typeof userRevokeCli> & { notice?: string }> {
  const user = await revokeUserAsync({ ...params }, { actor: cliActor() });
  const { removePlanSignIn } = await import("../identity/chatgpt/session.js");
  const notice = await removePlanSignIn(params.workspace, user.userId);
  return { username: user.username, status: user.status, ...(notice ? { notice } : {}) };
}
export async function userRoleSetCliAsync(params: Parameters<typeof userRoleSetCli>[0]): Promise<ReturnType<typeof userRoleSetCli> & { lentEnded?: true }> {
  const user = await setUserRolesAsync({ ...params, roles: [...params.roles] }, { actor: cliActor() });
  return { username: user.username, roles: user.roles, ...(user.lentEnded && { lentEnded: user.lentEnded }) };
}
export async function userPasswordCliAsync(params: { workspace: string; username: string; password: string }, proof?: PasswordProof): Promise<{ username: string }> {
  const input = { ...params };
  const user = await withPasswordSession(input.workspace, input.username, false, proof, (assertAuthorized, by) =>
    setUserPasswordAsync(input, { actor: cliActor(by), assertAuthorized }));
  return { username: user.username };
}
