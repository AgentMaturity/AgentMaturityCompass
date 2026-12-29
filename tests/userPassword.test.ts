import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { userInitCliAsync, userPasswordCliAsync } from "../src/auth/authCli.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  addUser, addUserAsync, authenticateUser, createSession, createSessionAsync, initUsersConfig, listUsers, revokeSessionByToken, revokeUser, revokeUserAsync, setUserPasswordAsync,
  setUserRoles, setUserRolesAsync, usersConfigPath, usersConfigSigPath, verifyTrackedSessionToken, verifyUsersConfigSignature
} from "../src/auth/authApi.js";
import { recoveryWords } from "../src/auth/passwordRecoveryWords.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const OLD = "owner-old-pass-123";
const NEW = "owner-new-pass-456";
const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop()!;
    lockVault(root);
    rmSync(root, { recursive: true, force: true });
  }
});

function workspaceWithOwner(): string {
  const workspace = mkdtempSync(join(tmpdir(), "amc-user-password-"));
  roots.push(workspace);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace, username: "owner", password: OLD });
  return workspace;
}
const user = (workspace: string, username: string) => listUsers(workspace).find((row) => row.username === username)!;
const usersFiles = (workspace: string) => [readFileSync(usersConfigPath(workspace)), readFileSync(usersConfigSigPath(workspace))];

describe("amc user password (LIVE-VAULT-06)", () => {
  test("replaces the verifier, keeps the account, and revokes that user's sessions only", async () => {
    const workspace = workspaceWithOwner();
    addUser({ workspace, username: "member", password: "member-pass-1234", roles: ["VIEWER"] });
    const before = user(workspace, "owner");
    const ownerSession = createSession({ workspace, user: before });
    const memberSession = createSession({ workspace, user: user(workspace, "member") });
    await setUserPasswordAsync({ workspace, username: "OWNER", password: NEW });
    expect(authenticateUser({ workspace, username: "owner", password: OLD }).ok).toBe(false);
    expect(authenticateUser({ workspace, username: "owner", password: NEW }).ok).toBe(true);
    expect(verifyTrackedSessionToken({ workspace, token: ownerSession.token })).toMatchObject({ ok: false, error: "session revoked" });
    expect(verifyTrackedSessionToken({ workspace, token: memberSession.token }).ok).toBe(true);
    expect(verifyUsersConfigSignature(workspace).valid).toBe(true);
    const after = user(workspace, "owner");
    expect({ userId: after.userId, status: after.status, roles: after.roles }).toEqual({ userId: before.userId, status: before.status, roles: before.roles });
    expect(after.passwordHash).not.toBe(before.passwordHash);
  });

  test("a login that checked the old password while the reset ran gets no working session (skeptic SK-3a)", async () => {
    const workspace = workspaceWithOwner();
    const login = authenticateUser({ workspace, username: "owner", password: OLD });
    expect(login.ok).toBe(true);
    await setUserPasswordAsync({ workspace, username: "owner", password: NEW });
    await expect(createSessionAsync({ workspace, user: login.user! })).rejects.toThrow("local session authority changed while signing");
    const minted = createSession({ workspace, user: login.user! }); // the synchronous API has no post-sign re-check
    expect(verifyTrackedSessionToken({ workspace, token: minted.token })).toMatchObject({ ok: false, error: "password changed" });
    expect(verifyTrackedSessionToken({ workspace, token: (await createSessionAsync({ workspace, user: user(workspace, "owner") })).token }).ok).toBe(true);
    expect(verifyTrackedSessionToken({ workspace, token: createSession({ workspace, user: user(workspace, "owner") }).token }).ok).toBe(true);
  });

  test("a session whose record the reset could not mark revoked still stops verifying (skeptic SK-3b)", async () => {
    const workspace = workspaceWithOwner();
    const session = createSession({ workspace, user: user(workspace, "owner") });
    const dir = join(workspace, ".amc", "studio", "sessions");
    const record = join(dir, readdirSync(dir).find((name) => name.endsWith(".json"))!);
    chmodSync(record, 0o000); // a Studio-owned 0600 record a CLI running as another user cannot read
    try { await setUserPasswordAsync({ workspace, username: "owner", password: NEW }); } finally { chmodSync(record, 0o600); }
    expect(JSON.parse(readFileSync(record, "utf8")).revoked).toBe(false);
    expect(verifyTrackedSessionToken({ workspace, token: session.token })).toMatchObject({ ok: false, error: "password changed" });
  });

  test("refuses an unknown username without changing users.yaml", async () => {
    const workspace = workspaceWithOwner();
    const before = usersFiles(workspace);
    await expect(setUserPasswordAsync({ workspace, username: "nobody", password: NEW })).rejects.toThrow("user not found: nobody");
    expect(usersFiles(workspace)).toEqual(before);
  });
});

describe("a workspace always keeps one ACTIVE OWNER (LIVE-VAULT-17)", () => {
  const REFUSAL = "refused: this would leave no active OWNER";

  test("the last active owner cannot be revoked or demoted, async or sync", async () => {
    const workspace = workspaceWithOwner();
    const before = usersFiles(workspace);
    await expect(revokeUserAsync({ workspace, username: "owner" })).rejects.toThrow(REFUSAL);
    await expect(setUserRolesAsync({ workspace, username: "owner", roles: ["VIEWER"] })).rejects.toThrow(REFUSAL);
    expect(() => revokeUser({ workspace, username: "owner" })).toThrow(REFUSAL);
    expect(() => setUserRoles({ workspace, username: "owner", roles: ["AUDITOR"] })).toThrow(REFUSAL);
    expect(usersFiles(workspace)).toEqual(before);
  });

  test("a revoked owner does not count as the one that remains", async () => {
    const workspace = workspaceWithOwner();
    await addUserAsync({ workspace, username: "second", password: "second-pass-1234", roles: ["OWNER"] });
    await revokeUserAsync({ workspace, username: "second" });
    await expect(revokeUserAsync({ workspace, username: "owner" })).rejects.toThrow(REFUSAL);
  });

  test("with a second active owner both changes go through", async () => {
    const workspace = workspaceWithOwner();
    await addUserAsync({ workspace, username: "second", password: "second-pass-1234", roles: ["OWNER", "AUDITOR"] });
    await expect(setUserRolesAsync({ workspace, username: "owner", roles: ["VIEWER"] })).resolves.toMatchObject({ roles: ["VIEWER"] });
    await expect(revokeUserAsync({ workspace, username: "owner" })).resolves.toMatchObject({ status: "REVOKED" });
    expect(user(workspace, "second").status).toBe("ACTIVE");
  });
});

test("password authority is current, local and restricted to the account or an owner", async () => {
  const workspace = workspaceWithOwner();
  const input = { workspace, username: "owner", password: NEW };
  const owner = user(workspace, "owner");
  const member = addUser({ workspace, username: "member", roles: ["VIEWER"], password: "member-pass-123" });
  const local = createSession({ workspace, user: member });
  const ownerSession = createSession({ workspace, user: owner, ttlMs: 300000 });
  const revoked = createSession({ workspace, user: owner });
  const scoped = await createSessionAsync({ workspace, user: owner, scope: "a4_comment" });
  revokeSessionByToken({ workspace, token: revoked.token });
  const before = readFileSync(usersConfigPath(workspace));
  await expect(userPasswordCliAsync(input)).rejects.toThrow("current session");
  await expect(userInitCliAsync(input, true, local)).rejects.toThrow("current session");
  for (const proof of [local, scoped, revoked, { token: ownerSession.token + "x" }, { username: "owner", currentPassword: "incorrect" }])
    await expect(userPasswordCliAsync(input, proof)).rejects.toThrow("current session");
  const clock = vi.spyOn(Date, "now").mockReturnValue(ownerSession.payload.expiresTs + 1);
  try { await expect(userPasswordCliAsync(input, ownerSession)).rejects.toThrow("current session"); }
  finally { clock.mockRestore(); }
  expect(readFileSync(usersConfigPath(workspace))).toEqual(before);
  await userPasswordCliAsync({ ...input, username: member.username }, local);
  expect(verifyTrackedSessionToken({ workspace, token: local.token }).ok).toBe(false);
  await userPasswordCliAsync(input, ownerSession);
  expect(verifyTrackedSessionToken({ workspace, token: ownerSession.token }).ok).toBe(false);
  expect(authenticateUser(input).ok).toBe(true);
});

test("a wrong current password that a person typed names the way back; a file, a program and an account that is switched off get the short refusal", async () => {
  const workspace = workspaceWithOwner(), wrong = { username: "owner", currentPassword: "incorrect" };
  addUser({ workspace, username: "member", roles: ["VIEWER"], password: "member-pass-123" });
  const before = usersFiles(workspace), change = (username: string, proof: Parameters<typeof userPasswordCliAsync>[1]) => userPasswordCliAsync({ workspace, username, password: NEW }, proof);
  // For somebody else's account too it is the one who types who may have forgotten the password.
  for (const target of ["owner", "member"]) await expect(change(target, { ...wrong, typed: true })).rejects.toThrow(recoveryWords.forgotten("owner"));
  await expect(change("owner", wrong)).rejects.toThrow("Prove a current session");
  expect(usersFiles(workspace)).toEqual(before);
  revokeUser({ workspace, username: "member" });
  await expect(change("member", { username: "member", currentPassword: "member-pass-123", typed: true })).rejects.toThrow("Prove a current session");
});

test("the first owner and accounts added at the terminal start with their own passwords", async () => {
  const workspace = workspaceWithOwner();
  const { userAddCliAsync } = await import("../src/auth/authCli.js");
  await userAddCliAsync({ workspace, username: "bea", password: NEW, roles: ["OPERATOR"] });
  expect(user(workspace, "owner")).not.toHaveProperty("passwordFrom");
  expect(user(workspace, "bea")).not.toHaveProperty("passwordFrom");
  expect(authenticateUser({ workspace, username: "bea", password: NEW }).ok).toBe(true);
});

test("an owner with a given password chooses their own before changing another account", async () => {
  const workspace = workspaceWithOwner(), owner = user(workspace, "owner");
  const { fixtureLogin } = await import("./helpers/ownerFactor.js");
  const username = "second";
  await addUserAsync({ workspace, username, roles: ["OWNER"], password: NEW },
    { actor: { kind: "session", userId: owner.userId, username: owner.username } });
  const code = fixtureLogin(workspace, username).oneTimeCode!;
  const before = usersFiles(workspace);
  const proof = { username, currentPassword: NEW, readCode: async () => code };
  await expect(userPasswordCliAsync({ workspace, username: "owner", password: NEW }, proof))
    .rejects.toThrow("Choose a password of your own first. owner knows this one, so it does not count as yours.");
  expect(usersFiles(workspace)).toEqual(before);
});

test("the password command clears a reset only when the person chooses a different password", async () => {
  const workspace = workspaceWithOwner(), username = "reader";
  addUser({ workspace, username, password: OLD, roles: ["VIEWER"] });
  const owner = createSession({ workspace, user: user(workspace, "owner") });
  await userPasswordCliAsync({ workspace, username, password: NEW }, owner);
  expect(user(workspace, username).passwordFrom).toBe("owner");
  const change = (password: string) => userPasswordCliAsync({ workspace, username, password }, { username, currentPassword: NEW });
  await expect(change(NEW)).rejects.toThrow("owner knows this password. Choose another one.");
  expect(user(workspace, username).passwordFrom).toBe("owner");
  await change("a-new-choice-today");
  expect(user(workspace, username)).not.toHaveProperty("passwordFrom");
  expect(authenticateUser({ workspace, username, password: "a-new-choice-today" }).ok).toBe(true);
});

test("choosing an own password ends both first sign-ins and keeps the viewer role", async () => {
  const workspace = workspaceWithOwner(), username = "member", owner = user(workspace, "owner");
  const member = await addUserAsync({ workspace, username, roles: ["VIEWER"], password: OLD },
    { actor: { kind: "session", userId: owner.userId, username: owner.username } });
  const first = createSession({ workspace, user: member }), second = createSession({ workspace, user: member });
  const check = ({ token }: { token: string }) => verifyTrackedSessionToken({ workspace, token });
  for (const session of [first, second]) expect(check(session)).toMatchObject({ ok: false, error: "own password needed" });
  await expect(userPasswordCliAsync({ workspace, username, password: OLD }, first)).rejects.toThrow("Choose another one");
  await userPasswordCliAsync({ workspace, username, password: NEW }, second);
  for (const session of [first, second]) expect(check(session).ok).toBe(false);
  const current = user(workspace, username);
  expect(current.passwordFrom).toBeUndefined();
  expect(check(createSession({ workspace, user: current }))).toMatchObject({ ok: true, payload: { roles: ["VIEWER"] } });
});
