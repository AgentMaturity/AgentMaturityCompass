import { realpathSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { redactSecrets } from "../../shield/redaction/redactSecrets.js";
import { containsRedactionPlaceholder, REDACTION_PLACEHOLDER_PREFIX } from "../../shield/redaction/toolOutputRedaction.js";
import { sha256Hex } from "../../utils/hash.js";
import type { ToolExecution } from "../toolTypes.js";
import { DefiniteFailureError } from "../toolTypes.js";
import { readRegularFile } from "./fsRegularFile.js";
import { unifiedDiff } from "./lineDiff.js";
import type { ReadBeforeEditLedger } from "./readBeforeEdit.js";
import { runPinnedHelper, type PinnedJob, type PinnedOp, type PinnedOutcome, type PinnedRunOptions } from "./pinnedWriteHelper.js";
import { insideWorkspace } from "./workspacePath.js";
import { oneLineText } from "../../utils/terminalEscape.js";

/**
 * The write primitives every filesystem tool shares (fs.write, fs.edit, apply_patch): read what is there, show a
 * redacted diff, and publish or delete only while the file still holds the bytes the plan described.
 */

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The file's bytes, or null when it does not exist. Any other failure (a directory, no permission) is thrown. */
function readIfExists(full: string): Buffer | null {
  try {
    return readRegularFile(full);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * The workspace target of a write, resolved before anything is written: a path outside the workspace or inside a
 * protected directory is a definite failure, not an ambiguous one.
 */
export function writeTarget(workspace: string, path: string): { readonly full: string; readonly rel: string } {
  try {
    return insideWorkspace(workspace, path);
  } catch (error) {
    throw refuseBeforeWrite(error instanceof Error ? error.message : String(error));
  }
}

/**
 * The phase-1 read of a write: the bytes there, or null when absent. Any other failure (a directory or FIFO there, no
 * permission, a path that moved while opening) is a refusal before any byte is written, so a journaled call records a
 * definite failure; the message names the path the agent gave, never the host path.
 */
export function readBeforeWrite(full: string, shown: string): Buffer | null {
  try {
    return readIfExists(full);
  } catch (error) {
    throw refuseBeforeWrite((error instanceof Error ? error.message : String(error)).split(full).join(shown));
  }
}

/** The exact text of `raw`, or null when it is not valid UTF-8: decoding would replace bytes, and writing back would change them. */
export function utf8(raw: Buffer): string | null {
  try {
    return UTF8.decode(raw);
  } catch {
    return null;
  }
}

/** Text fit to show as lines: valid UTF-8 with no NUL byte, which marks binary content. */
const displayText = (raw: Buffer): string | null => (raw.includes(0) ? null : utf8(raw));

/**
 * The diff a tool result shows, redacted with the shared secret patterns before it reaches the model or the ledger.
 * Redaction is display only: the file gets the bytes the agent asked for.
 */
export function shownDiff(rel: string, before: Buffer, after: Buffer): { readonly text: string; readonly truncated: boolean } {
  const oldText = displayText(before);
  const newText = displayText(after);
  const diff = oldText === null || newText === null
    ? { text: before.equals(after) ? "" : `Binary files a/${rel} and b/${rel} differ`, truncated: false }
    : unifiedDiff(rel, oldText, newText);
  return { text: redactSecrets(diff.text, (type) => `[AMC_REDACTED:${type}]`).redacted, truncated: diff.truncated };
}

/** A refusal before any byte was written: provably no effect, so a journaled call records a definite failure. */
export function refuseBeforeWrite(message: string): DefiniteFailureError {
  return new DefiniteFailureError(message);
}

/**
 * SH-SANDBOX-06: tool output has its secrets replaced by `[AMC_REDACTED:<type>]`. Content carrying that placeholder was
 * copied from a redacted read; writing it would put the placeholder over the real value on disk, silently.
 */
export function refuseRedactionPlaceholder(content: string, tool: string): void {
  if (containsRedactionPlaceholder(content)) {
    throw refuseBeforeWrite(`${tool} refused: the content contains an AMC redaction placeholder (${REDACTION_PLACEHOLDER_PREFIX}…]) copied from redacted tool output; writing it would replace a real value on disk. Edit around the redacted span instead.`);
  }
}

/** The commit-time check every change makes in this process: same location, same bytes the plan described. */
function stillAsPlanned(execution: ToolExecution, ledger: ReadBeforeEditLedger, full: string, path: string, before: Buffer | null): void {
  if (insideWorkspace(execution.workspace, path).full !== full) {
    throw new Error(`"${path}" changed location while this call ran — read it again, then retry`);
  }
  const verdict = before === null
    ? ledger.mayWrite(execution.agentId, full)
    : ledger.mayEdit(execution.agentId, full, sha256Hex(before));
  if (!verdict.ok) throw new Error(`"${path}" changed while this call ran — ${verdict.reason}`);
}

/**
 * One planned change at its resolved workspace path. A write creates when `before` is null (never over a file that
 * appeared meanwhile) and otherwise replaces; `mode` is the permission bits a created file takes (a move keeps its
 * source's), a replaced file keeps its own. `makeFolders` makes missing folders on the way.
 */
export type PlannedChange =
  | { readonly kind: "write"; readonly full: string; readonly path: string; readonly before: Buffer | null; readonly after: Buffer; readonly mode?: number; readonly makeFolders: boolean }
  | { readonly kind: "remove"; readonly full: string; readonly path: string; readonly before: Buffer };

/** The changes before `landed` landed; the one at `landed` did not, or (`unknown`) may have. */
export class CommitStopped extends Error {
  constructor(message: string, readonly landed: number, readonly unknown: boolean) {
    super(message);
    this.name = "CommitStopped";
  }
}

function failureText(change: PlannedChange, failure: Exclude<PinnedOutcome["failure"], null>): string {
  const path = change.path;
  if ("unknown" in failure) {
    return `the helper process that changes "${path}" ${failure.unknown}; "${path}" may or may not have changed — read it before trying again`;
  }
  switch (failure.code) {
    case "moved": return `"${path}" changed location while this call ran — read it again, then retry`;
    case "changed": return `"${path}" changed while this call ran — read it again, then retry`;
    case "not-regular": return `"${path}" is not a regular file; refusing filesystem access`;
    case "system": return `"${path}" could not be ${change.kind === "write" ? "written" : "removed"} (${failure.errno ?? "unknown"})`;
    case "refused": return `"${path}" was not changed: the file tools do not write on this system (Windows, or a process that cannot hold a folder)`;
    default: return `"${path}" was not changed: the helper process refused the request`;
  }
}

/**
 * The file tools write only where the helper can hold a folder: not on Windows, where neither what the working folder
 * reports after entering through a link nor O_NOFOLLOW has been checked. Called before a file's earlier bytes are kept
 * and before anything is written, so the refusal is definite. `platform` is for tests.
 */
export function refuseUnpinnablePlatform(tool: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === "win32") {
    throw refuseBeforeWrite(`${tool} does not write on Windows: the check that keeps a write inside the workspace has not been verified there; nothing was written`);
  }
}

/** The helper's job: each change as folder names and a plain name below the real workspace root, or a refusal. */
function jobFor(workspace: string, changes: readonly PlannedChange[]): PinnedJob {
  const root = realpathSync.native(workspace);
  const id = statSync(root, { bigint: true });
  const ops = changes.map((change): PinnedOp => {
    const parts = relative(root, change.full).split(sep);
    const name = parts.pop() ?? "";
    if (join(root, ...parts, name) !== change.full || name === "" || parts[0] === "..") {
      throw new CommitStopped(`"${change.path}" changed location while this call ran — read it again, then retry`, 0, false);
    }
    const expect = change.before === null ? null : sha256Hex(change.before);
    return change.kind === "remove"
      ? { kind: "remove", folders: parts, name, folder: dirname(change.full), makeFolders: false, expect }
      : { kind: "write", folders: parts, name, folder: dirname(change.full), makeFolders: change.makeFolders, expect,
          data: change.after.toString("base64"), ...(change.mode === undefined ? {} : { mode: change.mode }) };
  });
  return { root: { path: root, dev: String(id.dev), ino: String(id.ino) }, ops };
}

/**
 * Land the changes in order, each only while its file still holds the bytes the plan described and its folder is
 * still the folder at the planned place. Every check this process makes runs first, for all of them, so nothing lands
 * unless all pass here; then one helper process (./pinnedWriteHelper.ts) makes them from inside each folder and checks
 * again right before each system call, so a folder swapped for a link by another process cannot send a write, a
 * removal or a new folder outside the workspace. Throws CommitStopped. `pinned` is a test seam; production passes none.
 *
 * What stays open, and is stated rather than hidden: a process that rewrites the file itself between the helper's last
 * check and its rename loses that write, because portable Node has no compare-and-swap on file content; and a folder
 * the helper holds that another process moves away in that same moment takes the change with it (as openat would),
 * wherever it was moved. Neither can point the change at a file or folder the plan did not name.
 */
export function commitPlanned(execution: ToolExecution, ledger: ReadBeforeEditLedger, changes: readonly PlannedChange[], pinned?: PinnedRunOptions): void {
  for (const change of changes) {
    try { stillAsPlanned(execution, ledger, change.full, change.path, change.before); }
    catch (error) { throw new CommitStopped(error instanceof Error ? error.message : String(error), 0, false); }
  }
  const outcome = runPinnedHelper(jobFor(execution.workspace, changes), pinned);
  if (outcome.failure === null) return;
  const at = changes[outcome.landed] ?? changes[changes.length - 1]!;
  throw new CommitStopped(failureText(at, outcome.failure), outcome.landed, "unknown" in outcome.failure);
}

/**
 * HP-15: the one post-edit diagnostic that needs no dependency and runs no project code: a `.json` file that no longer
 * parses as strict JSON gets one line on the tool result. The parser's own message is left out (it quotes file text).
 */
export function strictJsonNote(path: string, bytes: Buffer): string {
  if (!path.toLowerCase().endsWith(".json")) return "";
  try { JSON.parse(bytes.toString("utf8")); return ""; }
  catch (error) {
    const at = /position (\d+)/.exec(error instanceof Error ? error.message : "")?.[1];
    return `\n[amc: ${oneLineText(path)} does not parse as strict JSON${at === undefined ? "" : ` (at character ${at})`}; a file meant to allow comments, like tsconfig.json, may ignore this]`;
  }
}
