import { lstatSync, mkdirSync, realpathSync, unlinkSync } from "node:fs";
import { stateRootEnv, stateRootHome } from "../utils/machineStateRoots.js";
import { basename, dirname, join, resolve } from "node:path";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { isWithin, physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { sha256Hex } from "../utils/hash.js";
import type { SignedControlKind } from "./signedControlJournalRecords.js";
import { ensureDir, writeFileAtomic } from "../utils/fs.js";
import { noteCheckPassWrite } from "../utils/checkPass.js";

export class SignedControlJournalError extends Error {
  readonly code = "INTEGRITY" as const;

  constructor(message: string) {
    super(message);
    this.name = "SignedControlJournalError";
  }
}

const digestShards = (digest: string): string[] => digest.match(/.{1,3}/g)!;

export function resolvedWorkspacePath(workspace: string): string {
  const absolute = resolve(workspace);
  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}

function accountHome(env: NodeJS.ProcessEnv): string {
  const home = process.platform === "win32" ? stateRootHome() : env.HOME ?? stateRootHome();
  if (!home.trim()) throw new Error("Cannot identify the previous account home for control checkpoints. Set AMC_CONTROL_CHECKPOINT_DIR to the existing store.");
  return home;
}

/** Consult the current environment even if the journal was imported before AMC_HOME was set. */
export function controlCheckpointRoot(given: NodeJS.ProcessEnv = process.env, workspace?: string): string {
  const env = stateRootEnv(given);
  const explicit = env.AMC_CONTROL_CHECKPOINT_DIR?.trim();
  if (explicit) return physicalPathWithMissingSuffix(explicit);
  const prior = physicalPathWithMissingSuffix(join(accountHome(env), ".amc", "control-checkpoints"));
  const amcHome = env.AMC_HOME?.trim();
  if (!amcHome) return prior;
  const preferred = physicalPathWithMissingSuffix(join(amcHome, "control-checkpoints"));
  if (workspace && preferred !== prior) {
    const governed = resolvedWorkspacePath(workspace);
    const digest = sha256Hex(governed);
    const parts = digestShards(digest);
    const accountAddress = existingWorkspaceAddress(prior, digest, parts);
    if (accountAddress) {
      if (existingWorkspaceAddress(preferred, digest, parts)) {
        throw new Error("Both account-home and AMC_HOME control checkpoint histories exist for this workspace. Reconcile the copies offline.");
      }
      noteRetainedAccountHome(governed, { workspacePathSha256: digest, accountRootSha256: sha256Hex(prior), amcHomeRootSha256: sha256Hex(preferred) });
      return prior;
    }
  }
  return preferred;
}

const accountHomeNotices = new Set<string>();

function noteRetainedAccountHome(workspace: string, detail: { workspacePathSha256: string; accountRootSha256: string; amcHomeRootSha256: string }): void {
  const key = detail.workspacePathSha256;
  if (accountHomeNotices.has(key)) return;
  accountHomeNotices.add(key);
  const auditType = "CONTROL_CHECKPOINT_LEGACY_HOME_RETAINED";
  const end = process.argv.indexOf("--");
  const json = process.argv.slice(2, end < 0 ? undefined : end).includes("--json");
  process.stderr.write(json ? `${auditType}: Using this workspace's existing account-home checkpoint store. ${JSON.stringify(detail)}\n`
    : "AMC still uses the saved checkpoints in your home folder for this workspace.\n");
  try {
    appendOpsAuditEvent({ workspace, auditType, severity: "LOW", payload: detail });
  } catch (error) {
    // Keep verified checkpoints available even if the workspace ledger cannot accept this notice.
    process.stderr.write(json ? `${auditType}_AUDIT_FAILED ${JSON.stringify({ ...detail, error: String(error) })}\n`
      : "AMC could not record where it found the checkpoints. Check that AMC can write to this folder.\n");
  }
}

// A missing component is a fresh store. An unreadable component must never look like an empty history.
function existingDirectory(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (stat.isSymbolicLink()) throw new Error("Checkpoint shard symlinks are refused.");
  if (!stat.isDirectory()) throw Object.assign(new Error("Checkpoint storage requires a directory."), { code: "ENOTDIR" });
  return true;
}

function existingAddress(base: string, segments: readonly string[]): string | undefined {
  let path = base;
  if (!existingDirectory(path)) return undefined;
  for (const part of segments) {
    path = join(path, part);
    if (!existingDirectory(path)) return undefined;
  }
  return path;
}

function existingWorkspaceAddress(root: string, digest: string, parts: string[]): string | undefined {
  const addresses = [
    existingAddress(root, [digest]),
    existingAddress(root, ["shards", ...parts]),
    existingAddress(root + ".shards", parts)
  ].filter(address => address !== undefined);
  if (addresses.length > 1) throw new Error("Multiple control checkpoint histories exist for this workspace. Reconcile the copies offline.");
  return addresses[0];
}

function assertOutsideWorkspace(physicalWorkspace: string, path: string, anchor = dirname(path)): void {
  if (isWithin(physicalWorkspace, path) ||
    (isWithin(anchor, physicalWorkspace) && isWithin(physicalWorkspace, physicalPathWithMissingSuffix(path)))) {
    throw new SignedControlJournalError(`Control checkpoint root ${path} must be outside the governed workspace ${physicalWorkspace}. Set AMC_CONTROL_CHECKPOINT_DIR to a directory outside the workspace.`);
  }
}

function checkpointLocation(governed: string, kind: SignedControlKind, fanout: 4096 | 16) {
  const root = controlCheckpointRoot(process.env, governed);
  const physicalWorkspace = physicalPathWithMissingSuffix(governed);
  // Keep the historical default refusal when the workspace governs HOME itself. The operator can name
  // an external checkpoint volume explicitly.
  if (!process.env.AMC_CONTROL_CHECKPOINT_DIR?.trim() && process.env.AMC_HOME?.trim()) {
    assertOutsideWorkspace(physicalWorkspace, physicalPathWithMissingSuffix(accountHome(process.env)));
  }
  assertOutsideWorkspace(physicalWorkspace, root);
  const digest = sha256Hex(governed);
  const parts = fanout === 16 ? [...digest] : digestShards(digest);
  const address = existingWorkspaceAddress(root, digest, parts);
  const flat = join(root, digest);
  const base = address ?? flat;
  assertOutsideWorkspace(physicalWorkspace, base, dirname(root));
  const directory = join(base, kind);
  existingDirectory(directory);
  return { root, digest, parts, address, flat, directory, physicalWorkspace };
}

export function checkpointDirectory(governed: string, kind: SignedControlKind): string {
  return checkpointLocation(governed, kind, 4096).directory;
}

function noteShardFallback(workspace: string, root: string, digest: string, kind: SignedControlKind, code: string, phase: "attempt" | "published"): void {
  const auditType = "CONTROL_CHECKPOINT_SHARD_FALLBACK";
  const warning = phase === "attempt" ? "Trying the overflow directory after the flat checkpoint directory could not be created."
    : "Checkpoint written in the overflow directory. Older AMC versions cannot read this workspace's checkpoints there.";
  const detail = { workspacePathSha256: digest, rootSha256: sha256Hex(root), controlKind: kind, code, phase, warning };
  process.stderr.write(`${auditType}: ${warning} ${JSON.stringify(detail)}\n`);
  try {
    appendOpsAuditEvent({ workspace, auditType, severity: "HIGH", payload: detail });
  } catch (error) {
    if (phase === "attempt") throw new Error(`${auditType} could not be recorded; checkpoint unpublished.`, { cause: error });
    process.stderr.write(`${auditType}_AUDIT_FAILED: Checkpoint written, but the workspace ledger could not record the outcome. ${JSON.stringify(detail)}\n`);
  }
}

function assertSameVolume(root: string, overflowRoot: string, code: string, cause: unknown): void {
  // A root mounted as its own volume may have a sibling on an unrelated, transient filesystem.
  const overflowDevice = lstatSync(overflowRoot, { throwIfNoEntry: false })?.dev ?? lstatSync(dirname(overflowRoot)).dev;
  if (lstatSync(root).dev !== overflowDevice) {
    throw Object.assign(new Error("Checkpoint overflow is on a different filesystem. Choose an external checkpoint root whose sibling is on the same volume.", { cause }), { code });
  }
}

/** Reserve the flat address before any payload write. Retry in sibling shards only at the flat root's entry limit. */
export function prepareCheckpointWriteDirectory(workspace: string, kind: SignedControlKind, fanout: 4096 | 16 = 4096,
  onFallback?: (recordPublished: () => void) => void): string {
  const governed = resolvedWorkspacePath(workspace);
  const location = checkpointLocation(governed, kind, fanout);
  if (location.address) return location.directory;
  noteCheckPassWrite();
  ensureDir(location.root);
  try {
    mkdirSync(location.flat, { mode: 0o700 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const existing = checkpointLocation(governed, kind, fanout);
    if (existing.address && (code === "EEXIST" || code === "EMLINK" || code === "ENOSPC")) return existing.directory;
    if (code !== "EMLINK" && code !== "ENOSPC") throw error;
    const overflowRoot = location.root + ".shards";
    assertOutsideWorkspace(location.physicalWorkspace, overflowRoot);
    assertSameVolume(location.root, overflowRoot, code, error);
    const overflow = join(overflowRoot, ...location.parts);
    assertOutsideWorkspace(location.physicalWorkspace, overflow, dirname(location.root));
    noteShardFallback(governed, location.root, location.digest, kind, code, "attempt");
    mkdirSync(overflow, { recursive: true, mode: 0o700 });
    onFallback?.(() => noteShardFallback(governed, location.root, location.digest, kind, code, "published"));
  }
  return checkpointLocation(governed, kind, fanout).directory;
}

/** The checkpoint volume can be full. Put the failure on the workspace audit ledger and include it in process diagnostics. */
export function recordCheckpointFailure(workspace: string, controlKind: string, operation: string, cause: unknown): Error {
  const code = (cause as NodeJS.ErrnoException | null)?.code ?? "UNKNOWN";
  const detail = { controlKind, operation, code };
  const message = "CONTROL_CHECKPOINT_WRITE_FAILED " + JSON.stringify(detail);
  process.stderr.write(message + "\n");
  try {
    appendOpsAuditEvent({ workspace, auditType: "CONTROL_CHECKPOINT_WRITE_FAILED", severity: "CRITICAL", payload: detail });
  } catch (auditError) {
    process.stderr.write("CONTROL_CHECKPOINT_AUDIT_FAILED " + JSON.stringify(detail) + "\n");
    return Object.assign(new AggregateError([cause, auditError], message + " (workspace audit also failed)", { cause }), { code });
  }
  return Object.assign(new Error(message, { cause }), { code });
}

export function writeControlCheckpoint(workspace: string, kind: string, path: string, data: string | Uint8Array): void {
  try {
    writeFileAtomic(path, data, 0o600);
  } catch (error) {
    throw recordCheckpointFailure(workspace, kind, basename(path), error);
  }
}

export function removePendingCheckpoint(workspace: string, kind: string, path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    throw recordCheckpointFailure(workspace, kind, "remove pending.json", error);
  }
}
