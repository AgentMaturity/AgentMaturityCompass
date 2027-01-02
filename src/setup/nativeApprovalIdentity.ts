import { constants, openSync, closeSync, fstatSync } from "node:fs";
import { readBoundedBytes } from "../utils/fs.js";
import { activeUserRecord, verifyTrackedSessionToken } from "../auth/authApi.js";
import { OWN_PASSWORD_NEEDED, ownPasswordHere } from "../auth/firstPassword.js";

/** A secret token from a private regular file (0600, owned by this user, no symlink); never logged. */
export function readPrivateTokenFile(path: string, label: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`${label} must be a regular file`);
    if (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())) throw new Error(`${label} file must be private to its owner (0600)`);
    const bytes = readBoundedBytes(fd, 16_384);
    if (bytes === null || bytes.length === 0) throw new Error(`${label} file is empty or exceeds its size limit`);
    const token = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
    bytes.fill(0);
    return token;
  } finally { closeSync(fd); }
}

/** Read an existing authenticated session; never mint an identity or infer a role. The token is a live credential: keep it in memory only. */
export function readNativeApprovalSession(workspace: string, tokenFile: string, acceptScope?: "a4_comment") {
  const token = readPrivateTokenFile(tokenFile, "Approval session token");
  const verified = verifyTrackedSessionToken({ workspace, token, acceptScope });
  if (verified.error === OWN_PASSWORD_NEEDED && verified.payload) throw new Error(ownPasswordHere(activeUserRecord(workspace, verified.payload.userId) ?? verified.payload));
  if (!verified.ok || verified.payload === null) throw new Error("An active tracked workspace login is required; the approval session is missing, expired, revoked or untrusted");
  return { token, payload: verified.payload };
}

export function readNativeApprovalActor(workspace: string, tokenFile: string) {
  const { payload } = readNativeApprovalSession(workspace, tokenFile);
  return { userId: payload.userId, username: payload.username, roles: [...payload.roles], expiresTs: payload.expiresTs };
}

/**
 * The signed-in user a CLI command acts as. A typed identity flag may only restate that user (id or username), so a
 * typed name never decides who is recorded or who the separation-of-duties rule refuses.
 */
export function readStatedSessionActor(workspace: string, input: { command: string; sessionTokenFile?: string; flag: string; typed?: string }) {
  if (!input.sessionTokenFile) throw new Error(`${input.command} requires --session-token-file; create one with: amc approvals login --username <name> --token-file <file>`);
  const actor = readNativeApprovalActor(workspace, input.sessionTokenFile);
  if (input.typed !== undefined && input.typed !== actor.userId && input.typed !== actor.username) throw new Error(`${input.flag} does not match the signed-in user`);
  return actor;
}
