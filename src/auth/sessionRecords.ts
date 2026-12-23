import { readdirSync } from "node:fs";
import { join } from "node:path";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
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
  pendingLogin?: true;
  revokedTs?: number;
  tokenSha256?: string;
  authSource?: "LOCAL_USER" | "WORKSPACE_ROUTER";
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
