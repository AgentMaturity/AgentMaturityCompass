import { z } from "zod";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { settingsOf } from "../settings/settingsStore.js";
import { sha256Hex } from "../utils/hash.js";
import { signInRule } from "./authApi.js";
import { signInHours } from "./userSchema.js";
import type { UserRole } from "./roles.js";
import { verifySessionToken, type SessionPayload } from "./sessionTokens.js";

export interface SessionStoreRecord {
  sessionId: string;
  userId: string;
  username: string;
  roles: UserRole[];
  issuedTs: number;
  expiresTs: number;
  revoked: boolean;
  thisComputer?: true;
  terminalProof?: true;
  pendingLogin?: true;
  revokedTs?: number;
  tokenSha256?: string;
  authSource?: "LOCAL_USER" | "WORKSPACE_ROUTER";
  /** Two words from the head of the sign-in, for the list on the profile page. They never reach a signed record. */
  seenAs?: { browser: string; system: string };
  /** The browser ran on the computer of AMC. */
  here?: boolean;
  /** Locked since then (lock.ts). Only the password of the same person takes it away. */
  lockedTs?: number;
  /** The last moment somebody typed or moved the mouse there. Only the last one, and only here. */
  hereTs?: number;
}

export function sessionsDir(workspace: string): string {
  return join(workspace, ".amc", "studio", "sessions");
}

/** Every parseable session record of the workspace; an unreadable one is skipped. */
export function forEachSessionRecord(workspace: string, visit: (path: string, parsed: SessionStoreRecord) => void): void {
  const dir = sessionsDir(workspace);
  if (!pathExists(dir)) return;
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".json"))) {
    const path = join(dir, file);
    let parsed: SessionStoreRecord;
    try { parsed = JSON.parse(readUtf8(path)) as SessionStoreRecord; } catch { continue; }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) visit(path, parsed);
  }
}

type Credential = { workspace: string; token: string };

/** What the check of a sign-in answers while it is locked. */
export const SIGN_IN_LOCKED = "sign-in locked";

const HOUR = 3_600_000;
/** A sign-in with a password of this folder in a browser. */
const withPassword = ({ seenAs, thisComputer, authSource }: SessionStoreRecord): boolean => !!seenAs && !thisComputer && authSource === "LOCAL_USER";

/** When it ends by itself. The rule of an owner (signInTime.ts) also counts for the sign-ins from before it. */
const endsTs = (record: SessionStoreRecord, hours = Infinity): number => withPassword(record) ? Math.min(record.expiresTs, record.issuedTs + hours * HOUR) : record.expiresTs;

/** The hours that an owner allows here, for the lists below. Without a list of accounts there is no rule. What a sign-in may still do is decided in authApi.ts. */
function hoursAllowed(workspace: string): number | undefined {
  try { return signInHours(signInRule(workspace)); } catch { return undefined; }
}

/** Locked by the person, or nobody was there for as long as the person chose. A sign-in without a browser has nobody who could move a mouse, so it never locks by itself. */
export function lockedNow(record: SessionStoreRecord): boolean {
  if (record.lockedTs !== undefined) return true;
  if (!withPassword(record)) return false;
  const after = settingsOf(record.userId).get("privacy.lock-after");
  return after !== "never" && Date.now() - Math.max(record.issuedTs, record.hereTs ?? 0) >= Number(after) * 60_000;
}

export function matchingSessions(params: Credential, payload: SessionPayload) {
  const digest = sha256Hex(params.token);
  const matches: { path: string; record: SessionStoreRecord }[] = [];
  forEachSessionRecord(params.workspace, (path, record) => {
    if (record.tokenSha256 ? record.tokenSha256 === digest :
      record.userId === payload.userId && record.username === payload.username &&
      record.issuedTs === payload.issuedTs && record.expiresTs === payload.expiresTs) matches.push({ path, record });
  });
  return matches;
}

// Serialize every revocation, including logout and password resets, with the short
// synchronous publication window. No signing provider or network call is awaited here.
function retiring<T>(workspace: string, operation: () => T): T {
  return withControlFileLock({ root: join(workspace, ".amc"), name: "session-retirement", operation });
}

function markRevoked(path: string, record: SessionStoreRecord): string {
  const updated = JSON.stringify({ ...record, revoked: true, pendingLogin: undefined, revokedTs: Date.now() }, null, 2);
  writeFileAtomic(path, updated, 0o600);
  return updated;
}

export function endThisComputerSessions(workspace: string): void {
  retiring(workspace, () => forEachSessionRecord(workspace, (path, record) => {
    if (record.thisComputer && !record.revoked) markRevoked(path, record);
  }));
}

/** For a new rule of an owner: ends the sign-ins that are older than so many hours. They stay ended, also when a longer rule comes later. */
export function endOlderSignIns(workspace: string, hours: number): void {
  retiring(workspace, () => forEachSessionRecord(workspace, (path, record) => {
    if (!record.revoked && withPassword(record) && Date.now() - record.issuedTs >= hours * HOUR) markRevoked(path, record);
  }));
}

const signOutRequest = z.union([z.strictObject({}), z.strictObject({ everywhere: z.literal(true) }),
  z.strictObject({ id: z.string().regex(/^[0-9a-f]{64}$/) })]);

/** A null result means the caller should run its normal current-window logout, including cookie cleanup. */
export function manageSignIns(workspace: string, token: string | null | undefined, authorized: boolean, body?: string):
  { status: number; body: unknown } | null {
  const parsed = signOutRequest.safeParse(body ? JSON.parse(body) : {});
  if (!parsed.success) return { status: 400, body: { error: "Choose a sign-in or end all other sign-ins." } };
  const end = "id" in parsed.data ? { id: parsed.data.id } : "everywhere" in parsed.data ? { everywhere: true as const } : undefined;
  if (body !== undefined && !end) return null;
  const refused = { status: 401, body: { error: "Sign in with your own account." } };
  if (!authorized || !token) return refused;
  try {
    const result = ownSessions({ workspace, token }, end);
    if (!end) return { status: 200, body: result.sessions };
    if (result.logoutHere) return null;
    if ("id" in end && !result.ended) return { status: 404, body: { error: "AMC cannot find this sign-in." } };
    return { status: 200, body: { ok: true, ended: result.ended } };
  } catch (error) {
    if (error instanceof SignInChanged) return refused;
    throw error;
  }
}

type SignIn = { id: string; since: number; until: number; here: boolean; browser?: string; system?: string; place?: string };

/** `beside`: the reader sits at the computer of AMC. From elsewhere AMC cannot say whether two browsers share a computer. */
function whereSeen({ seenAs, here }: SessionStoreRecord, beside: boolean): Pick<SignIn, "browser" | "system" | "place"> {
  if (!seenAs) return {};
  const place = seenAs.system === "a phone" ? "on a phone" : here ? (beside ? "on this computer" : "on the computer that runs AMC") :
    beside ? "on another computer" : "on a computer";
  return { browser: seenAs.browser, system: seenAs.system, place };
}

/** The sign-ins a person can still use, for `amc account`. */
export function countSignIns(workspace: string, userId: string): number {
  const hours = hoursAllowed(workspace);
  let count = 0;
  forEachSessionRecord(workspace, (_, record) => {
    if (record.userId === userId && record.revoked === false && !record.pendingLogin && !record.terminalProof && endsTs(record, hours) > Date.now()) count++;
  });
  return count;
}

/** Changes the record of a live sign-in under the lock of the records. `change` gives null when there is nothing to do. */
function changeSignIn(params: Credential, change: (record: SessionStoreRecord) => SessionStoreRecord | null): boolean {
  return retiring(params.workspace, () => {
    const { path, record } = uniqueRecord(params);
    if (record.revoked !== false || record.pendingLogin) throw new SignInChanged();
    const next = change(record);
    if (next) writeFileAtomic(path, JSON.stringify(next, null, 2), 0o600);
    return next !== null;
  });
}

/** True when this call locked it. */
export const lockSignIn = (params: Credential): boolean =>
  changeSignIn(params, record => record.lockedTs === undefined ? { ...record, lockedTs: Date.now() } : null);
/** Call it after the password was checked and the record of it was written. */
export const openSignIn = (params: Credential): boolean =>
  changeSignIn(params, ({ lockedTs: _lockedTs, ...record }) => ({ ...record, hereTs: Date.now() }));
/** Somebody is there. It never opens a lock. */
export const noteHere = (params: Credential): boolean =>
  changeSignIn(params, record => lockedNow(record) ? null : { ...record, hereTs: Date.now() });

/** A public selector never doubles as the bearer credential or as a filesystem path. */
function ownSessions(params: Credential, end?: { everywhere: true } | { id: string }): {
  sessions: SignIn[]; ended: number; logoutHere: boolean;
} {
  return retiring(params.workspace, () => {
    const current = uniqueRecord(params);
    const now = Date.now(), me = current.record, hours = hoursAllowed(params.workspace);
    if (me.revoked || me.pendingLogin || endsTs(me, hours) <= now) throw new SignInChanged();
    const sessions: SignIn[] = [];
    let ended = 0, logoutHere = false;
    forEachSessionRecord(params.workspace, (path, record) => {
      if (record.userId !== me.userId || record.authSource !== me.authSource || record.username !== me.username ||
          !Number.isSafeInteger(record.issuedTs) || !Number.isSafeInteger(record.expiresTs) || record.expiresTs <= now ||
          typeof record.sessionId !== "string" || (record.revoked && !pendingLogin(record))) return;
      const id = sha256Hex("amc/window/v1:" + record.sessionId), here = path === current.path;
      const until = endsTs(record, hours), visible = !record.terminalProof && !record.pendingLogin && !record.revoked && until > now;
      if (visible) sessions.push({ id, since: record.issuedTs, until, here, ...whereSeen(record, me.here === true) });
      if (!end || ("id" in end && (!visible || end.id !== id))) return;
      if (here) { logoutHere = "id" in end; return; }
      markRevoked(path, record);
      ended++;
    });
    return { sessions: sessions.sort((a,b) => Number(b.here) - Number(a.here) || b.since - a.since), ended, logoutHere };
  });
}

export function revokeUserSessions(workspace: string, userId: string): void {
  retiring(workspace, () => forEachSessionRecord(workspace, (path, record) => {
    if (record.userId === userId && (!record.revoked || record.pendingLogin)) markRevoked(path, record);
  }));
}

export function revokeSessionByToken(params: Credential): void {
  const { ok, payload } = verifySessionToken(params);
  if (!ok || !payload) return;
  retiring(params.workspace, () => {
    for (const { path, record } of matchingSessions(params, payload)) {
      try { markRevoked(path, record); } catch { /* Existing best-effort logout. Check the result at strict boundaries. */ }
    }
  });
}

export class SignInChanged extends Error {}
export class SignInActivationFailed extends SignInChanged {}
export class SignInRestoreFailed extends SignInActivationFailed {}

/** A sign-in awaiting its mandatory receipt is stored as revoked so even an
 * older reader cannot use it. Explicit revocation removes its activation flag. */
export function pendingLogin(record: SessionStoreRecord): boolean {
  return record.pendingLogin === true && record.revoked === true && record.revokedTs === undefined;
}

function uniqueRecord(params: Credential) {
  const checked = verifySessionToken(params);
  if (!checked.ok || !checked.payload || checked.payload.scope) throw new SignInChanged();
  const found = matchingSessions(params, checked.payload);
  if (found.length !== 1) throw new SignInChanged();
  return found[0]!;
}

/** An active cookie at the beginning of this request must *still* be active.
 * A concurrent replacement, expiry, logout or password change wins the race. */
function retirePrevious(params: Credential): () => void {
  const { path, record } = uniqueRecord(params);
  if (record.revoked || record.pendingLogin) throw new SignInChanged();
  const before = readUtf8(path);
  let ownWrite: string;
  try {
    ownWrite = markRevoked(path, record);
    if (readUtf8(path) !== ownWrite) throw new SignInChanged();
  }
  catch { throw new SignInChanged(); }
  return () => {
    if (readUtf8(path) === ownWrite) writeFileAtomic(path, before, 0o600);
  };
}

/** Only the replacement whose required audit succeeded can become active.
 * A failed audit leaves an unusable record even if all later writes fail. */
export function publishWithRetirement<T>(next: Credential, previous: string | null, checkPending: (prior?: string | null) => void, publish: () => T, beforeActivation: () => void): T {
  return retiring(next.workspace, () => {
    checkPending(previous);
    const { path, record } = uniqueRecord(next);
    if (!pendingLogin(record) || record.authSource !== "LOCAL_USER" || !record.tokenSha256) throw new SignInChanged();
    const undo = previous ? retirePrevious({ workspace: next.workspace, token: previous }) : undefined;
    try {
      const result = publish();
      checkPending();
      try {
        beforeActivation();
        checkPending();
        const enabled = { ...record, revoked: false, pendingLogin: undefined };
        writeFileAtomic(path, JSON.stringify(enabled, null, 2), 0o600);
      } catch (cause) {
        if (cause instanceof SignInChanged) throw cause;
        throw new SignInActivationFailed("Sign-in could not be activated.", { cause });
      }
      return result;
    } catch (error) {
      try { undo?.(); }
      catch (restore) {
        throw new SignInRestoreFailed("Sign-in failed and the previous session could not be restored.",
          { cause: new AggregateError([error, restore], "Sign-in and session restoration failed") });
      }
      throw error;
    }
  });
}
