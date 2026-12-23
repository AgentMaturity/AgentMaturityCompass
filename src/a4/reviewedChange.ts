import { randomUUID, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { z } from "zod";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { getVaultSecret, setVaultSecret, vaultStatus } from "../vault/vault.js";
import { getMode } from "../mode/mode.js";
import { writeStudioAuditEvent } from "../studio/studioAudit.js";
import { a4Fail } from "./a4RouterError.js";

export const applyRequest = z.strictObject({ action: z.literal("apply"), reviewId: z.string().uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/) });
export interface ReviewFile {
  path: string; operation: string; beforeSha256: string | null; afterSha256: string | null; diff: string;
}
export interface ChangePlan {
  display: { files: ReviewFile[]; warnings: string[] } & Record<string, unknown>;
  identities: unknown;
  publish: (check: () => void) => Promise<unknown>;
}
interface Owner { workspace: string; actorId: string; session: string; kind: "watch" | "channels" | "program"; check: () => void }
interface Pending { workspaceId: string; plan: ChangePlan; digest: string; expiresTs: number; scope: string; timer: NodeJS.Timeout }
const reviews = new Map<string, Pending>();
const busy = new Set<string>();
const scope = (owner: Owner) => sha256Hex(canonicalize([owner.workspace, owner.actorId, owner.session, owner.kind]));
export function changed(): never { throw a4Fail(409, "REVIEW_CHANGED", "It changed while you were reading. Open it again."); }
export function invalid(): never { throw a4Fail(400, "INPUT_INVALID", "Check the highlighted entry."); }
export function incomplete(): never { throw a4Fail(503, "WRITE_INCOMPLETE", "Check the saved settings before trying again."); }
export function checkOwnerMode(workspace: string): void {
  if (getMode(workspace) !== "owner") throw a4Fail(403, "AGENT_MODE", "Open AMC in owner mode.");
  if (!vaultStatus(workspace).unlocked) throw a4Fail(423, "LOCKED", "Unlock AMC before changing settings.");
}

export async function preview(owner: Owner, prepare: (id: string) => Promise<ChangePlan>): Promise<Record<string, unknown>> {
  owner.check();
  if (reviews.size >= 64) throw a4Fail(429, "SLOW_DOWN", "Wait a few minutes before trying again.");
  const workspaceId = directoryId(owner.workspace);
  const reviewId = randomUUID();
  const plan = await prepare(reviewId);
  owner.check();
  if (directoryId(owner.workspace) !== workspaceId) changed();
  const expiresTs = Date.now() + 300_000;
  const view = { reviewId, expiresTs, ...plan.display };
  const digest = sha256Hex(canonicalize([view, plan.identities, scope(owner)]));
  const timer = setTimeout(() => reviews.delete(reviewId), 300_000);
  timer.unref();
  reviews.set(reviewId, { workspaceId, plan, digest, expiresTs, scope: scope(owner), timer });
  return { ...view, digest };
}

export function takeReview(owner: Owner, request: Pick<z.infer<typeof applyRequest>, "reviewId" | "digest">): { plan: ChangePlan; check: () => void; checkWorkspace: () => void } {
  const { reviewId, digest } = request;
  const pending = reviews.get(reviewId);
  if (!pending || pending.scope !== scope(owner)) return changed();
  clearTimeout(pending.timer);
  reviews.delete(reviewId);
  const checkWorkspace = () => {
    try { if (directoryId(owner.workspace) !== pending.workspaceId) changed(); }
    catch { changed(); }
  };
  const check = () => {
    checkWorkspace();
    owner.check();
    if (pending.digest !== digest || pending.expiresTs <= Date.now()) changed();
  };
  check();
  return { plan: pending.plan, check, checkWorkspace };
}

export async function applyReview(owner: Owner, request: z.infer<typeof applyRequest>): Promise<unknown> {
  const { reviewId, digest } = request;
  const { plan, check, checkWorkspace } = takeReview(owner, request);
  const root = realpathSync(owner.workspace);
  if (busy.has(root)) return changed();
  busy.add(root);
  let result = "refused";
  try {
    const value = await plan.publish(check);
    result = "saved";
    return value;
  } finally {
    busy.delete(root);
    checkWorkspace();
    try {
      writeStudioAuditEvent({ workspace: root, auditType: "CONNECTION_CHANGED",
        payload: { reviewId, digest, kind: owner.kind, actorId: owner.actorId, at: Date.now(), result } });
    } catch { incomplete(); }
  }
}

function parents(path: string): string[] {
  const result = [];
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) result.unshift(dir);
  return result;
}

export function directoryId(path: string): string {
  if ((process.env.AMC_HOME && (path === resolve(process.env.AMC_HOME) || path.startsWith(resolve(process.env.AMC_HOME) + "/")))
      || path !== resolve(path) || path === dirname(path) || path === homedir() || /[\x00-\x1f\x7f]/.test(path)
      || /(?:^|\/)\.amc(?:\/|$)/i.test(path) || realpathSync(path) !== path) return invalid();
  const uid = process.getuid?.();
  for (const dir of [...parents(path), path]) {
    const stat = lstatSync(dir);
    const sticky = dir !== path && stat.uid === 0 && (stat.mode & 0o1000);
    if (!stat.isDirectory() || (stat.uid !== uid && !(dir !== path && stat.uid === 0)) || ((stat.mode & 0o022) && !sticky)) invalid();
  }
  const stat = lstatSync(path);
  return [stat.dev, stat.ino, stat.mode, stat.uid].join("/");
}

export function fileState(root: string, path: string, privateValue = false): string {
  if (!resolve(path).startsWith(resolve(root) + "/")) invalid();
  return canonicalize([...parents(path).filter(dir => dir.startsWith(root)), path].map(name => {
    const stat = lstatSync(name, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.uid !== process.getuid?.() || (stat.mode & 0o022) ||
        (name === path ? !stat.isFile() || stat.nlink !== 1 || stat.size > 4_194_304 : !stat.isDirectory())) invalid();
    return [name, stat.dev, stat.ino, stat.mode, ...(name === path ? [stat.ctimeMs, privateValue ? null : sha256Hex(readFileSync(name))] : [])];
  }));
}

// Private originals stay encrypted even in the owner's backup directory. No lease or channel credential belongs here.
export function archive(workspace: string, id: string, data: unknown): string {
  const dir = join(workspace, ".amc", "connection-history", id);
  fileState(workspace, join(dir, "original"));
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const key = randomBytes(32), iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const bytes = Buffer.concat([iv, cipher.update(JSON.stringify(data)), cipher.final(), cipher.getAuthTag()]);
  setVaultSecret(workspace, "connection-history/" + id, key.toString("base64"), null);
  writeFileSync(join(dir, "original"), bytes, { mode: 0o600, flag: "wx" });
  return sha256Hex(bytes);
}

export function original(workspace: string, id: string, digest: string): unknown {
  const path = join(workspace, ".amc", "connection-history", z.string().uuid().parse(id), "original");
  fileState(workspace, path);
  const bytes = readFileSync(path);
  if (sha256Hex(bytes) !== digest) return changed();
  const key = getVaultSecret(workspace, "connection-history/" + id);
  if (!key) return incomplete();
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64"), bytes.subarray(0,12));
  decipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)), decipher.final()]).toString("utf8")) as unknown;
}
