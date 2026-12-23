/**
 * The workspace key revocation list (P1-08): `.amc/keys/revocations.signed.json`, an amc.revocation-list with listId
 * `keys:<workspaceId>`, signed by the revocation-list purpose key. Every key set writes it (empty at creation), so once a
 * workspace has a key set a missing list is refused, never read as "no revocations". It is checked at every key use:
 * an unreadable, unverifiable, rolled-back or forked list refuses every key, and a revoked current key refuses itself.
 * Verification trusts the revocation-list key history read from the public files, never a key the list names.
 */
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { verifyKeyHistoryEnvelope } from "../crypto/keyHistoryEnvelope.js";
import { containedExists, readContainedOrNull, statStamp } from "../utils/containedFs.js";
import { isWorkspaceId, movedFolderSentence, workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { assertNeverAnchored } from "./anchors.js";
import { highWaterPath } from "./highWater.js";
import { assertBoundPublicKey, boundProviderKey, keysetPaths } from "./keyset.js";
import { MAX_REVOCATION_LIST_BYTES, readAnchoredRevocationList, readStagedRevocationList, type AnchoredListLocation } from "./revocationList.js";
import { inCheckPass } from "../utils/checkPass.js";

export const KEY_REVOCATION_REASONS = ["key-compromise", "superseded", "unspecified"] as const;
export type KeyRevocationReason = (typeof KEY_REVOCATION_REASONS)[number];
export interface KeyRevocation { keyId: string; revokedAt: string; reason: KeyRevocationReason }

function keysDir(workspace: string): string {
  return join(workspace, ".amc", "keys");
}

const LIST_REL = ".amc/keys/revocations.signed.json";
const keyFile = (workspace: string, name: string) => readContainedOrNull(workspace, `.amc/keys/${name}`, 1024 * 1024)?.toString("utf8") ?? null;

/** Bound workspaces require the exact provider pin for the live list; unbound workspaces use local purpose history. */
function trustedRevocationKeys(workspace: string): string[] {
  const provider = boundProviderKey(workspace, "revocation-list");
  if (provider !== null) return [provider.publicKeyPem];
  const current = keyFile(workspace, "revocation-list.pub");
  if (current === null) throw new Error("revocation-list.pub is missing; the key revocation list cannot be verified");
  assertBoundPublicKey(workspace, "revocation-list", current);
  let history: string[] = [];
  try {
    history = verifyKeyHistoryEnvelope(JSON.parse(keyFile(workspace, "revocation-list_history.json") ?? "null"), "revocation-list", current).envelope?.entries.map(entry => entry.publicKeyPem) ?? [];
  } catch { /* an unauthenticated history adds no keys */ }
  return [...new Set([...history, current])];
}

/** This workspace's own signed key list names another place: the folder was moved or renamed, so no key is used here. */
export class WorkspaceMovedError extends Error {
  constructor(readonly movedFrom: string, here: string) { super(movedFolderSentence(movedFrom, here)); }
}

/**
 * Where the list lives; `trusted` overrides the keys read from the public files (a writer that holds them already).
 * `workspaceId` is the id the list is read under, the one the folder path names unless a reader verifies a moved folder.
 */
export function keyRevocationLocation(workspace: string, trusted?: readonly string[], workspaceId = workspaceIdFromDirectory(workspace)): AnchoredListLocation {
  return { workspace, rel: LIST_REL, listId: `keys:${workspaceId}`, trustedPublicKeyPems: trusted ?? trustedRevocationKeys(workspace),
    otherId: named => named.startsWith("keys:") && isWorkspaceId(named.slice(5)) ? new WorkspaceMovedError(named.slice(5), workspaceId) : undefined };
}

const memo = new Map<string, { stamp: string; rows: KeyRevocation[] }>();

/**
 * The workspace's key revocations from one verified, rollback-checked read. `required` (the workspace has a key set):
 * a missing list is refused. Throws whenever the list cannot be read or proven current.
 */
export const readKeyRevocations = inCheckPass((workspace: string, required: boolean, workspaceId: string = workspaceIdFromDirectory(workspace)): KeyRevocation[] => {
  const path = join(keysDir(workspace), "revocations.signed.json");
  const keyset = keysetPaths(workspace);
  const now = statStamp([path, `${path}.pending`, keyset.keyset, keyset.pending, join(keysDir(workspace), "revocation-list-provider.pub"), highWaterPath()]);
  const memoKey = `${workspace}\n${workspaceId}`;
  const cached = memo.get(memoKey);
  if (cached && cached.stamp === now) return cached.rows;
  if (!containedExists(workspace, LIST_REL)) {
    if (required) throw new Error(`the workspace key revocation list ${path} is missing; refusing every key until it is restored`);
    // No key set either: a list is absent only if neither anchor ever recorded one.
    assertNeverAnchored(workspace, "REVOCATION_LIST", `keys:${workspaceId}`);
    return [];
  }
  const location = keyRevocationLocation(workspace, undefined, workspaceId);
  const signed = readAnchoredRevocationList(location)!;
  // A staged next list (a write in progress, or one a crash interrupted) must verify, and its rows count too: in the
  // conservative direction, any revocation observed is enforced until the next writer completes or discards it.
  const staged = readStagedRevocationList(location);
  const rows = [...signed.list.revoked, ...(staged?.list.revoked ?? [])].filter(row => row.kind === "key").map(row => ({
    keyId: row.id, revokedAt: row.revokedAt,
    reason: KEY_REVOCATION_REASONS.find(reason => row.reason.startsWith(`${reason}:`)) ?? "unspecified"
  }));
  memo.set(memoKey, { stamp: now, rows });
  return rows;
});

/** The move a verifier names instead of blaming the settings it cannot check, or null. Decided from the list's own signature. */
export function workspaceMoved(workspace: string): WorkspaceMovedError | null {
  try { readKeyRevocations(workspace, false); return null; } catch (error) { return error instanceof WorkspaceMovedError ? error : null; }
}

/**
 * What a signed setting's check still finds in a moved folder, where no key works: the .sig file is missing, or the setting
 * differs from the fingerprint written in it. Every other reason there comes from the move.
 */
export function failsWithoutKey(checked: { signatureExists: boolean; reason: string | null }): boolean {
  return !checked.signatureExists || checked.reason?.endsWith("digest mismatch") === true;
}

/** A signing key the workspace key revocation list names: a caller tells it from a locked vault or an unreadable list by type. */
export class KeyRevokedError extends Error {
  readonly code = "KEY_REVOKED";
  constructor(readonly purpose: string, readonly keyId: string, revoked: KeyRevocation) {
    super(`the ${purpose} key ${keyId} was revoked at ${revoked.revokedAt} (${revoked.reason}); rotate it with amc keys rotate --purpose ${purpose}`);
    this.name = "KeyRevokedError";
  }
}

/** Throws KeyRevokedError when `keyId` is revoked; the use-time check behind every signing key. */
export function assertKeyNotRevoked(workspace: string, required: boolean, keyId: string, purpose: string): void {
  const revoked = readKeyRevocations(workspace, required).find(row => row.keyId === keyId);
  if (revoked) throw new KeyRevokedError(purpose, keyId, revoked);
}

/**
 * The workspace id the list file names, when it is a valid id. Nothing is verified here: a restore uses the id only to
 * refuse a copy whose list is bound to another id than the restore target's path names, and to say where it belongs.
 */
export function keyRevocationListWorkspaceId(bytes: Uint8Array | undefined): string | null {
  if (!bytes || bytes.length > MAX_REVOCATION_LIST_BYTES) return null;
  try {
    const listId = (JSON.parse(Buffer.from(bytes).toString("utf8")) as { list?: { listId?: unknown } } | null)?.list?.listId;
    const id = typeof listId === "string" && listId.startsWith("keys:") ? listId.slice("keys:".length) : "";
    return isWorkspaceId(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * One folder can have two paths, a link and its real place, and they can give it two names. Its keys work under one of
 * them: the real place when the key list names that one, otherwise the path as given. The list is only a hint here;
 * every use of a key checks its signature and its name. A link that gives no other name leaves the path as it is.
 */
export function workspacePathForKeys(path: string): string {
  const given = resolve(path);
  try {
    const real = realpathSync(given), id = workspaceIdFromDirectory(real);
    if (id === workspaceIdFromDirectory(given)) return given;
    return keyRevocationListWorkspaceId(readContainedOrNull(real, LIST_REL, MAX_REVOCATION_LIST_BYTES) ?? undefined) === id ? real : given;
  } catch {
    return given;
  }
}
