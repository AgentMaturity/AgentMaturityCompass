/**
 * HP-06: `amc session rewind <session> --to-turn N`, the plan. Every file the session's native file tools (fs.write,
 * fs.edit, apply_patch) changed after turn N goes back to its kept pre-image (src/tools/builtin/fileCheckpoint.ts), only
 * when the file holds bytes that the session recorded for it after turn N: the last ones, or earlier ones that a rewind
 * put back (a rewind that did not finish left its earlier content already). Anything else is a conflict; with any conflict nothing is written unless the person asks
 * for the clean files only. Applying a plan is ./sessionRewindApply.ts; the record it leaves is ./sessionRewindEvidence.ts.
 *
 * Fences before any byte is read back or written: the session and turn N verify (signed history), every row the plan
 * depends on can be read, the conversation can be forked at turn N, and no session that works on the same files (those of
 * this workspace, or of the same copy of it) has a live writer (the signed writer meta every session row carries; no new lock). The check is not a lock: a writer that starts after it
 * is not fenced, but each file's location and bytes are checked again right before it is written or removed.
 */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { READ_ONLY_TOOLS } from "../agent/turnVerification.js";
import { onlyLookedBy } from "../rules/keptNames.js";
import { copyTop } from "../toolhub/copyPlaces.js";
import { loadVerifiedToolsConfigSnapshot, pathAllowedByPatterns, pathAllowedInCopy } from "../toolhub/toolhubValidators.js";
import { leftByHooks } from "../extensions/hookFiles.js";
import { FILE_CHECKPOINT_AUDIT } from "../tools/builtin/fileCheckpoint.js";
import { readRegularFile } from "../tools/builtin/fsRegularFile.js";
import { insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import { fileChangesOf } from "../tools/toolEvidence.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { copyOfRows } from "./chatCopyRow.js";
import { readEventPayload } from "./eventPayload.js";
import { prepareForkConversation, selectForkPrefix } from "./forkConversation.js";
import { prepareForkWords, type ForkWords } from "./forkWords.js";
import { loadCompleteSessionEventHistory } from "./sessionEventHistory.js";
import { assertSessionOwnerAvailable, readSessionWriter } from "./sessionOwnership.js";
import { extractEnvelope } from "./sessionTypes.js";
import { readPersonWords } from "./spill/spillInput.js";
import { inspectSpillObject } from "./spill/spillStore.js";
import { extractSpillRef } from "./spill/spillTypes.js";

export const REWIND_INTENDED_AUDIT = "SESSION_REWIND_INTENDED";
export const REWIND_FINISHED_AUDIT = "SESSION_REWIND_FINISHED";
/** The calls that ran under a signed rule for commands that only look (../rules/keptNames.ts), so they changed nothing. The signed row that names the rule stands outside its answer. */
export const lookedOnly = (rows: readonly EvidenceEvent[]): ReadonlySet<unknown> =>
  new Set(rows.map((row) => row.event_type === "audit" ? metaOf(row) : {}).filter(({ toolName, signedRule }) => toolName === "bash" && onlyLookedBy(signedRule)).map(({ callId }) => callId));
export const FILE_TOOLS: ReadonlySet<string> = new Set(["fs.write", "fs.edit", "apply_patch"]);
const INSTRUCTION_FILES = new Set(["AGENTS.md", "AMC.md", "AMC.local.md", "CLAUDE.md"]);

export type RewindConflictReason = "changed-since" | "no-pre-image" | "too-large" | "not-stored" | "protected-data" | "symlink-or-protected" | "other-session";

/** The words a person reads for each closed conflict reason. */
export const REWIND_CONFLICT_WORDS: Readonly<Record<RewindConflictReason, string>> = Object.freeze({
  "changed-since": "the file changed after the session last wrote it (by a shell command, a person or another program)",
  "no-pre-image": "no copy of its earlier content was kept, or the copy was erased or changed",
  "too-large": "it was too large to keep a copy of its earlier content",
  "not-stored": "its earlier content could not be kept (no encryption key, or the copy was not saved)",
  "protected-data": "protected-data mode was on, so no copy of its earlier content was kept",
  "symlink-or-protected": "its path now goes through a link or a protected folder, or the signed tools policy now denies it",
  "other-session": "another session changed the same file afterwards"
});

/** restore: put back over the current file; recreate: the session deleted it; remove: the session created it; already: it already holds its earlier content. */
type RewindAction = "restore" | "recreate" | "remove" | "already";

export interface RewindFile {
  readonly path: string;
  readonly action: RewindAction;
  /** What the file holds now, and must still hold right before the change: a state that the session recorded, or what its hooks made of one (null: there is no file). */
  readonly fromSha256: string | null;
  /** What it is put back to (null: the session created it, so it is removed). */
  readonly toSha256: string | null;
  /** Size of the earlier content, and its permission bits when the checkpoint recorded them. */
  readonly bytes: number;
  readonly mode: number | null;
  /** Why a person should look twice: an instruction file, a skill, a hook script, an executable. */
  readonly flags: readonly string[];
  readonly checkpointEventId: string;
  readonly commitmentEventId: string | null;
}
interface RewindConflict { readonly path: string; readonly reason: RewindConflictReason }

export interface RewindPlan {
  readonly workspace: string;
  readonly sessionId: string;
  readonly toTurn: number;
  readonly parentHeadEventHash: string;
  readonly files: readonly RewindFile[];
  readonly conflicts: readonly RewindConflict[];
  /** Calls after turn N whose effects no checkpoint covers (shell, jobs, terminals, children, workflows, MCP, code runs). */
  readonly uncoveredCalls: number;
  /** A rewind of this session that was started and has no finished record. */
  readonly unfinishedIntendedEventId: string | null;
  /** Only the files that the person chose. The folder is then not as it was after turn N, so no copy of the chat goes on from it. */
  readonly chosen?: true;
  /** Only the chat goes back, in a copy. Every file stays as it is now. */
  readonly filesStay?: true;
}

export class SessionRewindRefused extends Error {
  constructor(readonly code: "NOT_FOUND" | "TURN" | "FORK" | "LIVE_WRITER" | "CONFLICTS" | "PRE_IMAGE" | "PERSON" | "UNREADABLE" | "CONFIRM" | "PLATFORM" | "INTERRUPTED" | "CHOICE", message: string,
    /** With LIVE_WRITER: the chat that is still open. */
    readonly openSessionId: string | null = null) {
    super(message); this.name = "SessionRewindRefused";
  }
}

/** A row's meta, or {} when it has none that parses (older rows). */
export function metaOf(row: EvidenceEvent): Record<string, unknown> {
  try { const meta: unknown = JSON.parse(row.meta_json ?? "{}"); return typeof meta === "object" && meta !== null ? meta as Record<string, unknown> : {}; }
  catch { return {}; }
}
export const turnOf = (row: EvidenceEvent): number => extractEnvelope(row.meta_json)?.turn ?? 0;
const unreadable = (row: EvidenceEvent): SessionRewindRefused =>
  new SessionRewindRefused("UNREADABLE", `A recorded row of session ${row.session_id} could not be read (if this folder is locked, type the command in a terminal, where AMC asks for the passphrase; if that session's records were pruned or erased, AMC cannot tell what it changed), so AMC cannot tell which files changed. Nothing was changed.`);
/** The words of a row, as signed; an unreadable one refuses the rewind, because unseen evidence is never read as "no change". */
export function wordsOf(workspace: string, row: EvidenceEvent): string {
  const read = readEventPayload(workspace, row);
  if (read.status !== "ok" || sha256Hex(read.bytes) !== row.payload_sha256) throw unreadable(row);
  if (row.event_type !== "user/message") return read.bytes.toString("utf8");
  const words = readPersonWords(workspace, row, undefined, read); // a long message stands in the encrypted store
  if (words.status !== "ok") throw unreadable(row);
  return words.bytes.toString("utf8");
}
export function payloadOf(workspace: string, row: EvidenceEvent): Record<string, unknown> {
  const words = wordsOf(workspace, row);
  try { return JSON.parse(words) as Record<string, unknown>; } catch { throw unreadable(row); }
}
export function currentDigest(full: string): string | null {
  try { return sha256Hex(readRegularFile(full)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
/** The digest, or "unknown" when the path cannot be read at all (a directory, no permission). */
function digestOrUnknown(full: string): string | null {
  try { return currentDigest(full); } catch { return "unknown"; }
}
const toolRows = (rows: readonly EvidenceEvent[]) => rows.filter((row) => row.event_type === "audit" && /^TOOL_CALL_(ALLOWED|FAILED)$/.test(String(metaOf(row).auditType)));
/** The file changes a session's tool audit rows record, in order, with the call and tool that made them. */
export function changesIn(workspace: string, rows: readonly EvidenceEvent[]) {
  return toolRows(rows).flatMap((row) => {
    const meta = metaOf(row);
    return fileChangesOf(payloadOf(workspace, row)).map((change) => ({ ...change, row, callId: String(meta.callId), tool: String(meta.toolName) }));
  });
}

/** Refuses when a chat that works on the same files has a live writer: in the folder itself, or in the same copy of it. */
function assertNoLiveWriter(events: readonly EvidenceEvent[], folderCopy: string | undefined): void {
  const last = new Map<string, EvidenceEvent>();
  for (const row of events) last.set(row.session_id, row);
  for (const [sessionId, row] of last) {
    if (readSessionWriter(row)?.state !== "active" || copyOfRows(events.filter((one) => one.session_id === sessionId)) !== folderCopy) continue;
    try { assertSessionOwnerAvailable(row); }
    catch { throw new SessionRewindRefused("LIVE_WRITER", `A chat of this folder is still open (${sessionId}). Close it, or wait 15 minutes until AMC lets go of it, then try again. Nothing was changed.`, sessionId); }
  }
}

/** The same before a person takes over the work of a copy, or removes the copy. */
export const assertNobodyIn = (workspace: string, folderCopy: string): void => { assertNoLiveWriter(loadCompleteSessionEventHistory({ workspace }).events, folderCopy); };

/** Whether the signed tools policy (verified once, now) refuses this tool this path. `folderCopy`: for a chat that works in this copy of the folder. */
export function pathsDeniedByPolicy(workspace: string, folderCopy?: string): (tool: string, full: string) => boolean {
  let tools: NonNullable<ReturnType<typeof loadVerifiedToolsConfigSnapshot>["config"]>["tools"]["allowedTools"] = [];
  try {
    const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
    if (snapshot.signatureValid && snapshot.config) tools = snapshot.config.tools.allowedTools;
  } catch { /* no list that verifies: every path is denied */ }
  return (tool, full) => {
    const entry = tools.find((candidate) => candidate.name === tool);
    if (entry === undefined) return true;
    const allow = entry.allow?.paths ?? [], deny = entry.deny?.paths ?? [];
    try { return !(folderCopy === undefined ? pathAllowedByPatterns(workspace, full, allow, deny) : pathAllowedInCopy(workspace, copyTop(workspace, folderCopy), full, allow, deny)).ok; } catch { return true; }
  };
}

/** Paths named in .amc/hooks.json commands, workspace-relative; empty when there is none or it does not parse. */
function hookScripts(workspace: string): Set<string> {
  try {
    const text = readFileSync(join(workspace, ".amc", "hooks.json"), "utf8");
    return new Set([...text.matchAll(/"([^"\s]+\.(?:js|mjs|cjs|sh|py|ts))"/g)].map((match) => match[1]!.replace(/^\.\//, "")));
  } catch { return new Set(); }
}

function surfaceFlags(path: string, mode: number | null, hooks: ReadonlySet<string>): string[] {
  return [
    ...(INSTRUCTION_FILES.has(basename(path)) ? ["instructions the agent reads"] : []),
    ...(/(^|\/)\.(agents|claude)\/skills\//.test(path) ? ["a skill"] : []),
    ...(hooks.has(path) ? ["a hook script AMC runs"] : []),
    ...(mode !== null && (mode & 0o111) !== 0 ? ["executable"] : [])
  ];
}

/** The rows until the end of this turn. Refuses a turn that is not finished. */
function rowsUntil(rows: readonly EvidenceEvent[], sessionId: string, toTurn: number): readonly EvidenceEvent[] {
  try { return selectForkPrefix(rows, toTurn).rows; }
  catch { throw new SessionRewindRefused("TURN", `Turn ${toTurn} is not a finished turn of this session. Pick a turn from amc session show ${sessionId}.`); }
}

/**
 * Only the chat goes back, in a copy that ends with turn `toTurn`; 0 is what a copied chat brought along. Reads no file and
 * moves none, so another open chat of the folder is not in the way. `all`: the checked record of this chat. `words`: the copy
 * takes only these words along; null when it takes every part.
 */
export function planChatBack(workspace: string, sessionId: string, all: readonly EvidenceEvent[], toTurn: number, words: ForkWords | null): RewindPlan & { readonly filesStay: true } {
  const rows = all.filter((row) => extractEnvelope(row.meta_json) !== null), until = rowsUntil(rows, sessionId, toTurn);
  let parts: number;
  try { parts = (words === null ? prepareForkConversation(workspace, until) : prepareForkWords(workspace, until, words).parts).length; }
  catch (error) { throw new SessionRewindRefused("FORK", `This chat cannot go on from turn ${toTurn}, so it stays as it is: ${error instanceof Error ? error.message : String(error)}`); }
  if (parts === 0) throw new SessionRewindRefused("TURN", "There is nothing in this chat before that answer.");
  return { workspace, sessionId, toTurn, parentHeadEventHash: rows.at(-1)!.event_hash, files: [], conflicts: [], uncoveredCalls: 0, unfinishedIntendedEventId: null, filesStay: true };
}

/** Work out what a rewind to `toTurn` would do. Reads only; writes nothing. `only`: these files and no other.
 *  `written`: the person goes on with the words of the chat, and its steps stay behind. */
export function planSessionRewind(workspace: string, sessionId: string, toTurn: number, unfinishedIntendedEventId: string | null = null, only?: readonly string[], written = false): RewindPlan {
  const events = loadCompleteSessionEventHistory({ workspace }).events;
  const rows = events.filter((row) => row.session_id === sessionId && extractEnvelope(row.meta_json) !== null);
  if (rows.length === 0) throw new SessionRewindRefused("NOT_FOUND", `No native session ${sessionId} in this workspace.`);
  const prefix = only === undefined ? rowsUntil(rows, sessionId, toTurn) : [];
  // Read first: an unreadable row (a locked vault) is reported as such, before the fork preflight reads the same payloads.
  const after = rows.filter((row) => turnOf(row) > toTurn);
  const changes = changesIn(workspace, after).filter((change) => FILE_TOOLS.has(change.tool) && only?.includes(change.path) !== false);
  const checkpoints = after.filter((row) => row.event_type === "audit" && metaOf(row).auditType === FILE_CHECKPOINT_AUDIT)
    .map((row) => ({ row, meta: metaOf(row), payload: payloadOf(workspace, row) }));
  try { if (only === undefined) { if (written) prepareForkWords(workspace, prefix, { stepsStay: true }); else prepareForkConversation(workspace, prefix); } }
  catch (error) { throw new SessionRewindRefused("FORK", `The conversation cannot continue from turn ${toTurn}, so nothing was rewound: ${error instanceof Error ? error.message : String(error)}`); }
  const folderCopy = copyOfRows(rows);
  assertNoLiveWriter(events, folderCopy);
  const hookRows = after.filter((row) => row.event_type === "audit").map((row) => ({ meta: metaOf(row), payload: () => payloadOf(workspace, row) }));
  const firstTs = new Map<string, number>();
  for (const change of changes) if (!firstTs.has(change.path)) firstTs.set(change.path, change.row.ts);
  // Only another session's rows from after this session's first change matter; older ones are not read at all.
  const since = Math.min(...firstTs.values());
  const others = changesIn(workspace, events.filter((row) => row.session_id !== sessionId && row.ts >= since));
  const hooks = hookScripts(workspace), denied = pathsDeniedByPolicy(workspace, folderCopy);
  const files: RewindFile[] = [], conflicts: RewindConflict[] = [];
  for (const [path, first] of firstTs) {
    const mine = changes.filter((change) => change.path === path);
    const head = mine[0]!, last = mine.at(-1)!;
    // Created and removed again: nothing to undo. A file that somebody chose by name keeps its line in the list.
    if (only === undefined && head.beforeSha256 === null && last.afterSha256 === null) continue;
    const conflict = (reason: RewindConflictReason) => { conflicts.push({ path, reason }); };
    const checkpoint = checkpoints.find((entry) => entry.meta.callId === head.callId && entry.payload.path === path
      && entry.payload.beforeSha256 === head.beforeSha256);
    // A removal needs the signed record that the file did not exist; a restore needs a kept copy.
    if (checkpoint === undefined || checkpoint.meta.status !== (head.beforeSha256 === null ? "absent" : "stored")) {
      const status = checkpoint?.meta.status;
      conflict(status === "too-large" ? "too-large" : checkpoint?.meta.reason === "protected-data-mode" ? "protected-data" : status === "not-stored" ? "not-stored" : "no-pre-image");
      continue;
    }
    const commitment = head.beforeSha256 === null ? null : rows.find((row) => row.event_type === "tool/spill-commitment"
      && metaOf(row).subject === "file/checkpoint" && extractSpillRef(row.meta_json)?.locator === checkpoint.meta.locator);
    const ref = commitment == null ? null : extractSpillRef(commitment.meta_json);
    if (commitment === undefined || (ref !== null && inspectSpillObject(workspace, ref).status !== "ok")) {
      conflict("no-pre-image"); continue; // erased, expired, missing or modified copies are conflicts too
    }
    let full: string;
    try { full = insideWorkspaceNoLinks(workspace, path).full; } catch { conflict("symlink-or-protected"); continue; }
    if (denied(last.tool, full)) { conflict("symlink-or-protected"); continue; }
    if (others.some((change) => change.path === path && change.row.ts >= first)) { conflict("other-session"); continue; }
    const now = digestOrUnknown(full);
    const left = leftByHooks(hookRows, last.callId, path, last.afterSha256); // a hook, such as one that formats, may have changed it since
    const already = now === head.beforeSha256;
    // Every state of the file that this chat recorded after turn N is safe to replace: AMC or the chat wrote it, or a hook, such as one that formats.
    if (!mine.some((change) => change.beforeSha256 === now || change.afterSha256 === now || leftByHooks(hookRows, change.callId, path, change.afterSha256) === now)) { conflict("changed-since"); continue; }
    const mode = typeof checkpoint.payload.mode === "number" ? checkpoint.payload.mode : null;
    files.push({ path, action: already ? "already" : head.beforeSha256 === null ? "remove" : now === null ? "recreate" : "restore",
      fromSha256: now, toSha256: head.beforeSha256, bytes: Number(checkpoint.payload.bytes ?? 0), mode,
      flags: surfaceFlags(path, mode, hooks), checkpointEventId: checkpoint.row.id, commitmentEventId: commitment?.id ?? null });
  }
  const looked = lookedOnly(rows), uncoveredCalls = after.filter((row) => row.event_type === "tool/call" && !FILE_TOOLS.has(String(metaOf(row).toolName))
    && !READ_ONLY_TOOLS.has(String(metaOf(row).toolName)) && !looked.has(metaOf(row).toolCallId)).length;
  return { workspace, sessionId, toTurn, parentHeadEventHash: rows.at(-1)!.event_hash, files, conflicts, uncoveredCalls, unfinishedIntendedEventId, ...(only === undefined ? {} : { chosen: true as const }) };
}
