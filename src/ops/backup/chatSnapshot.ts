import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { withBlobIndexLock } from "../../keys/blobIndexState.js";
import { visitEventRows } from "../../persistence/jsonl/jsonlEventLog.js";
import { isPayloadFile } from "../../storage/blobs/blobSchema.js";
import { verifyBlobIndexChain } from "../../storage/blobs/blobStore.js";
import { NativeTaskDescriptors } from "../../studio/nativeTaskDescriptors.js";
import { containedExists } from "../../utils/containedFs.js";
import { backupFileState, sameBackupFile } from "./backupOutput.js";
import { collectFiles } from "./backupInputs.js";
import { BACKUP_BUSY } from "./backupLimits.js";
import type { BackupManifest } from "./backupSchema.js";
import { backupSelection } from "./backupSelection.js";

const index = ".amc/blobs/index.jsonl";
const signature = index + ".sig";
const history = ".amc/jsonl/events.jsonl";
const task = /^\.amc\/studio-native-tasks\/([a-f0-9]{64})\.json$/;
type States = Map<string, ReturnType<typeof backupFileState>>;

/** Beside the SQLite store: a history of its own, or a saved text. */
export const holdsRecords = (path: string): boolean => path === history || isPayloadFile(path);

/** The files that a history outside SQLite names. A line that cannot be read fails the check of the records (recordCheck.ts). */
function jsonlReferences(workspace: string): string[] {
  const paths: string[] = [];
  try {
    if (containedExists(workspace, history)) visitEventRows(workspace, row => {
      const path = row.payload_path ?? row.canonical_payload_path;
      if (path && row.payload_inline === null && !row.payload_pruned) paths.push(path.replaceAll("\\", "/"));
    });
  } catch { /* The rows before it still count. */ }
  return paths;
}

/** Any other fault is left to the reading of the file: that stops the copy. */
function mayRead(path: string): boolean {
  try { closeSync(openSync(path, "r")); return true; }
  catch (error) { return !["EACCES", "EPERM"].includes(String((error as NodeJS.ErrnoException).code)); }
}

/** A payload is published before its row. Select again after SQLite has fixed the point in time.
 * Only add files allowed by the original policy. Never reselect a rule, key or existing payload. */
export function captureChatFiles(workspace: string, selected: string[], include: string[], exclude: string[], stored: readonly string[], live = true): {
  files: string[]; captured: States; checkedTogether: (path: string) => boolean; later: (path: string) => boolean; assertIndex: () => void;
  omittedRecordFiles: BackupManifest["omittedRecordFiles"]; unreadable: number;
} {
  const paths = new Set(selected), references = new Set([...stored, ...jsonlReferences(workspace)]);
  const captured: States = new Map();
  const managed = paths.has(index) || [...references].some(path => path.endsWith(".blob"));
  const capture = () => {
    for (const path of collectFiles(workspace, include, exclude)) {
      if (managed && (isPayloadFile(path) || path === index || path === signature)) paths.add(path);
      else if (isPayloadFile(path) && path.endsWith(".txt")) paths.add(path);
    }
    for (const path of [index, signature]) {
      if (paths.has(path)) captured.set(join(workspace, path), backupFileState(join(workspace, path)));
    }
  };
  // Earlier folders stay closed. Their private snapshot and the original selection must both stay current.
  if (live && managed) withBlobIndexLock(workspace, capture);
  else if (live) capture();
  const closed = new Set([...paths].filter(path => isPayloadFile(path) && !mayRead(join(workspace, path))));
  for (const path of closed) paths.delete(path);
  const selection = backupSelection(include, exclude);
  let missing = 0, excluded = 0;
  for (const path of references) {
    if (paths.has(path) || closed.has(path)) continue;
    if (selection.selects(path)) missing++;
    else excluded++;
  }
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
    if (closed.has(path)) return true;
    if (!live) return false;
    const id = task.exec(path)?.[1];
    if (id) {
      try { if (new NativeTaskDescriptors(workspace).read(id)) return true; }
      catch { /* A changed task needs its own valid signature. */ }
      throw new Error("A signed chat changed. Check the records before making another copy.");
    }
    return (isPayloadFile(path) && !paths.has(path)) ||
      ((path === index || path === signature) && (paired || !paths.has(path)));
  };
  // A second read outside this lock can see a different pair during a valid append.
  const checkedTogether = (path: string) => paired && captured.has(path);
  return { files: [...paths].sort((a, b) => a.localeCompare(b)), captured, checkedTogether, later, assertIndex,
    omittedRecordFiles: missing || excluded ? { missing, excluded } : undefined, unreadable: closed.size };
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
