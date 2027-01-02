import { copyFileSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { signingKeyId } from "../../keys/algorithmPolicy.js";
import { getSigningPublicKeyPem } from "../../keys/signingKeys.js";
import { assertStorageAdmission, checkStorageForCopy } from "../../residency/checkEgress.js";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../../utils/fs.js";
import { sha256Hex } from "../../utils/hash.js";
import { isWithin, physicalPathWithMissingSuffix } from "../../utils/pathSafety.js";
import { resourceCopyOwner } from "./backupResourceCopies.js";
import { backupSelection } from "./backupSelection.js";
import type { BackupManifest } from "./backupSchema.js";
import { canonicalize } from "../../utils/json.js";
import { checkSqliteSources, type snapshotSqliteFiles } from "./sqliteSnapshot.js";

export function packageVersion(workspace: string): string {
  const pkgPath = join(workspace, "package.json");
  if (!pathExists(pkgPath)) {
    return "unknown";
  }
  try {
    const parsed = JSON.parse(readUtf8(pkgPath)) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : "unknown";
  } catch {
    return "unknown";
  }
}

// These are process ownership tokens. Restoring them would claim locks on behalf of a different host.
// Restrict both the directory and the queue entry shape so a similarly named business file is still selected.
const studioLocks = [
  /^\.(?:blob-index|human-action-log|users-config|org-auditor-pairs)$/,
  /^studio\/\.(?:agent-tokens|bootstrap-token|console-snapshot|pairing-codes|runtime)$/,
  /^studio\/operator-factors\/\.operator$/,
  /^studio\/operator-links\/\.[0-9a-f]{64}$/,
  /^studio-native-tasks\/\.admission$/,
  /^(?:agents\/[^/]+\/)?enforce\/resources\/\.lifecycle$/,
  /^transparency\/\.workspace-transparency$/,
  /^residency\/legal-holds\/\.holds$/
];
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
// writeFileAtomic and writeContained publish these by rename. Only the published record belongs in a copy.
const pendingRecord = /^\.amc\/(?:blobs|studio-native-tasks)\/\.(?:[0-9a-f]{12}|[0-9a-f]{16})\.tmp$/;
const chatLock = new RegExp(`^\\.amc/(?:studio-native-tasks/\\.runtime-|program-chats/\\.chat-)[a-f0-9]{64}\\.(?:lock|${uuid}(?:\\.reap-[0-9]+-${uuid})?\\.json)$`);
const lockSuffix = new RegExp(`(?:\\.lock|-locks/${uuid}(?:\\.reap-[0-9]+-${uuid})?\\.json)$`);
function isWriterLock(root: string, path: string): boolean {
  if (chatLock.test(path)) return true;
  const suffix = lockSuffix.exec(path);
  if (!suffix) return false;
  const a4 = /^(?:(.+)\/)?a4-projects\/\.(?:a4-vault|a4-requests|project-a4p_[0-9a-f]{32})$/.exec(path.slice(0, suffix.index));
  // Preserve similarly named customer files outside a workspace.
  if (a4 && (!a4[1] || lstatSync(join(root, a4[1], ".amc"), { throwIfNoEntry: false })?.isDirectory())) return true;
  // Each selected .amc tree is a distinct workspace, as in manifestSources below.
  const name = "/" + path.slice(0, suffix.index);
  const directory = name.lastIndexOf("/.amc/");
  return directory !== -1 && studioLocks.some(pattern => pattern.test(name.slice(directory + "/.amc/".length)));
}

export function collectFiles(root: string, include: string[], exclude: string[]): string[] {
  const out = new Set<string>();
  const selection = backupSelection(include, exclude);
  const isExcluded = (rel: string): boolean => selection.excludes(rel) || /(?:^|\/)\.amc\/audit\/reviews(?:\/|$)/.test(rel) ||
    rel.split("/").some(segment => segment.startsWith(".amc-backup-scratch-"));

  const walk = (relDir: string): void => {
    const fullDir = join(root, relDir);
    if (!pathExists(fullDir)) {
      return;
    }
    for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
      if (entry.name.includes("\\")) throw new Error("backup inputs changed while preparing. A filename contains an ambiguous path separator.");
      const rel = relDir.length > 0 ? join(relDir, entry.name) : entry.name;
      const relNorm = rel.replaceAll("\\", "/");
      if (isExcluded(relNorm)) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(rel);
      } else if (entry.isFile() && !pendingRecord.test(relNorm) && !isWriterLock(root, relNorm)) {
        out.add(relNorm);
      }
    }
  };
  const physicalRoot = physicalPathWithMissingSuffix(root);
  for (const clean of selection.roots) {
    if (isExcluded(clean)) continue;
    const selected = physicalPathWithMissingSuffix(join(root, clean));
    if (!isWithin(physicalRoot, selected)) {
      throw new Error("backup includes must stay within the physical workspace");
    }
    // A nested alias would change ownership, exclusion and lock checks while preserving containment.
    if (selected !== join(physicalRoot, clean)) throw new Error("backup includes cannot alias a different directory");
    walk(clean);
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

export function copySelectedFiles(params: {
  sourceRoot: string;
  destinationRoot: string;
  files: string[];
  snapshots: ReturnType<typeof snapshotSqliteFiles>;
  captured?: ReadonlyMap<string, { bytes: Buffer; mode: number } | null>;
}): void {
  for (const rel of params.files) {
    const source = join(params.sourceRoot, rel);
    const dest = join(params.destinationRoot, rel);
    ensureDir(dirname(dest));
    const snapshot = params.snapshots.get(rel) ?? params.captured?.get(source);
    if (snapshot) writeFileAtomic(dest, snapshot.bytes, snapshot.mode);
    else copyFileSync(source, dest);
  }
}

/** The backed-up evidence database's digest: its consistent snapshot when it was snapshotted. */
export function evidenceSnapshotSha(workspace: string, snapshots: ReturnType<typeof snapshotSqliteFiles>): string | null {
  const snapshot = snapshots.get(".amc/evidence.sqlite");
  if (snapshot) return sha256Hex(snapshot.bytes);
  const live = join(workspace, ".amc", "evidence.sqlite");
  return pathExists(live) ? sha256Hex(readFileSync(live)) : null;
}

function manifestSources(workspace: string, files: readonly string[]): string[] {
  const roots = new Set([workspace]);
  const projectOwners = new Set<string>();
  const nested = new Map<string, Set<string>>();
  for (const path of files) {
    if (isAbsolute(path) || path.split("/").includes("..")) throw new Error("backup manifest contains an invalid source path");
    const dir = path.split("/");
    for (let i = 1; i < dir.length - 1; i++) {
      if (dir[i] === "a4-projects" || dir[i] === "a4-releases") projectOwners.add(dir.slice(0, i).join("/"));
      if (dir[i] !== ".amc") continue;
      const folder = dir.slice(0, i).join("/");
      if (!nested.has(folder)) nested.set(folder, new Set());
      nested.get(folder)!.add(dir.slice(i).join("/"));
    }
  }
  // Selecting a team's projects or releases also selects its storage and hold obligations,
  // even if the policy deliberately omits every file in that team's .amc directory.
  for (const folder of projectOwners) {
    const owner = join(workspace, folder);
    const marker = lstatSync(join(owner, ".amc"), { throwIfNoEntry: false });
    if (!marker) continue;
    if (!marker.isDirectory()) throw new Error("backup workspace has an invalid .amc directory");
    roots.add(owner);
  }
  for (const [folder, selected] of nested) {
    roots.add(resourceCopyOwner(workspace, folder, selected) ?? join(workspace, folder));
  }
  return [...roots].sort();
}

export function captureManifestSources(workspace: string, files: readonly string[], beforeUpdate = false): NonNullable<BackupManifest["sourceWorkspaces"]> {
  return manifestSources(realpathSync(workspace), files).map(path => {
    if (realpathSync(path) !== path) throw new Error("backup workspace source aliases another path");
    if (beforeUpdate) checkStorageForCopy(path);
    else assertStorageAdmission(path);
    const ledgerKeyId = signingKeyId(getSigningPublicKeyPem(path, "ledger-row"));
    if (!ledgerKeyId) throw new Error("backup workspace has no identifiable ledger key");
    return { path, ledgerKeyId };
  });
}

/** Keep live WAL appends, but never silently accept a different database, ledger key or authority. */
export function checkBackupSources(workspace: string, files: readonly string[], snapshots: ReturnType<typeof snapshotSqliteFiles>,
    expected: NonNullable<BackupManifest["sourceWorkspaces"]>, beforeUpdate = false) {
  checkSqliteSources(workspace, snapshots);
  if (canonicalize(expected) !== canonicalize(captureManifestSources(workspace, files, beforeUpdate))) {
    throw new Error("backup inputs changed while preparing. Check the source workspaces.");
  }
}
