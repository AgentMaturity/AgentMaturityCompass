import { randomBytes } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { secretEquals } from "../utils/secretEquals.js";

const HOUR = 3_600_000;
const FILE = ".amc/studio/admin.token";
const META = FILE + ".meta.json";
const VALID = /^[a-f0-9]{64}$/;
type Authority = { token: string; issuedTs: number; expiresTs: number };

function stored(workspace: string, warn = false): Authority | null {
  const token = readContainedOrNull(workspace, FILE, 512)?.toString("utf8").trim();
  if (token === undefined) return null;
  if (!VALID.test(token)) {
    if (warn) process.stderr.write("Replaced a malformed .amc/studio/admin.token\n");
    return null;
  }
  if (process.platform !== "win32") {
    const owner = lstatSync(join(workspace, FILE));
    if ((owner.mode & 0o077) || owner.uid !== process.geteuid?.()) return null;
  }
  const raw = readContainedOrNull(workspace, META, 1024);
  if (!raw) return null; // A credential from before expiry was enforced is never extended.
  let meta;
  try { meta = JSON.parse(raw.toString("utf8")); }
  catch { return null; }
  if (meta?.v !== 1 || !secretEquals(meta.digest, sha256Hex(token)) ||
      !Number.isSafeInteger(meta.issuedTs) || meta.expiresTs !== meta.issuedTs + HOUR ||
      Date.now() < meta.issuedTs) return null;
  return { token, issuedTs: meta.issuedTs, expiresTs: meta.expiresTs };
}

function current(workspace: string, warn = false): Authority | null {
  const pass = stored(workspace, warn);
  return pass && Date.now() < pass.expiresTs ? pass : null;
}

/** Only for the local listener challenge. Recognizing Studio lasts beyond the pass's hour. */
export function listenerSecret(workspace: string): string | null {
  try { return stored(workspace)?.token ?? null; }
  catch { return null; }
}

function issue(workspace: string, rotate: boolean): Authority {
  return withControlFileLock({ root: ensureContainedDir(workspace, ".amc/studio"), name: "bootstrap-token", operation: () => {
    const existing = rotate ? null : current(workspace, true);
    if (existing) return existing;
    const token = randomBytes(32).toString("hex");
    const issuedTs = Date.now(), expiresTs = issuedTs + HOUR;
    writeContained(workspace, FILE, token + "\n", 0o600);
    writeContained(workspace, META, JSON.stringify({ v: 1, digest: sha256Hex(token), issuedTs, expiresTs }), 0o600);
    return { token, issuedTs, expiresTs };
  } });
}

/** True for a pass that AMC wrote and that reached its end. That is what a pass does after an hour, and nothing is wrong. */
export function adminTokenRanOut(workspace: string): boolean {
  try {
    const token = readContainedOrNull(workspace, FILE, 512)!.toString("utf8").trim();
    const meta = JSON.parse(readContainedOrNull(workspace, META, 1024)!.toString("utf8")) as { digest: string; issuedTs: number; expiresTs: number };
    return secretEquals(meta.digest, sha256Hex(token)) && meta.expiresTs === meta.issuedTs + HOUR && Date.now() >= meta.expiresTs;
  } catch { return false; }
}

export function rotateAdminToken(workspace: string) {
  const { issuedTs, expiresTs } = issue(workspace, true);
  return { issuedTs, expiresTs };
}

export function ensureAdminToken(workspace: string): string {
  return issue(workspace, false).token;
}

export function readAdminToken(workspace: string): string {
  const active = current(workspace);
  if (!active) throw new Error("Studio admin token missing, expired or invalid. Run amc studio rotate-admin-token.");
  return active.token;
}

/** Use the same live authority on initial authentication and all later pre-publish checks.
 * Embedded servers can also supply an ephemeral credential without a Studio workspace token. */
export function studioAdminAuthority<T extends { workspace: string; token: string }>(input: T) {
  const workspace = input.workspace;
  const issuedTs = Date.now(), expiresTs = issuedTs + HOUR;
  const onDisk = (): boolean => existsSync(join(workspace, FILE)) || existsSync(join(workspace, META));
  // Once Studio has used a workspace pass, it never goes back to an embedded one.
  let managed = onDisk();
  const usesWorkspace = (): boolean => managed ||= onDisk();
  const active = (): Authority | null => {
    try {
      if (usesWorkspace()) return current(workspace);
      return Date.now() >= issuedTs && Date.now() < expiresTs ? { token: input.token, issuedTs, expiresTs } : null;
    } catch { return null; }
  };
  const options = new Proxy(input, { get: (target, field) => field === "token" ? active()?.token ?? "" : Reflect.get(target, field) });
  return { options, active, listener: (): string | null => usesWorkspace() ? listenerSecret(workspace) : input.token };
}
