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
    visit(path, parsed);
  }
}

type Credential = { workspace: string; token: string };

function matchingSessions(params: Credential, payload: SessionPayload) {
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
  const updated = JSON.stringify({ ...record, revoked: true, revokedTs: Date.now() }, null, 2);
  writeFileAtomic(path, updated, 0o600);
  return updated;
}

export function revokeUserSessions(workspace: string, userId: string): void {
  retiring(workspace, () => forEachSessionRecord(workspace, (path, record) => {
    if (record.userId === userId && !record.revoked) markRevoked(path, record);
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

/** The previous browser sign-in must be retired before publication. If publication
 * fails, restore only this write while the lock still excludes a concurrent logout.
 * An unreadable or independently changed record always fails closed. */
export function publishWithRetirement<T>(params: Credential, publish: () => T): T {
  return retiring(params.workspace, () => {
    const checked = verifySessionToken(params);
    if (checked.error === "session expired") return publish();
    if (!checked.ok || !checked.payload || checked.payload.scope) throw new SignInChanged();
    const found = matchingSessions(params, checked.payload);
    if (found.length !== 1) throw new SignInChanged();
    const { path, record } = found[0]!;
    if (record.revoked) return publish();
    const before = readUtf8(path);
    let ownWrite: string;
    try { ownWrite = markRevoked(path, record); }
    catch { throw new SignInChanged(); }
    try { return publish(); }
    catch (error) {
      if (readUtf8(path) === ownWrite) writeFileAtomic(path, before, 0o600);
      throw error;
    }
  });
}
