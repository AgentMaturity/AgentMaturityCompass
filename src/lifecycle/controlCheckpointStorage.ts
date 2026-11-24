import { lstatSync, realpathSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { isWithin, physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { sha256Hex } from "../utils/hash.js";
import type { SignedControlKind } from "./signedControlJournalRecords.js";
import { writeFileAtomic } from "../utils/fs.js";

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

function requireCheckpointMigration(root: string, home: string, workspace: string): void {
  if (!home.trim()) return;
  const prior = resolve(home, ".amc", "control-checkpoints");
  if (root === prior) return;
  const digest = sha256Hex(resolvedWorkspacePath(workspace));
  // A workspace can lose every local copy of a control. Check only its exact old address for metadata.
  // Never select, enumerate or read records from the old store implicitly.
  if ((lstatSync(join(prior, digest), { throwIfNoEntry: false })
    || lstatSync(join(prior, "shards", ...digestShards(digest)), { throwIfNoEntry: false }))
    && root !== physicalPathWithMissingSuffix(prior)) {
    throw new Error("Existing checkpoint history is under the previous home. Migrate the store offline or set AMC_CONTROL_CHECKPOINT_DIR to the previous root.");
  }
}

/** Consult the current environment even if the journal was imported before AMC_HOME was set. */
export function controlCheckpointRoot(env: NodeJS.ProcessEnv = process.env, workspace?: string): string {
  const explicit = env.AMC_CONTROL_CHECKPOINT_DIR?.trim();
  if (explicit) return physicalPathWithMissingSuffix(explicit);
  const amcHome = env.AMC_HOME?.trim();
  const home = env.HOME ?? homedir();
  if (amcHome) {
    const root = physicalPathWithMissingSuffix(join(amcHome, "control-checkpoints"));
    if (workspace) requireCheckpointMigration(root, home, workspace);
    return root;
  }
  if (!home.trim()) throw new Error("Cannot locate the checkpoint store. Set AMC_HOME or AMC_CONTROL_CHECKPOINT_DIR.");
  return physicalPathWithMissingSuffix(join(home, ".amc", "control-checkpoints"));
}

// A missing component is a fresh store. An unreadable component must never look like an empty history.
function existingDirectory(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (stat.isSymbolicLink()) throw new Error("Checkpoint shard symlinks are refused.");
  if (!stat.isDirectory()) throw Object.assign(new Error("Checkpoint storage requires a directory."), { code: "ENOTDIR" });
  return true;
}

export function checkpointDirectory(governed: string, kind: SignedControlKind, fanout: 4096 | 16 = 4096): string {
  const root = controlCheckpointRoot(process.env, governed);
  const physicalWorkspace = physicalPathWithMissingSuffix(governed);
  // Keep the historical default refusal when the workspace governs HOME itself. The operator can name
  // an external checkpoint volume explicitly. This check never opens the obsolete default checkpoint store.
  const fallbackHome = homedir().trim();
  const governsHome = !process.env.AMC_CONTROL_CHECKPOINT_DIR?.trim() && process.env.AMC_HOME?.trim()
    && fallbackHome && isWithin(physicalWorkspace, physicalPathWithMissingSuffix(fallbackHome));
  if (governsHome || isWithin(physicalWorkspace, root)) {
    throw new SignedControlJournalError(
      `${governsHome ? "With an implicit checkpoint root, HOME" : "Control checkpoint root " + root} must be outside the governed workspace ${governed}. Set AMC_CONTROL_CHECKPOINT_DIR to a directory outside the workspace.`
    );
  }
  const digest = sha256Hex(governed);
  const parts = fanout === 16 ? [...digest] : digestShards(digest);
  const hasRoot = existingDirectory(root);
  const hasLegacy = hasRoot && existingDirectory(join(root, digest));
  if (hasLegacy && lstatSync(join(root, "shards", ...parts), { throwIfNoEntry: false })) {
    throw new Error("Both legacy and sharded checkpoint histories exist for this workspace.");
  }
  const segments = hasLegacy ? [digest, kind] : ["shards", ...parts, kind];
  const dir = join(root, ...segments);
  if (hasRoot) {
    let cursor = root;
    for (const part of segments) {
      cursor = join(cursor, part);
      if (!existingDirectory(cursor)) break;
    }
  }
  if (isWithin(root, physicalWorkspace) && isWithin(physicalWorkspace, physicalPathWithMissingSuffix(dir))) {
    throw new SignedControlJournalError("Checkpoint directory must be outside the governed workspace.");
  }
  return dir;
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
