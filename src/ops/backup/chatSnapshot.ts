import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { withBlobIndexLock } from "../../keys/blobIndexState.js";
import { verifyBlobIndexChain } from "../../storage/blobs/blobStore.js";
import { NativeTaskDescriptors } from "../../studio/nativeTaskDescriptors.js";
import { backupFileState, sameBackupFile } from "./backupOutput.js";
import { collectFiles } from "./backupInputs.js";
import { BACKUP_BUSY } from "./backupLimits.js";
import type { BackupManifest } from "./backupSchema.js";
import { backupSelection } from "./backupSelection.js";

const index = ".amc/blobs/index.jsonl";
const signature = index + ".sig";
const payload = /^\.amc\/blobs\/(?:blob_[a-z2-7]{26}\.blob|[a-f0-9]{64}\.txt)$/;
const task = /^\.amc\/studio-native-tasks\/([a-f0-9]{64})\.json$/;
type States = Map<string, ReturnType<typeof backupFileState>>;

/** A payload is published before its row. Select again after SQLite has fixed the point in time.
 * Only add files allowed by the original policy. Never reselect a rule, key or existing payload. */
export function captureChatFiles(workspace: string, selected: string[], include: string[], exclude: string[], references: readonly string[], live = true): {
  files: string[]; captured: States; checkedTogether: (path: string) => boolean; later: (path: string) => boolean; assertIndex: () => void;
  omittedRecordFiles: BackupManifest["omittedRecordFiles"];
} {
  const paths = new Set(selected);
  const captured: States = new Map();
  const managed = paths.has(index) || references.some(path => path.endsWith(".blob"));
  const capture = () => {
    for (const path of collectFiles(workspace, include, exclude)) {
      if (managed && (payload.test(path) || path === index || path === signature)) paths.add(path);
      else if (payload.test(path) && path.endsWith(".txt")) paths.add(path);
    }
    for (const path of [index, signature]) {
      if (paths.has(path)) captured.set(join(workspace, path), backupFileState(join(workspace, path)));
    }
  };
  // Earlier folders stay closed. Their private snapshot and the original selection must both stay current.
  if (live && managed) withBlobIndexLock(workspace, capture);
  else if (live) capture();
  const selection = backupSelection(include, exclude);
  let missing = 0, excluded = 0;
  for (const path of references) {
    if (paths.has(path)) continue;
    if (selection.selects(path)) missing++;
    else excluded++;
  }
  const omittedRecordFiles = missing || excluded ? { missing, excluded } : undefined;
  const first = captured.get(join(workspace, index)), seal = captured.get(join(workspace, signature));
  const paired = Boolean(first && seal);
  const assertIndex = (): void => {
    if (!first || !seal) return;
    withBlobIndexLock(workspace, () => {
      const now = backupFileState(join(workspace, index)), signed = backupFileState(join(workspace, signature));
      if (sameBackupFile(first, now) && sameBackupFile(seal, signed)) return;
      if (!now || !signed || first.mode !== now.mode || seal.mode !== signed.mode || now.bytes.length <= first.bytes.length ||
        !now.bytes.subarray(0, first.bytes.length).equals(first.bytes) || !verifyBlobIndexChain(workspace).ok) {
        throw new Error("The signed file list changed. Check the records before making another copy.");
      }
    });
  };
  const later = (path: string): boolean => {
    if (!live) return false;
    const id = task.exec(path)?.[1];
    if (id) {
      try { if (new NativeTaskDescriptors(workspace).read(id)) return true; }
      catch { /* A changed task needs its own valid signature. */ }
      throw new Error("A signed chat changed. Check the records before making another copy.");
    }
    return (payload.test(path) && !paths.has(path)) ||
      ((path === index || path === signature) && (paired || !paths.has(path)));
  };
  // A second read outside this lock can see a different pair during a valid append.
  const checkedTogether = (path: string) => paired && captured.has(path);
  return { files: [...paths].sort((a, b) => a.localeCompare(b)), captured, checkedTogether, later, assertIndex, omittedRecordFiles };
}

/** Let Studio serve other requests between batches. The caller checks the original inputs before signing and publication. */
export async function captureFiles(paths: readonly string[], initial: States, background: boolean): Promise<States> {
  const original = new Map(initial);
  const records = (path: string): boolean => /[\\/]\.amc[\\/](?:blobs|records)[\\/]/.test(path);
  // Pin every control before the first yield, even if a large directory comes first.
  const ordered = background ? [...paths.filter(path => !records(path)), ...paths.filter(records)] : paths;
  for (const [i, path] of ordered.entries()) {
    if (background && i > 0 && i % 128 === 0 && records(path)) await setImmediate();
    if (original.has(path)) continue;
    try { original.set(path, backupFileState(path)); }
    catch (error) {
      if (error instanceof Error && /member changed .*read/.test(error.message)) throw new Error(BACKUP_BUSY);
      throw error;
    }
  }
  return original;
}
