import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, unlinkSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { redactSecrets, secretRegions } from "../../shield/redaction/redactSecrets.js";
import { containsRedactionPlaceholder, REDACTION_PLACEHOLDER_PREFIX } from "../../shield/redaction/toolOutputRedaction.js";
import { sha256Hex } from "../../utils/hash.js";
import type { ToolExecution } from "../toolTypes.js";
import { DefiniteFailureError } from "../toolTypes.js";
import { writeFileAtomicSync } from "./atomicWrite.js";
import { readRegularFile, regularFileStat, scanRegularFile } from "./fsRegularFile.js";
import { unifiedDiff } from "./lineDiff.js";
import type { ReadBeforeEditLedger } from "./readBeforeEdit.js";
import { runPinnedHelper, type PinnedJob, type PinnedOp, type PinnedOutcome, type PinnedRunOptions } from "./pinnedWriteHelper.js";
import { readPinnedFile } from "../../toolhub/toolhubExecutors/pinnedRead.js";
import { boundaryRoot, confinedRoot, insideWorkspace } from "./workspacePath.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { utf8 } from "./fsReadPresentation.js";

/**
 * The write primitives every filesystem tool shares (fs.write, fs.edit, apply_patch): read what is there, show a
 * redacted diff, and publish or delete only while the file still holds the bytes the plan described.
 */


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
export function writeTarget(workspace: string, path: string, boundary?: ToolExecution["fileBoundary"]): { readonly full: string; readonly rel: string } {
  try {
    return insideWorkspace(workspace, path, boundary);
  } catch (error) {
    throw refuseBeforeWrite(error instanceof Error ? error.message : String(error));
  }
}

/**
 * The phase-1 read of a write: the bytes there, or null when absent. Any other failure (a directory or FIFO there, no
 * permission, a path that moved while opening) is a refusal before any byte is written, so a journaled call records a
 * definite failure; the message names the path the agent gave, never the host path.
 */
/** HP-36 fifth review: the most a confined write or edit reads of the file it changes (fs.read's own largest `maxBytes`). */
const CONFINED_READ_CAP = 10_000_000;

export function readBeforeWrite(full: string, shown: string, boundary?: ToolExecution["fileBoundary"]): Buffer | null {
  try {
    // HP-36 fifth review: a confined call reads through the pinned reader with its saved folder as the held root.
    // A confined read stops at the largest file fs.read returns; a bigger file is refused, never read whole.
    return boundary === undefined ? readIfExists(full) : readPinnedFile(confinedRoot(boundary), full, CONFINED_READ_CAP);
  } catch (error) {
    // HP-36 sixth review: the symbolic code survives the definite-failure wrapping.
    const code = (error as NodeJS.ErrnoException).code;
    const refusal = refuseBeforeWrite((error instanceof Error ? error.message : String(error)).split(full).join(shown));
    throw code === "ERR_AMC_FILE_TOO_LARGE" ? Object.assign(refusal, { code }) : refusal;
  }
}

// The UTF-8 check lives with fs.read's presentation (a module the pinned reader's child can load); re-exported here.
export { utf8 };

/** Text fit to show as lines: valid UTF-8 with no NUL byte, which marks binary content. */
const displayText = (raw: Buffer): string | null => (raw.includes(0) ? null : utf8(raw));

const PRIVATE_KEY: ReadonlySet<string> = new Set(["private_key"]);
/**
 * A private key over many lines is known by its first line. A piece of a file may begin behind it, so the whole texts say
 * which lines of `diff` belong to a key, and those are hidden one by one.
 */
export function hideKeyLines(diff: string, ...texts: readonly (string | null)[]): string {
  const lines = new Set(texts.flatMap((text) => text?.includes("PRIVATE KEY") ? secretRegions(text, PRIVATE_KEY).flatMap(({ start, end }) => text.slice(start, end).split("\n")) : [])
    .map((line) => line.trim()).filter(Boolean));
  if (lines.size === 0) return diff;
  // Git repeats a line of the file behind the numbers of a piece, so nothing may stand there.
  return diff.split("\n").map((row) => /^[ +-]/.test(row) && lines.has(row.slice(1).trim()) ? `${row[0]}[AMC_REDACTED:private_key]` : row.replace(/^(@@ [^@]*@@).+$/, "$1")).join("\n");
}

/**
 * The diff a tool result shows, redacted with the shared secret patterns before it reaches the model or the ledger.
 * Redaction is display only: the file gets the bytes the agent asked for. `maxOutputLines`: for a person's view of a change.
 */
export function shownDiff(rel: string, before: Buffer, after: Buffer, maxOutputLines?: number): { readonly text: string; readonly truncated: boolean } {
  const oldText = displayText(before);
  const newText = displayText(after);
  const diff = oldText === null || newText === null
    ? { text: before.equals(after) ? "" : `Binary files a/${rel} and b/${rel} differ`, truncated: false }
    : unifiedDiff(rel, oldText, newText, maxOutputLines === undefined ? {} : { maxOutputLines });
  return { text: hideKeyLines(redactSecrets(diff.text, (type) => `[AMC_REDACTED:${type}]`).redacted, oldText, newText), truncated: diff.truncated };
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
  if (insideWorkspace(execution.workspace, path, execution.fileBoundary).full !== full) {
    throw new Error(`"${path}" changed location while this call ran — read it again, then retry`);
  }
  // HP-36 sixth review: a confined call re-checks through its held folder, never by reading the path.
  const live = execution.fileBoundary === undefined ? undefined : { current: heldDigest(execution.fileBoundary, full) };
  const verdict = before === null
    ? ledger.mayWrite(execution.agentId, full, undefined, live)
    : ledger.mayEdit(execution.agentId, full, sha256Hex(before), live);
  if (!verdict.ok) throw new Error(`"${path}" changed while this call ran — ${verdict.reason}`);
}

/**
 * One planned change at its resolved workspace path. A write creates when `before` is null (never over a file that
 * appeared meanwhile) and otherwise replaces; `mode` is the permission bits a created file takes (a move keeps its
 * source's), a replaced file keeps its own. `makeFolders` makes missing folders on the way.
 */
type FileChange<Before> =
  | { readonly kind: "write"; readonly full: string; readonly path: string; readonly before: Before | null; readonly after: Buffer; readonly mode?: number; readonly makeFolders: boolean }
  | { readonly kind: "remove"; readonly full: string; readonly path: string; readonly before: Before };

export type PlannedChange = FileChange<Buffer>;
/** The HTTP writer needs only the previous digest; native tools already hold the bytes for their diffs. */
type PinnedChange = FileChange<Buffer | string>;

/** The changes before `landed` landed; the one at `landed` did not, or (`unknown`) may have. */
export class CommitStopped extends Error {
  /** `inProcess`: from the Windows-only in-process path, whose failures keep their earlier (unknown) classification. */
  constructor(message: string, readonly landed: number, readonly unknown: boolean, readonly inProcess = false,
    readonly refusal?: Exclude<PinnedOutcome["failure"], null>) {
    super(message);
    this.name = "CommitStopped";
  }
}

/**
 * fs.write and fs.edit: a stop with nothing landed and nothing unknown is a definite failure (as apply_patch records
 * it); an unknown outcome stays a plain throw, which the journal records as unknown.
 */
export function commitOne(execution: ToolExecution, ledger: ReadBeforeEditLedger, change: PlannedChange, pinned?: PinnedRunOptions): void {
  try { commitPlanned(execution, ledger, [change], pinned); }
  catch (error) {
    if (error instanceof CommitStopped && !error.unknown && !error.inProcess) throw refuseBeforeWrite(error.message);
    throw error;
  }
}

function failureText(change: PinnedChange, failure: Exclude<PinnedOutcome["failure"], null>): string {
  const path = change.path;
  if ("notStarted" in failure) {
    return `AMC could not start its file helper (${failure.notStarted}), so "${path}" was not changed. The usual cause: the Node program this AMC process was started with is gone, for example after Node was upgraded. Restart AMC, then try again`;
  }
  if ("unknown" in failure) {
    return `the helper process that changes "${path}" ${failure.unknown}; "${path}" may or may not have changed — read it before trying again`;
  }
  switch (failure.code) {
    case "moved": return `"${path}" changed location while this call ran — read it again, then retry`;
    case "changed": return `"${path}" changed while this call ran — read it again, then retry`;
    case "not-regular": return `"${path}" is not a regular file; refusing filesystem access`;
    case "system": return `"${path}" could not be ${change.kind === "write" ? "written" : "removed"} (${failure.errno ?? "unknown"})`;
    case "refused": return `"${path}" was not changed: the helper process cannot hold a folder on this system`;
    default: return `"${path}" was not changed: the helper process refused the request`;
  }
}

/** Read once. Only the test seam `pinned.platform` overrides it: tool arguments, the environment and config cannot. */
const PLATFORM: NodeJS.Platform = process.platform;

/**
 * Windows only: make the missing folders on the way to `full` one at a time, each only while the path still resolves
 * to the planned place and the folder it is made in is still its own real path (no link swapped in on the way).
 */
function makeFoldersChecked(workspace: string, full: string, path: string): void {
  const root = realpathSync.native(workspace);
  let current = root;
  for (const part of relative(root, dirname(full)).split(sep).filter((name) => name !== "")) {
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isDirectory() === true) continue;
    if (insideWorkspace(workspace, path).full !== full || realpathSync.native(dirname(current)) !== dirname(current)) {
      throw new Error(`"${path}" changed location while this call ran — read it again, then retry`);
    }
    mkdirSync(current);
  }
}

/**
 * Windows only: the writes as they were before the helper (701ef541b), in this process by absolute path, each checked
 * right before it lands, and missing folders made one at a time, each after the same location check. The folder-swap
 * protection is NOT in force here: on Windows neither what the working folder
 * reports after entering through a link nor O_NOFOLLOW has been verified, so the helper does not run there, and
 * another process that swaps a folder for a link between the last check and the system call can still redirect it.
 */
function commitInProcess(execution: ToolExecution, ledger: ReadBeforeEditLedger, changes: readonly PlannedChange[]): void {
  // HP-36 fourth review: a confined call needs the held folder, which this path cannot give: refused, never the workspace root.
  if (execution.fileBoundary !== undefined) throw new CommitStopped("a confined write needs a held folder, which this platform cannot give; nothing was written", 0, false, true);
  for (const [landed, change] of changes.entries()) {
    try {
      if (change.kind === "remove") {
        stillAsPlanned(execution, ledger, change.full, change.path, change.before);
        unlinkSync(change.full);
        continue;
      }
      if (change.makeFolders) makeFoldersChecked(execution.workspace, change.full, change.path);
      writeFileAtomicSync(change.full, change.after, { createOnly: change.before === null, ...(change.mode === undefined ? {} : { mode: change.mode }),
        beforeCommit: () => stillAsPlanned(execution, ledger, change.full, change.path, change.before) });
    } catch (error) { throw new CommitStopped(error instanceof Error ? error.message : String(error), landed, false, true); }
  }
}

/** Capture the workspace directory the helper must enter, while the caller is checking the destination. */
export function pinnedWorkspaceRoot(workspace: string): PinnedJob["root"] {
  const path = realpathSync.native(workspace);
  const id = lstatSync(path, { bigint: true });
  if (!id.isDirectory()) throw refuseBeforeWrite("The workspace root is no longer a directory.");
  return { path, dev: String(id.dev), ino: String(id.ino) };
}

/**
 * HP-36 fourth review: a confined call's root is its saved folder, entered by the identity saved when it was made; a
 * folder replaced at that path is refused before anything is written.
 */
function confinedWriteRoot(boundary: NonNullable<ToolExecution["fileBoundary"]>): PinnedJob["root"] {
  let path: string;
  try { path = boundaryRoot(boundary); } catch (error) { throw new CommitStopped(error instanceof Error ? error.message : String(error), 0, false); }
  const id = lstatSync(path, { bigint: true });
  if (!id.isDirectory() || String(id.dev) !== boundary.dev || String(id.ino) !== boundary.ino) throw new CommitStopped("the folder this call is confined to was replaced; nothing was written", 0, false);
  return { path, dev: boundary.dev, ino: boundary.ino };
}

/** The helper's job: each change as folder names and a plain name below the checked root, or a refusal. */
function jobFor(root: PinnedJob["root"], changes: readonly PinnedChange[]): PinnedJob {
  const ops = changes.map((change): PinnedOp => {
    const parts = relative(root.path, change.full).split(sep);
    const name = parts.pop() ?? "";
    if (join(root.path, ...parts, name) !== change.full || name === "" || parts[0] === "..") {
      throw new CommitStopped(`"${change.path}" changed location while this call ran — read it again, then retry`, 0, false);
    }
    const expect = Buffer.isBuffer(change.before) ? sha256Hex(change.before) : change.before;
    return change.kind === "remove"
      ? { kind: "remove", folders: parts, name, folder: dirname(change.full), makeFolders: false, expect }
      : { kind: "write", folders: parts, name, folder: dirname(change.full), makeFolders: change.makeFolders, expect,
          data: change.after, ...(change.mode === undefined ? {} : { mode: change.mode }),
          temp: `.amc-tmp-${randomUUID()}` };
  });
  return { id: randomUUID(), root, ops };
}

/**
 * One tool call never blocks this process longer than WRITE_TIMEOUT_MS + CLEANUP_TIMEOUT_MS = 8 s: the write's helper
 * gets 6 s, and a clean-up after an unknown outcome gets what is left of the budget, at most 2 s. Measured on the
 * development Mac (Node 22, built helper with raw-byte framing, through the tool pipeline, load average about 5):
 * 1 KiB p95 74 ms, 5 MiB replace p95 176 ms, 100 MiB about 0.77 s, 400 MiB 2.9 s (read-back included). A tool's content
 * is one JavaScript string, at most about 512 MiB of text, so the largest write takes about 4 s at that rate. 8 s stays under the tool pipeline's 10 s heartbeat
 * (toolPipeline.ts HEARTBEAT_MS), so at most one beat is late, and far under the 60 s stale windows
 * (actionRecovery.ts DEFAULT_ACTION_STALE_AFTER_MS, ledgerVerification.ts SESSION_STALE_AFTER_MS,
 * sessionOwnership.ts DEFAULT_SESSION_LEASE_MS). A write that needs longer fails as an unknown outcome.
 */
const WRITE_TIMEOUT_MS = 6_000;
const CLEANUP_TIMEOUT_MS = 2_000;
const CALL_BUDGET_MS = WRITE_TIMEOUT_MS + CLEANUP_TIMEOUT_MS;

/**
 * After the helper said ok, look without writing: each written file, read link-free by its planned path, holds the
 * planned bytes, and each removed file is gone. Returns the index of the first change that does not, or -1.
 */
/** The digest of a file as read through the held folder (null: absent): a confined call's re-check and read-back. */
function heldDigest(boundary: NonNullable<ToolExecution["fileBoundary"]>, full: string): string | null {
  const bytes = readPinnedFile(confinedRoot(boundary), full, CONFINED_READ_CAP);
  return bytes === null ? null : sha256Hex(bytes);
}

/** How a change is read back after the helper reported it: by path, or (a confined call) through the held folder. */
type ReadBack = (full: string) => string | null;
const readBackByPath: ReadBack = (full) => regularFileStat(full) === null ? null : scanRegularFile(full).digest;

function firstUnconfirmed(changes: readonly PinnedChange[], readBack: ReadBack = readBackByPath): number {
  return changes.findIndex((change) => {
    try {
      const now = readBack(change.full);
      return change.kind === "remove" ? now !== null : now !== sha256Hex(change.after);
    } catch { return true; } // a change that cannot be read back is unconfirmed
  });
}

/**
 * Land the changes in order, each only while its file still holds the bytes the plan described and its folder is
 * still the folder at the planned place. Every check this process makes runs first, for all of them, so nothing lands
 * unless all pass here; then one helper process (./pinnedWriteHelper.ts) makes them from inside each folder and checks
 * again right before each system call, so a folder swapped for a link by another process cannot send a write, a
 * removal or a new folder outside the workspace. Throws CommitStopped. `pinned` is a test seam; production passes none.
 * On Windows (only) the earlier in-process writes run instead, without that protection: see commitInProcess.
 *
 * What stays open, and is stated rather than hidden: a process that rewrites the file itself between the helper's last
 * check and its rename loses that write, because portable Node has no compare-and-swap on file content; and a folder
 * the helper holds that another process moves away in that same moment takes the change with it (as openat would),
 * wherever it was moved. Neither can point the change at a file or folder the plan did not name.
 */
export function commitPlanned(execution: ToolExecution, ledger: ReadBeforeEditLedger, changes: readonly PlannedChange[], pinned?: PinnedRunOptions): void {
  if ((pinned?.platform ?? PLATFORM) === "win32") { commitInProcess(execution, ledger, changes); return; }
  for (const change of changes) {
    try { stillAsPlanned(execution, ledger, change.full, change.path, change.before); }
    catch (error) { throw new CommitStopped(error instanceof Error ? error.message : String(error), 0, false); }
  }
  const boundary = execution.fileBoundary;
  if (boundary === undefined) commitPinnedChanges(pinnedWorkspaceRoot(execution.workspace), changes, pinned);
  else commitPinnedChanges(confinedWriteRoot(boundary), changes, pinned, (full) => heldDigest(boundary, full));
}

/** Commit changes after the caller's policy checks. ToolHub streams the old file's digest instead of keeping its bytes. */
export function commitPinnedChanges(root: PinnedJob["root"], changes: readonly PinnedChange[], pinned?: PinnedRunOptions, readBack?: ReadBack): void {
  const job = jobFor(root, changes);
  const deadline = Date.now() + CALL_BUDGET_MS;
  const outcome = runPinnedHelper(job, { ...pinned, timeoutMs: Math.min(pinned?.timeoutMs ?? WRITE_TIMEOUT_MS, WRITE_TIMEOUT_MS) });
  if (outcome.failure === null) {
    const unconfirmed = firstUnconfirmed(changes, readBack);
    if (unconfirmed < 0) return;
    const change = changes[unconfirmed]!;
    throw new CommitStopped(`AMC's file helper reported "${change.path}" ${change.kind === "write" ? "written" : "removed"}, but reading it back does not show that (it may have been moved or changed since); read it before trying again`, unconfirmed, true);
  }
  const at = changes[outcome.landed] ?? changes[changes.length - 1]!;
  const unknown = "unknown" in outcome.failure;
  throw new CommitStopped(failureText(at, outcome.failure) + (unknown ? discardTemp(job, outcome.landed, pinned, deadline) : ""),
    outcome.landed, unknown, false, outcome.failure);
}

/**
 * After an unknown outcome: remove the temp file the dead helper was told to use, if it is there, from inside a fresh
 * pinned helper (never by absolute path). Returns "" when nothing is left, else a sentence for the failure text.
 */
function discardTemp(job: PinnedJob, at: number, pinned: PinnedRunOptions | undefined, deadline: number): string {
  const op = job.ops[at];
  if (op?.temp === undefined) return "";
  const left = `; a temporary file named ${op.temp} may be left beside it, and AMC could not remove it`;
  const timeoutMs = Math.min(CLEANUP_TIMEOUT_MS, deadline - Date.now());
  if (timeoutMs <= 0) return left;
  const { hook: _hook, ...options } = pinned ?? {};
  const cleanup = runPinnedHelper({ id: randomUUID(), root: job.root,
    ops: [{ kind: "discard", folders: op.folders, name: op.temp, folder: op.folder, makeFolders: false, expect: null }] }, { ...options, timeoutMs });
  return cleanup.failure === null ? "" : left;
}

/** HL-19: an overwrite or edit tells the model that what it read of this file earlier in the conversation no longer holds. */
export function staleReadNote(path: string, after: Buffer): string {
  return `\n[amc: earlier fs.read output of ${oneLineText(path)} in this conversation is stale; the file is now sha256 ${sha256Hex(after)}]`;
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
