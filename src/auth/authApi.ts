import { assertAccountMade, keepApart, keepWhatWasSaid, newOwner, recordNaming } from "./firstPerson.js";
import { checkNames, InvalidName, NameConflict } from "./printedName.js";
import { matchesSignedEnrollment, withNewRoles } from "./ownerFactor.js";
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import YAML from "yaml";
import { getSigningKey, signHexDigest } from "../crypto/keys.js";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { isA4CommentScopeRoute, isThisComputerRoute } from "../studio/nativeAdmission.js";
import { currentRequestSession } from "./sessionAuthority.js";
import { ofThisFolder, OLD_SESSION_COOKIE, parseCookieHeader, sessionCookie, issueSessionToken, issueSessionTokenAsync, verifySessionToken, type SessionPayload } from "./sessionTokens.js";
import { hashPassword, padFailedVerify, passwordHashNeedsUpgrade, PasswordPolicyError, rehashPassword, verifyPassword } from "./passwordHash.js";
import { vaultStatus } from "../vault/vault.js";
import { asItCounts, createUserRecord, EndDayError, normalizeUsername, remainingOwner, UsernamePolicyError, needsSecondStep, usersFileSchema, type CountedUser, type SignInRule, type UserRecord, type UsersFile } from "./userSchema.js";
import type { UserRole } from "./roles.js";
import { enforceRoleOrAdmin, type AccessContext } from "./rbac.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { assertKeysetComplete } from "../keys/keyset.js";
import { verifyWithKey } from "../keys/algorithmPolicy.js";
import { signWithPurposeKey } from "../keys/purposeProviders.js";
import { capturePurposePublication, assertPurposePublicationCurrent } from "../keys/purposePublication.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { KeyProviderError, KEY_PROVIDER_ERRORS } from "../keys/provider.js";
import { KeyRevokedError } from "../keys/keyRevocations.js";
import { changedBy, cliActor, recordUserChange, type UserChange, type UserChangeActor } from "./userAudit.js";
import { OWN_PASSWORD_NEEDED, passwordMadeBy, withNewPassword } from "./firstPassword.js";
import { pruneSessions } from "./sessionPrune.js";
import { olderThanRule, withinRule } from "./signInTime.js";
import { endThisComputerSessions, lockedNow, matchingSessions, pendingLogin, SIGN_IN_LOCKED, revokeUserSessions, sessionsDir, type SessionStoreRecord } from "./sessionRecords.js";
export { forEachSessionRecord, revokeSessionByToken, type SessionStoreRecord } from "./sessionRecords.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { replaceSignedList } from "./signedListFiles.js";
import { unreadNotices, withNoticesRead, withOwnerNotices, type ShownNotice } from "./ownerNotices.js";
export { sessionActor } from "./userAudit.js";

interface UsersSignature {
  digestSha256: string;
  signature: string;
  signedTs: number;
  signer: "auditor";
}

function usersPath(workspace: string): string {
  return join(workspace, ".amc", "users.yaml");
}

function usersSigPath(workspace: string): string {
  return `${usersPath(workspace)}.sig`;
}

function sessionStorePath(workspace: string, sessionId: string): string {
  return join(sessionsDir(workspace), `${sessionId}.json`);
}

export function usersConfigPath(workspace: string): string {
  return usersPath(workspace);
}

export function usersConfigSigPath(workspace: string): string {
  return usersSigPath(workspace);
}

/** Either half of a previous publication, unreadable paths and dangling links block initial setup. */
export function assertNoUsers(workspace: string): void {
  for (const path of [usersPath(workspace), usersSigPath(workspace)]) {
    if (lstatSync(path, { throwIfNoEntry: false })) throw new Error("Account files already exist. Use amc user add.");
  }
}

export function verifyUsersConfigSignature(workspace: string): {
  valid: boolean;
  signatureExists: boolean;
  reason: string | null;
  path: string;
  sigPath: string;
} {
  return readSignedUsersConfig(workspace).verdict;
}

/**
 * One read of users.yaml and its .sig: the verdict over exactly these bytes, the bytes themselves (null when the file
 * is missing) and the auditor key that verified them. Callers parse these bytes, never a second read of the file.
 */
function readSignedUsersConfig(workspace: string, captured?: UsersPublicationSnapshot): {
  verdict: ReturnType<typeof verifyUsersConfigSignature>;
  bytes: Buffer | null;
  signerPem: string | null;
} {
  const path = usersPath(workspace);
  const sigPath = usersSigPath(workspace);
  const verdict = (valid: boolean, signatureExists: boolean, reason: string | null) => ({ valid, signatureExists, reason, path, sigPath });
  if (captured === undefined ? !pathExists(path) : captured.bytes === null) {
    return { verdict: verdict(false, false, "users config missing"), bytes: null, signerPem: null };
  }
  let bytes: Buffer | null = null;
  try {
    bytes = captured === undefined ? readFileSync(path) : Buffer.from(captured.bytes!);
    if (captured === undefined ? !pathExists(sigPath) : captured.signature === null) {
      return { verdict: verdict(false, false, "users signature missing"), bytes, signerPem: null };
    }
    const sig = JSON.parse(captured === undefined ? readUtf8(sigPath) : captured.signature!.toString("utf8")) as UsersSignature;
    const digest = sha256Hex(bytes);
    if (digest !== sig.digestSha256) {
      return { verdict: verdict(false, true, "digest mismatch"), bytes, signerPem: null };
    }
    assertKeysetComplete(workspace);
    const signerPem = getPurposeKeyHistory(workspace, "config-signature")
      .find(pem => typeof sig.signature === "string" && verifyWithKey(Buffer.from(digest, "hex"), pem, Buffer.from(sig.signature, "base64"))) ?? null;
    return { verdict: verdict(signerPem !== null, true, signerPem !== null ? null : "signature verification failed"), bytes, signerPem };
  } catch {
    return { verdict: verdict(false, true, "users config or signature unreadable"), bytes, signerPem: null };
  }
}

/** The bytes of users.yaml.sig, the same for every writer. */
function signatureFile(digestSha256: string, signature: string): Buffer {
  return Buffer.from(JSON.stringify({ digestSha256, signature, signedTs: Date.now(), signer: "auditor" } satisfies UsersSignature, null, 2), "utf8");
}

function loadUsersConfig(workspace: string, options?: { requireValidSignature?: boolean }): UsersFile {
  return loadSignedUsersConfig(workspace, options).config;
}

/** What an owner decided about signing in (signInTime.ts). Throws when the list of accounts is missing or does not verify. */
export const signInRule = (workspace: string): SignInRule | undefined => loadUsersConfig(workspace).signIn;

/** users.yaml parsed from the bytes its signature was verified over, in the same read, and the verifying auditor key. */
function loadSignedUsersConfig(workspace: string, options?: { requireValidSignature?: boolean }, captured?: UsersPublicationSnapshot): { config: UsersFile; signerPem: string | null } {
  const { verdict, bytes, signerPem } = readSignedUsersConfig(workspace, captured);
  if (verdict.reason === "users config missing") {
    throw new Error("users config missing");
  }
  if ((options?.requireValidSignature !== false && !verdict.valid) || bytes === null) {
    throw new Error(`users signature invalid: ${verdict.reason ?? "unknown"}`);
  }
  return { config: usersFileSchema.parse(YAML.parse(bytes.toString("utf8")) as unknown), signerPem };
}

/** The save of the synchronous writers, under the users lock. A held or locked key refuses before anything changes; then both files take their places together. */
function saveSignedUsers(workspace: string, users: UsersFile): void {
  const list = Buffer.from(YAML.stringify(usersFileSchema.parse(users)), "utf8"), digest = sha256Hex(list);
  const signature = signatureFile(digest, signHexDigest(digest, getSigningKey(workspace, "config-signature")));
  replaceSignedList({ list: usersPath(workspace), signature: usersSigPath(workspace) }, { list, signature, previousList: usersPublicationSnapshot(workspace).bytes });
}

export function initUsersConfig(params: {
  workspace: string;
  username: string;
  password: string;
}): { path: string; sigPath: string; owner: UserRecord } {
  const created = withUsersConfigLock(params.workspace, () => {
    const owner = newOwner(params, pathExists(usersPath(params.workspace)) ? listUsers(params.workspace) : []);
    saveSignedUsers(params.workspace, { v: 1, updatedTs: Date.now(), users: [owner] });
    return { path: usersPath(params.workspace), sigPath: usersSigPath(params.workspace), owner };
  });
  if (created.owner.namedTs !== undefined) {
    endThisComputerSessions(params.workspace);
    recordNaming(params.workspace, created.owner);
  }
  keepWhatWasSaid(params.workspace, created.owner);
  return created;
}

export function listUsers(workspace: string): CountedUser[] {
  return listVerifiedUsers(workspace).users;
}

/**
 * The users of a users.yaml whose signature verifies, parsed from the verified bytes, with the sha256 of the auditor
 * public key PEM that verified them. Throws when the file is missing or its signature does not verify. Each account as
 * it counts now (asItCounts), so never save one of these.
 */
export function listVerifiedUsers(workspace: string): { users: CountedUser[]; signerFingerprint: string } {
  const { config, signerPem } = loadSignedUsersConfig(workspace);
  return { users: config.users.map(user => asItCounts(user)).sort((a, b) => a.username.localeCompare(b.username)), signerFingerprint: sha256Hex(Buffer.from(signerPem!, "utf8")) };
}

/**
 * The active user `userId` of the signed users.yaml, from one verified read, or null when no active user has that id
 * (P1-78: a lease's principal and a native task's lease issuer resolve through this). Throws when users.yaml is missing
 * or does not verify.
 */
export function activeUserRecord(workspace: string, userId: string): UserRecord | null {
  return listVerifiedUsers(workspace).users.find((user) => user.userId === userId && user.status === "ACTIVE") ?? null;
}

interface NewUser { workspace: string; username: string; roles: UserRole[]; password: string; fullName?: string; endsTs?: number }

function nextUser(users: UsersFile["users"], { username, roles, password, fullName, endsTs }: NewUser): UserRecord {
  assertAccountMade(users);
  return createUserRecord({ username, roles, passwordHash: hashPassword(password, { username }), fullName: checkNames(users, username, fullName), endsTs });
}

export function addUser(params: NewUser): UserRecord {
  return withUsersConfigLock(params.workspace, () => {
  const config = loadUsersConfig(params.workspace);
  const record = nextUser(config.users, params);
  keepApart(params.workspace, config.users);
  const next: UsersFile = {
    ...config,
    updatedTs: Date.now(),
    users: [...config.users, record]
  };
  saveSignedUsers(params.workspace, next);
  // With a second account the terminal cannot tell who sits there: a session that a link opened ends.
  endThisComputerSessions(params.workspace);
  return record;
  });
}

/**
 * The config with `username`'s record (case-insensitive) replaced by `change(record)`. A change that can drop an OWNER
 * (revoke, roles) must leave one ACTIVE OWNER (LIVE-VAULT-17).
 */
function withChangedUser(config: UsersFile, username: string, change: (user: UserRecord) => UserRecord, ownerCheck = true): { config: UsersFile; result: UserRecord } {
  assertAccountMade(config.users);
  const index = config.users.findIndex((user) => user.username.toLowerCase() === normalizeUsername(username).toLowerCase());
  if (index < 0) {
    throw new Error(`user not found: ${username}`);
  }
  const updated = change(config.users[index]!), users = config.users.slice();
  users[index] = updated;
  if (ownerCheck) assertOwnerRemains(users);
  return { config: { ...config, updatedTs: Date.now(), users }, result: updated };
}

/** The synchronous compatibility writers' change: under the users lock, signed with the vault key. */
function changeUserSync(workspace: string, username: string, change: (user: UserRecord) => UserRecord): UserRecord {
  return withUsersConfigLock(workspace, () => {
    const changed = withChangedUser(loadUsersConfig(workspace), username, change);
    saveSignedUsers(workspace, changed.config);
    return changed.result;
  });
}

export function revokeUser(params: {
  workspace: string;
  username: string;
}): UserRecord {
  return changeUserSync(params.workspace, params.username, (user) => ({ ...user, status: "REVOKED" as const }));
}

export function setUserRoles(params: {
  workspace: string;
  username: string;
  roles: UserRole[];
}): UserRecord {
  return changeUserSync(params.workspace, params.username, (user) => withNewRoles(params.workspace, user, params.roles));
}

interface UsersPublicationSnapshot { bytes: Buffer | null; signature: Buffer | null }
function usersPublicationSnapshot(workspace: string): UsersPublicationSnapshot {
  try {
    return { bytes: pathExists(usersPath(workspace)) ? readFileSync(usersPath(workspace)) : null,
      signature: pathExists(usersSigPath(workspace)) ? readFileSync(usersSigPath(workspace)) : null };
  } catch { throw new Error("users config or signature unreadable"); }
}
function withUsersConfigLock<T>(workspace: string, operation: () => T): T {
  return withControlFileLock({ root: join(workspace, ".amc"), name: "users-config", operation });
}
const sameUsersBytes = (left: Buffer | null, right: Buffer | null) => left === null ? right === null : right !== null && left.equals(right);

/**
 * A maintained caller rechecks its existing authorization after the provider wait, before any users-file write. A caller
 * that names the actor gets the change recorded in the audit trail after the signed write (LIVE-VAULT-09). `beforeWrite`
 * runs once, when nothing but the renames is left: what it does and the change belong together, and a throw stops both.
 */
export interface UsersMutationOptions { onAudit?: (id: string | null) => void; assertAuthorized?: () => void; actor?: UserChangeActor; beforeWrite?: () => void }
async function recorded<T extends UserRecord & { lentEnded?: true }>(workspace: string, action: UserChange["action"], opts: UsersMutationOptions, record: T): Promise<T> {
  if (opts.actor) {
    const id = await recordUserChange(workspace, { action, username: record.username, userId: record.userId, roles: record.roles, ...(record.lentEnded && { lentEnded: true as const }),
      ...(action === "full-name" && { fullName: record.fullName }), ...(action === "add" && record.endsTs !== undefined && { endsTs: record.endsTs }),
      ...((action === "add" || action === "password") && record.passwordFrom !== undefined && { passwordFrom: record.passwordFrom }), actor: opts.actor });
    opts.onAudit?.(id);
  }
  return record;
}
class UsersAuthorizationChangedError extends Error {
  constructor() { super("user mutation authority changed while signing"); this.name = "UsersAuthorizationChangedError"; }
}
/** LIVE-VAULT-17: a revoke or role change never leaves the workspace without an ACTIVE OWNER (a revoked account is permanent). */
class UsersLastOwnerError extends Error {
  constructor() { super("refused: this would leave no active OWNER"); this.name = "UsersLastOwnerError"; }
}
function assertOwnerRemains(users: readonly UserRecord[]): void {
  if (!users.some(remainingOwner)) throw new UsersLastOwnerError();
}
/** Another change of the accounts was saved in between, so this one was not. */
export class UsersChangedError extends Error {
  constructor() { super("users config changed while signing; retry"); this.name = "UsersChangedError"; }
}
export class UsersAccountOffError extends Error {
  constructor(username: string) { super(`The account ${username} is switched off. A new password does not switch it on again.`); this.name = "UsersAccountOffError"; }
}
/** LIVE-VAULT-16 (D13): the admin token is a bearer file inside the workspace, so it never mints, revokes or promotes an account. */
class UsersAdminTokenRefusedError extends Error {
  constructor() { super("the admin token cannot change console accounts; sign in as an OWNER"); this.name = "UsersAdminTokenRefusedError"; }
}

/** Only the account POST routes receive this response mapping. */
export function respondUsersMutationError(request: Pick<IncomingMessage, "method" | "url">, error: unknown, send: (status: number, body: { error: string; code?: string }) => void): boolean {
  if (request.method !== "POST") return false;
  let path: string;
  try { path = new URL(request.url ?? "/", "http://local.invalid").pathname; } catch { return false; }
  if (!["/users/add", "/users/revoke", "/users/roles", "/users/password", "/users/notices/read", "/users/full-name", "/auth/own-password"].includes(path) && !path.startsWith("/api/v1/account/")) return false;
  if (error instanceof UsersAuthorizationChangedError || error instanceof UsersAdminTokenRefusedError) {
    send(403, { error: error.message }); return true;
  }
  if (error instanceof NameConflict || error instanceof UsersLastOwnerError || error instanceof UsersAccountOffError) {
    send(409, { error: error.message }); return true;
  }
  if (error instanceof UsersChangedError) {
    send(409, { error: "The accounts changed while AMC was saving. Nothing was saved. Try again." }); return true;
  }
  if (error instanceof InvalidName || error instanceof PasswordPolicyError || error instanceof UsernamePolicyError || error instanceof EndDayError) {
    send(400, { error: error.message }); return true;
  }
  if (error instanceof KeyProviderError && Object.hasOwn(KEY_PROVIDER_ERRORS, error.code)) {
    send(KEY_PROVIDER_ERRORS[error.code], { error: `${error.code}: user mutation signing refused`, code: error.code }); return true;
  }
  if (error instanceof KeyRevokedError) {
    send(409, { error: "KEY_REVOKED: the config-signature key was revoked", code: "KEY_REVOKED" }); return true;
  }
  // The vault compatibility API throws Error, not a distinct lock class. Match only its fixed prefix (vaultLockedError.ts).
  if (isVaultLockedError(error)) {
    send(423, { error: "VAULT_LOCKED: unlock the vault to change users", code: "VAULT_LOCKED" }); return true;
  }
  return false;
}

interface UsersMutationActor { isAdmin: boolean; userId: string | null; sessionAuthSource?: string }
/** Current request authentication and the caller's established access conversion remain authoritative. */
export function createUsersMutationGuard<Actor extends UsersMutationActor>(input: {
  workspace: string; expected: Actor; authenticate: () => Actor | null; access: (actor: Actor) => AccessContext; readOnly: () => boolean; requiredAny?: UserRole[];
}): () => void {
  const { workspace, authenticate, access, readOnly, requiredAny = ["OWNER"] } = input;
  const expected = { isAdmin: input.expected.isAdmin, userId: input.expected.userId };
  return () => {
    if (expected.isAdmin) throw new UsersAdminTokenRefusedError();
    const current = authenticate();
    if (current === null || current.isAdmin !== expected.isAdmin || current.userId !== expected.userId
      || !enforceRoleOrAdmin({ access: access(current), requiredAny,
        usersConfigValid: verifyUsersConfigSignature(workspace).valid || current.sessionAuthSource === "WORKSPACE_ROUTER" }).ok
      || readOnly()) throw new UsersAuthorizationChangedError();
  };
}

/** HTTP user mutations expose record metadata, never its password verifier. */
export function publicUsersMutationRecord({ passwordHash: _passwordHash, ...user }: UserRecord): Omit<UserRecord, "passwordHash"> {
  return user;
}

export async function mutateUsersConfigAsync<T>(workspace: string, change: (current: UsersFile | null) => { config: UsersFile; result: T },
  opts: UsersMutationOptions = {}, replace = false): Promise<T> {
  const assertAuthorized = opts.assertAuthorized;
  assertAuthorized?.();
  // Existing file-provider migration/gates occur before the users lock. No provider await holds that lock.
  const authority = capturePurposePublication(workspace, "config-signature");
  const prepared = withUsersConfigLock(workspace, () => {
    assertAuthorized?.();
    const predecessor = usersPublicationSnapshot(workspace);
    const current = replace ? null : loadSignedUsersConfig(workspace, undefined, predecessor).config;
    const changed = change(current);
    const bytes = Buffer.from(YAML.stringify(usersFileSchema.parse(withOwnerNotices(current, changed.config, opts.actor))), "utf8");
    return { predecessor, bytes, result: changed.result };
  });
  const assertPredecessorCurrent = () => {
    const current = usersPublicationSnapshot(workspace);
    if (!sameUsersBytes(prepared.predecessor.bytes, current.bytes) || !sameUsersBytes(prepared.predecessor.signature, current.signature)) {
      throw new UsersChangedError();
    }
  };
  const beforeSign = () => { assertAuthorized?.(); assertPredecessorCurrent(); };
  const digest = sha256Hex(prepared.bytes);
  const signed = await signWithPurposeKey(workspace, "config-signature", Buffer.from(digest, "hex"), { beforeSign });
  const signature = signatureFile(digest, signed.signature.toString("base64"));
  return withUsersConfigLock(workspace, () => {
    assertAuthorized?.();
    assertPurposePublicationCurrent(workspace, authority, signed);
    assertPredecessorCurrent();
    // Same YAML, digest and sidecar shape as the synchronous APIs; a partial pair still fails closed.
    replaceSignedList({ list: usersPath(workspace), signature: usersSigPath(workspace) },
      { list: prepared.bytes, signature, previousList: prepared.predecessor.bytes }, opts.beforeWrite);
    return prepared.result;
  });
}

export async function publishFirstPerson(workspace: string, person: UserRecord): Promise<void> {
  const opts = { actor: cliActor(), assertAuthorized: () => assertNoUsers(workspace) };
  await mutateUsersConfigAsync(workspace, () => ({ config: { v: 1, updatedTs: Date.now(), users: [person] }, result: person }), opts, true);
  await recorded(workspace, "first-person", opts, person);
}

export async function initUsersConfigAsync(input: Parameters<typeof initUsersConfig>[0], opts: UsersMutationOptions = {}): Promise<ReturnType<typeof initUsersConfig>> {
  const params = { ...input };
  const created = await mutateUsersConfigAsync(params.workspace, () => {
    const owner = newOwner(params, pathExists(usersPath(params.workspace)) ? listUsers(params.workspace) : []);
    return { config: { v: 1, updatedTs: Date.now(), users: [owner] },
      result: { path: usersPath(params.workspace), sigPath: usersSigPath(params.workspace), owner } };
  }, opts, true);
  if (created.owner.namedTs !== undefined) endThisComputerSessions(params.workspace);
  await recorded(params.workspace, created.owner.namedTs ? "named" : "init", opts, created.owner);
  keepWhatWasSaid(params.workspace, created.owner);
  return created;
}

export async function addUserAsync(input: Parameters<typeof addUser>[0], opts: UsersMutationOptions = {}): Promise<UserRecord> {
  const params = { ...input, roles: [...input.roles] };
  const added = await mutateUsersConfigAsync(params.workspace, current => {
    const config = current!;
    const record = passwordMadeBy(nextUser(config.users, params), changedBy(opts.actor));
    keepApart(params.workspace, config.users);
    return { config: { ...config, updatedTs: Date.now(), users: [...config.users, record] }, result: record };
  }, opts);
  endThisComputerSessions(params.workspace);
  return recorded(params.workspace, "add", opts, added);
}

export async function setOwnFullName(workspace: string, userId: string, fullName: string, opts: UsersMutationOptions): Promise<UserRecord> {
  return recorded(workspace, "full-name", opts, await mutateUsersConfigAsync(workspace, current => {
    const person = current?.users.find(user => user.userId === userId && user.status === "ACTIVE");
    if (!current || !person || opts.actor?.kind !== "session" || opts.actor.userId !== userId) throw new UsersAuthorizationChangedError();
    if (person.fullName) throw new NameConflict("Your name is already set. AMC uses it on signatures.");
    const result = { ...person, fullName: checkNames(current.users, person.username, fullName, userId) };
    return { result, config: { ...current, updatedTs: Date.now(), users: current.users.map(user => user === person ? result : user) } };
  }, opts));
}

export async function revokeUserAsync(input: Parameters<typeof revokeUser>[0], opts: UsersMutationOptions = {}): Promise<UserRecord> {
  const params = { ...input };
  return recorded(params.workspace, "revoke", opts, await mutateUsersConfigAsync(params.workspace,
    current => withChangedUser(current!, params.username, (user) => ({ ...user, status: "REVOKED" as const })), opts));
}

export async function setUserRolesAsync(input: Parameters<typeof setUserRoles>[0], opts: UsersMutationOptions = {}): Promise<UserRecord & { lentEnded?: true }> {
  const params = { ...input, roles: [...input.roles] };
  const { user, lent } = await mutateUsersConfigAsync(params.workspace, current => {
    let lent = false;
    const changed = withChangedUser(current!, params.username, (user) => { lent = asItCounts(user).lent !== undefined; return withNewRoles(params.workspace, user, params.roles); });
    return { config: changed.config, result: { user: changed.result, lent } };
  }, opts);
  return recorded(params.workspace, "roles", opts, { ...user, ...(lent && { lentEnded: true as const }) });
}

/**
 * LIVE-VAULT-06: a new password for an existing account (the same userId, status and roles), so a leaked password stops
 * working everywhere. The new passwordChangedTs makes every session token minted under the old password fail verification,
 * a login that checked the old password while this ran included, whether or not its record could be marked revoked here.
 */
export async function setUserPasswordAsync(input: { workspace: string; username: string; password: string }, opts: UsersMutationOptions = {}): Promise<UserRecord> {
  const params = { ...input };
  let madeBy: string | undefined;
  const updated = await mutateUsersConfigAsync(params.workspace, current => withChangedUser(current!, params.username, (user) => {
    if (user.status !== "ACTIVE") throw new UsersAccountOffError(user.username);
    madeBy = user.passwordFrom;
    return withNewPassword(user, params.password, changedBy(opts.actor));
  }, false), opts);
  // The password is saved. What fails from here on must not look like a password that was not.
  try { revokeUserSessions(params.workspace, updated.userId); }
  catch (error) {
    process.stderr.write(`AMC: the old sign-ins of ${updated.username} could not be marked as ended (${error instanceof Error ? error.message : String(error)}). `
      + "They no longer work, because the password is new.\n");
  }
  await recorded(params.workspace, "password", opts, { ...updated, passwordFrom: updated.passwordFrom ?? madeBy });
  return updated;
}

/** The owner reads on the next full sign-in that a link of this computer opened the chats. */
export async function recordChatLink(workspace: string, userId: string): Promise<void> {
  await mutateUsersConfigAsync(workspace, current => {
    const owner = current?.users.find(user => user.userId === userId);
    if (!current || !owner?.namedTs || owner.status !== "ACTIVE" || !owner.roles.includes("OWNER")) throw new Error("Account changed");
    const notices = current.ownerNotices ?? [];
    const ts = notices.reduce((next, notice) => Math.max(next, notice.ts + 1), Date.now());
    const notice = {kind:"chat-link", ts, userId, username:owner.username, unread:[userId]};
    return {config:{ ...current, updatedTs:ts, ownerNotices:[...notices, notice] }, result:undefined};
  });
}

/** What this person has not read yet. A list that cannot be verified says nothing here; the pages report that themselves. */
export function ownerNoticesFor(workspace: string, userId: string): ShownNotice[] {
  try { return unreadNotices(loadUsersConfig(workspace), userId); } catch { return []; }
}

/** This person has read the notices of these times. Nothing to take out means no write. */
export async function readOwnerNoticesAsync(input: { workspace: string; userId: string; seen: readonly number[] }, opts: UsersMutationOptions = {}): Promise<void> {
  opts.assertAuthorized?.();
  if (withNoticesRead(loadUsersConfig(input.workspace), input.userId, input.seen)) await mutateUsersConfigAsync(input.workspace,
    current => ({ config: withNoticesRead(current!, input.userId, input.seen) ?? current!, result: undefined }), opts);
}

let cachedDummyHash: string | null = null;
/** LIVE-VAULT-05: a verifier to run scrypt against for an unknown or revoked username. Lazy: every amc start imports this module. */
function dummyHash(): string {
  cachedDummyHash ??= hashPassword("amc-dummy-timing-pad");
  return cachedDummyHash;
}

export function authenticateUser(params: {
  workspace: string;
  username: string;
  password: string;
}): { ok: boolean; user: UserRecord | null; error?: string; rehash?: LoginRehashOutcome } {
  let config: UsersFile;
  try {
    config = loadUsersConfig(params.workspace, { requireValidSignature: true });
  } catch (error) {
    return {
      ok: false,
      user: null,
      error: String(error)
    };
  }
  const stored = config.users.find((row) => row.username === params.username.normalize("NFC")), user = stored && asItCounts(stored);
  // LIVE-VAULT-05: these paths take the wrong-password time, so response time does not reveal which accounts exist.
  if (!user || user.status !== "ACTIVE") verifyPassword(params.password, dummyHash());
  if (!user) {
    return {
      ok: false,
      user: null,
      error: "invalid credentials"
    };
  }
  if (user.status !== "ACTIVE") {
    return {
      ok: false,
      user: null,
      error: "user revoked"
    };
  }
  if (!verifyPassword(params.password, user.passwordHash)) {
    padFailedVerify(user.passwordHash); // LIVE-VAULT-05: an older, cheaper verifier still takes the unknown-username time
    return {
      ok: false,
      user: null,
      error: "invalid credentials"
    };
  }
  const rehash = passwordHashNeedsUpgrade(user.passwordHash) ? maybeRehashOnLogin(params.workspace, user, params.password) : undefined;
  return { ok: true, user, ...(rehash ? { rehash } : {}) };
}

/** LIVE-VAULT-13: what a login did with a verifier made at an older scrypt cost; Studio audits it as the login's reason. */
export type LoginRehashOutcome = "password-rehashed" | "password-rehash-skipped-vault-locked" | "password-rehash-skipped-user-changed" | "password-rehash-failed";

/**
 * LIVE-VAULT-13: a verifier made at an older scrypt cost is replaced on the next successful login, through the signed
 * write, when this process holds the unlocked vault (Studio does; a CLI may not). Best effort: on any failure the old
 * verifier stays, still valid, and the login goes on.
 */
function maybeRehashOnLogin(workspace: string, user: UserRecord, password: string): LoginRehashOutcome {
  if (!vaultStatus(workspace).unlocked) return "password-rehash-skipped-vault-locked";
  try {
    return withUsersConfigLock(workspace, () => {
      const config = loadUsersConfig(workspace);
      const index = config.users.findIndex((row) => row.userId === user.userId && row.passwordHash === user.passwordHash);
      if (index < 0) return "password-rehash-skipped-user-changed";
      const users = config.users.slice();
      users[index] = { ...users[index]!, passwordHash: rehashPassword(password) };
      saveSignedUsers(workspace, { ...config, updatedTs: Date.now(), users });
      return "password-rehashed";
    });
  } catch { return "password-rehash-failed"; } // the old verifier stays
}

export function createTrackedSession(params: {
  workspace: string;
  userId: string;
  username: string;
  roles: UserRole[];
  ttlMs?: number;
  authSource: "LOCAL_USER" | "WORKSPACE_ROUTER";
  scope?: SessionPayload["scope"];
  authentication?: SessionPayload["authentication"];
  ownerGeneration?: string;
  parentSession?: SessionPayload["parentSession"];
  /** LOCAL_USER: the passwordChangedTs of the user record the password was checked against. */
  passwordChangedTs?: number;
  seen?: Pick<SessionStoreRecord, "seenAs" | "here">;
}): { token: string; payload: SessionPayload } {
  return storeTrackedSession(params, issueSessionToken(params));
}

function storeTrackedSession(params: Parameters<typeof createTrackedSession>[0], issued: ReturnType<typeof issueSessionToken>, waitForAudit = false): ReturnType<typeof issueSessionToken> {
  const sessionId = `sess_${sha256Hex(issued.token).slice(0, 24)}_${randomUUID().replace(/-/g, "").slice(0, 8)}`;
  const store: SessionStoreRecord = {
    sessionId,
    userId: issued.payload.userId,
    username: issued.payload.username,
    roles: issued.payload.roles,
    issuedTs: issued.payload.issuedTs,
    expiresTs: issued.payload.expiresTs,
    revoked: waitForAudit,
    ...(issued.payload.scope === "this_computer" && { thisComputer: true }),
    ...(issued.payload.scope === "user_password" && { terminalProof: true }),
    ...(waitForAudit ? { pendingLogin: true } : {}),
    tokenSha256: sha256Hex(issued.token),
    authSource: params.authSource,
    ...params.seen
  };
  ensureDir(sessionsDir(params.workspace));
  pruneSessions(sessionsDir(params.workspace));
  writeFileAtomic(sessionStorePath(params.workspace, sessionId), JSON.stringify(store, null, 2), 0o600);
  return issued;
}

/** Persist no tracked session until the committed purpose signer has successfully returned a verified signature. */
export async function createTrackedSessionAsync(params: Parameters<typeof createTrackedSession>[0] & { waitForAudit?: boolean }): Promise<ReturnType<typeof createTrackedSession>> {
  const requested = { ...params, roles: [...params.roles] };
  const issued = await issueSessionTokenAsync(requested);
  // A provider await must not publish the authority of a user revoked or changed while signing was pending.
  if (requested.authSource === "LOCAL_USER") {
    const current = activeUserRecord(requested.workspace, requested.userId);
    if (current === null || !localSessionAssurance(requested.workspace, issued.payload, needsSecondStep(current, signInRule(requested.workspace))) ||
        current.username !== requested.username || current.passwordChangedTs !== requested.passwordChangedTs
      || !sessionRolesMatch(current, issued.payload)) {
      throw new Error("local session authority changed while signing");
    }
  }
  return storeTrackedSession(requested, issued, requested.waitForAudit);
}

export function createSession(params: {
  workspace: string;
  user: UserRecord;
  ttlMs?: number;
}): { token: string; payload: SessionPayload } {
  return createTrackedSession({
    workspace: params.workspace,
    userId: params.user.userId,
    username: params.user.username,
    roles: params.user.roles,
    ttlMs: params.ttlMs,
    authSource: "LOCAL_USER",
    passwordChangedTs: params.user.passwordChangedTs
  });
}

/** Runtime local-login counterpart of the synchronous compatibility API. */
export async function createSessionAsync(params: Parameters<typeof createSession>[0] & { scope?: SessionPayload["scope"] }): Promise<ReturnType<typeof createSession>> {
  return createTrackedSessionAsync({ workspace: params.workspace, userId: params.user.userId, username: params.user.username,
    roles: params.user.roles, ttlMs: params.ttlMs, authSource: "LOCAL_USER", scope: params.scope, passwordChangedTs: params.user.passwordChangedTs });
}

/** Password entry points must prove an enrolled owner factor. Direct signed operator sessions use no password. */
export async function createPasswordSession(params: Parameters<typeof createSessionAsync>[0] & Pick<Parameters<typeof createTrackedSession>[0], "seen"> & { ownerGeneration?: string; waitForAudit?: boolean }) {
  const { workspace, user, ttlMs, scope, ownerGeneration } = params;
  if (needsSecondStep(user, signInRule(workspace)) && !ownerGeneration) throw new Error("A current authenticator code is required.");
  return createTrackedSessionAsync({ workspace, userId: user.userId, username: user.username, roles: user.roles,
    ttlMs: withinRule(ttlMs, signInRule(workspace)), scope, authSource: "LOCAL_USER", passwordChangedTs: user.passwordChangedTs, ownerGeneration,
    seen: params.seen, waitForAudit: params.waitForAudit, authentication: ownerGeneration ? "totp" : "password" });
}

function sessionRolesMatch(user: UserRecord, payload: SessionPayload): boolean {
  if (payload.scope === "this_computer") {
    return payload.roles.length === 1 && payload.roles[0] === "OPERATOR" &&
      (user.namedTs !== undefined ? user.roles.includes("OWNER") :
        user.username === "this-computer" && user.roles.length === 1 && user.roles[0] === "OPERATOR");
  }
  return [...user.roles].sort().join("\n") === [...payload.roles].sort().join("\n");
}

/** `needed` comes from the signed list. A session that a link of this computer opened has its own narrow rights and no second step. */
export function localSessionAssurance(workspace: string, payload: Pick<SessionPayload,
  "scope" | "authentication" | "userId" | "username" | "ownerGeneration">, needed: boolean) {
  if (!needed || payload.scope === "this_computer" || payload.authentication === "operator") return true;
  if (payload.authentication !== "totp" || !payload.ownerGeneration) return false;
  try {
    return matchesSignedEnrollment({ kind: "workspace", root: workspace, username: payload.username,
      userId: payload.userId }, payload.ownerGeneration, !vaultStatus(workspace).unlocked);
  } catch { return false; }
}

export function verifyTrackedSessionToken(params: Parameters<typeof verifyStoredSession>[0]) {
  return verifyStoredSession(params, false);
}

/** A pending token cannot authenticate any route. Only the login publisher can finish it. */
export function pendingBrowserLoginIsCurrent(params: { workspace: string; token: string }): boolean {
  return verifyStoredSession(params, true).ok;
}

function verifyStoredSession(params: {
  workspace: string;
  token: string;
  /** The narrowed scope or scopes this caller admits; a scoped token is refused everywhere else (fail closed). */
  acceptScope?: SessionPayload["scope"] | SessionPayload["scope"][];
}, requirePending: boolean): {
  ok: boolean;
  payload: SessionPayload | null;
  error?: string;
  authSource?: "LOCAL_USER" | "WORKSPACE_ROUTER";
} {
  const token = params.token;
  const verified = verifySessionToken({
    workspace: params.workspace,
    token
  });
  if (!verified.ok || !verified.payload) {
    return verified;
  }
  if (verified.payload.scope !== undefined && !(Array.isArray(params.acceptScope) ? params.acceptScope : [params.acceptScope]).includes(verified.payload.scope)) {
    return { ok: false, payload: null, error: "session scope not accepted here" };
  }

  const found = matchingSessions(params, verified.payload);
  if (found.length !== 1) {
    return { ok: false, payload: null, error: found.length === 0 ? "session not found" : "session record mismatch" };
  }
  const { record: session } = found[0]!;
  if (!Array.isArray(session.roles)) return { ok: false, payload: null, error: "session record mismatch" };
  if (requirePending ? !pendingLogin(session) : session.revoked !== false || !!session.pendingLogin) {
    return { ok: false, payload: null, error: "session revoked" };
  }
  const sameRoles = (left: readonly UserRole[], right: readonly UserRole[]): boolean =>
    [...left].sort().join("\n") === [...right].sort().join("\n");
  if (
    session.authSource !== (verified.payload.authSource ?? "LOCAL_USER") ||
    session.userId !== verified.payload.userId ||
    session.username !== verified.payload.username ||
    session.issuedTs !== verified.payload.issuedTs ||
    session.expiresTs !== verified.payload.expiresTs ||
    !sameRoles(session.roles, verified.payload.roles)
  ) {
    return { ok: false, payload: null, error: "session record mismatch" };
  }

  if (session.authSource !== "WORKSPACE_ROUTER") {
    let users: UsersFile;
    try {
      users = loadUsersConfig(params.workspace, { requireValidSignature: true });
    } catch {
      return { ok: false, payload: null, error: "users config invalid" };
    }
    const stored = users.users.find((row) =>
      row.userId === verified.payload!.userId && row.username === verified.payload!.username
    ), user = stored && asItCounts(stored);
    if (!user || user.status !== "ACTIVE") {
      return { ok: false, payload: null, error: "user revoked" };
    }
    if (!sessionRolesMatch(user, verified.payload)) {
      return { ok: false, payload: null, error: "session roles changed" };
    }
    if (!localSessionAssurance(params.workspace, verified.payload, needsSecondStep(user, users.signIn))) {
      return { ok: false, payload: null, error: "owner sign-in required" };
    }
    if (user.passwordChangedTs !== verified.payload.passwordChangedTs) {
      return { ok: false, payload: null, error: "password changed" };
    }
    if (olderThanRule(verified.payload, users.signIn)) return { ok: false, payload: null, error: "session expired" };
    // Nothing goes on with a password that somebody else knows, only the sign-in itself.
    if (user.passwordFrom !== undefined && !requirePending) return { ok: false, payload: verified.payload, error: OWN_PASSWORD_NEEDED };
  }
  // Last, so that a locked sign-in is one that would count without the lock.
  if (lockedNow(session)) return { ok: false, payload: verified.payload, error: SIGN_IN_LOCKED };

  return {
    ...verified,
    authSource: session.authSource
  };
}
/** The sign-in of this folder in a browser. The cookie of an older version counts while the folder has no live one of its own name. */
export function signInFrom(workspace: string, cookies: string | undefined): string | null {
  const own = parseCookieHeader(cookies, sessionCookie(workspace)), old = parseCookieHeader(cookies, OLD_SESSION_COOKIE);
  const before = old && ofThisFolder(workspace, old) ? old : null;
  if (!own || !before) return own || before;
  const live = (token: string) => {
    const { ok, error } = verifyTrackedSessionToken({ workspace, token, acceptScope: ["this_computer", "a4_comment"] });
    return ok || error === SIGN_IN_LOCKED || error === OWN_PASSWORD_NEEDED;
  };
  return !live(own) && live(before) ? before : own;
}

export function sessionFromRequest(params: {
  workspace: string;
  req: IncomingMessage;
}): {
  ok: boolean;
  payload: SessionPayload | null;
  error?: string;
  authSource?: "LOCAL_USER" | "WORKSPACE_ROUTER";
} {
  const token = signInFrom(params.workspace, params.req.headers.cookie);
  if (!token) {
    return {
      ok: false,
      payload: null,
      error: "missing session cookie"
    };
  }
  // An a4_comment credential reaches only the A4 reads and the comment route (P1-64 follow-up).
  const { pathname } = new URL(params.req.url ?? "/", "http://studio.invalid");
  return currentRequestSession(params.req, verifyTrackedSessionToken({ workspace: params.workspace, token,
    acceptScope: [isA4CommentScopeRoute(pathname, params.req.method ?? "GET") ? "a4_comment" : undefined,
      isThisComputerRoute(pathname, params.req.method ?? "GET") ? "this_computer" : undefined] }));
}
