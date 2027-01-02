/**
 * What a chat, or one answer of it, changed in the files: for each file the lines that went and the lines that came. It
 * only reads. The signed record names every change of the file tools with the fingerprint of the file before and after it.
 *
 * AMC keeps the text of a file before a change, not after it. So the text after a change is the kept text of a later step
 * with the same fingerprint, or the file as it is now while its fingerprint fits. Where neither is there, the lines of the
 * single edits stand one after the other, as the signed result of each edit holds them. Keys are hidden, as in every
 * result, and a file that usually holds keys is shown by its name alone.
 */
import { posix } from "node:path";
import { READ_ONLY_TOOLS } from "../agent/turnVerification.js";
import { isClosedPath } from "../toolhub/closedPaths.js";
import { parsePatch } from "../tools/builtin/applyPatchParse.js";
import { CHECKPOINT_SALT_BYTES, FILE_CHECKPOINT_AUDIT } from "../tools/builtin/fileCheckpoint.js";
import { readRegularFile } from "../tools/builtin/fsRegularFile.js";
import { shownDiff } from "../tools/builtin/fsWritePrimitives.js";
import { insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import type { FileChange } from "../tools/toolTypes.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { loadSessionEventHistory, SessionHistoryRefused } from "./sessionEventHistory.js";
import { changesIn, FILE_TOOLS, lookedOnly, metaOf, payloadOf, SessionRewindRefused, turnOf, wordsOf } from "./sessionRewind.js";
import { retrieveSpilledContent } from "./spill/spillEvidence.js";
import { extractSpillRef } from "./spill/spillTypes.js";

export interface ChangedFile {
  readonly path: string;
  readonly kind: "new" | "changed" | "removed";
  /** How many lines came and went; null where AMC does not know it. */
  readonly added: number | null;
  readonly removed: number | null;
  /** The changed lines with some lines around them, in the form of a unified diff without its two file lines; null when there are none to show. */
  readonly text: string | null;
  /** More lines changed than `text` holds. */
  readonly cut: boolean;
  /** `text` holds the single edits one after the other, not one comparison. */
  readonly edits: boolean;
  /** Why there are no lines, in words. */
  readonly why: string | null;
  /** The answers of the chat that changed the file, and the calls in them. Git knows neither. */
  readonly answers: readonly number[];
  readonly calls?: readonly string[];
}

/** Its words are for the person. */
export class ChangesRefused extends Error {
  constructor(readonly code: "UNKNOWN" | "ANSWER_UNKNOWN" | "UNREADABLE" | "CHANGED", message: string) { super(message); this.name = "ChangesRefused"; }
}

export interface SessionChanges {
  readonly sessionId: string;
  /** The answer asked about; null for the whole chat. */
  readonly answer: number | null;
  /** How many answers the chat has. */
  readonly answers: number;
  readonly files: readonly ChangedFile[];
  /** Steps that may have changed something and that no kept text covers: commands, jobs, other agents, outside tools. */
  readonly otherSteps: number;
  /** The chat that this one was copied from. The record of what changed before the copy belongs to that one. */
  readonly copyOf: string | null;
}

export interface ChangesWanted {
  /** One answer, by its number; `last` is the newest. The whole chat without it. */
  readonly answer?: number | "last" | undefined;
  readonly path?: string | undefined;
  /** At most so many lines for a file. */
  readonly lines?: number | undefined;
}

type Change = ReturnType<typeof changesIn>[number];
type Shown = Pick<ChangedFile, "added" | "removed" | "text" | "cut" | "edits" | "why">;

export const without = (why: string): Shown => ({ added: null, removed: null, text: null, cut: false, edits: false, why });
export const CLOSED_FILE = without("Files like this one usually hold keys, so AMC shows only the name.");
const NOT_KEPT: Readonly<Record<string, string>> = { "too-large": "it was too large", "session-limit": "this chat had reached its limit",
  "protected-data-mode": "protected data was switched on", "no-encryption-key": "there was no key to lock it with" };
const notKept = (reason: unknown): Shown =>
  without(`AMC did not keep the text of this file. Reason: ${NOT_KEPT[String(reason)] ?? "the copy was not saved, or it was deleted since"}.`);

/** The lines of one comparison, counted. The two lines with the name of the file are left out. */
export function shownLines(text: string, truncated: boolean): Shown {
  if (text.startsWith("Binary files ")) return without("This file is not text, so there are no lines to show.");
  if (text === "") return { ...without("The file is empty."), added: 0, removed: 0 };
  if (text.startsWith("[amc: diff not computed")) return without("This file has too many lines to compare.");
  const rows = text.replace(/^--- .*\n\+\+\+ .*(\n|$)/, "").split("\n");
  if (truncated && rows.at(-1)?.startsWith("[amc: ")) rows.pop();
  const count = (sign: string): number | null => truncated ? null : rows.filter((row) => row.startsWith(sign)).length;
  return { added: count("+"), removed: count("-"), text: rows.join("\n"), cut: truncated, edits: false, why: null };
}
export function compared(path: string, before: Buffer, after: Buffer, lines?: number): Shown {
  const diff = shownDiff(path, before, after, lines);
  return shownLines(diff.text, diff.truncated);
}

const EMPTY = Buffer.alloc(0);

/** The record of one chat, open for questions about its files. */
class ChatRecord {
  private readonly checkpoints: readonly { readonly callId: unknown; readonly status: unknown; readonly reason: unknown; readonly locator: unknown; readonly path: unknown; readonly before: unknown }[];
  constructor(private readonly workspace: string, readonly rows: readonly EvidenceEvent[]) {
    this.checkpoints = rows.filter((row) => row.event_type === "audit" && metaOf(row).auditType === FILE_CHECKPOINT_AUDIT).map((row) => {
      const { callId, status, reason, locator } = metaOf(row), { path, beforeSha256 } = payloadOf(workspace, row);
      return { callId, status, reason, locator, path, before: beforeSha256 };
    });
  }

  /** The text with this fingerprint: a copy that AMC kept, or the file itself. Null when it is nowhere. */
  textOf(digest: string | null, path: string): Buffer | null {
    if (digest === null) return EMPTY;
    for (const kept of this.checkpoints.filter((one) => one.status === "stored" && one.before === digest)) {
      const row = this.rows.find((one) => one.event_type === "tool/spill-commitment" && metaOf(one).subject === "file/checkpoint"
        && extractSpillRef(one.meta_json)?.locator === kept.locator);
      try {
        const text = row === undefined ? null : retrieveSpilledContent(this.workspace, row).subarray(CHECKPOINT_SALT_BYTES);
        if (text !== null && sha256Hex(text) === digest) return text;
      } catch { /* deleted or damaged: another copy or the file itself may still hold it */ }
    }
    try {
      const now = readRegularFile(insideWorkspaceNoLinks(this.workspace, path).full);
      return sha256Hex(now) === digest ? now : null;
    } catch { return null; }
  }

  reasonOf(change: Change): unknown {
    const kept = this.checkpoints.find((one) => one.callId === change.callId && one.path === change.path);
    return kept?.reason ?? kept?.status;
  }

  private row(type: "tool/call" | "tool/result", callId: string): EvidenceEvent | undefined {
    return this.rows.find((row) => row.event_type === type && metaOf(row).toolCallId === callId);
  }

  /** What one edit says about itself: the lines in its signed result, or for a new file the text in the call. */
  editOf(change: Change, lines?: number): Shown | null {
    if (change.beforeSha256 === null) {
      const text = this.newText(change);
      if (text !== null) return compared(change.path, EMPTY, Buffer.from(text, "utf8"), lines);
    }
    const result = this.row("tool/result", change.callId);
    if (result === undefined) return null;
    const all = resultText(this.workspace, result).split("\n");
    const from = all.findIndex((line, at) => line === `--- a/${change.path}` && all[at + 1] === `+++ b/${change.path}`);
    if (from < 0) return null;
    const rest = all.slice(from + 2);
    const end = rest.findIndex((line, at) => !/^[ +\-\\@]/.test(line) || (line.startsWith("--- a/") && rest[at + 1]?.startsWith("+++ b/") === true));
    const mine = end < 0 ? rest : rest.slice(0, end);
    return shownLines(mine.join("\n"), extractSpillRef(result.meta_json) !== null || (end >= 0 && rest[end]!.startsWith("[amc: diff truncated")));
  }

  private newText(change: Change): string | null {
    const call = this.row("tool/call", change.callId);
    if (call === undefined) return null;
    const payload = payloadOf(this.workspace, call);
    const args = (typeof payload.arguments === "object" && payload.arguments !== null ? payload.arguments : payload) as Record<string, unknown>;
    if (change.tool === "fs.write") return typeof args.content === "string" ? args.content : null;
    if (typeof args.patch !== "string") return null;
    try {
      const added = parsePatch(args.patch).find((part) => part.kind === "add" && posix.normalize(part.path) === change.path);
      return added?.kind === "add" ? added.lines.map((line) => `${line}\n`).join("") : null;
    } catch { return null; }
  }
}

/** The words of a result: the row holds them as they are, or as one JSON string. */
function resultText(workspace: string, row: EvidenceEvent): string {
  const text = wordsOf(workspace, row);
  try { const parsed: unknown = JSON.parse(text); return typeof parsed === "string" ? parsed : text; } catch { return text; }
}

function linesOfFile(record: ChatRecord, path: string, mine: readonly Change[], lines?: number): Shown {
  if (isClosedPath(path)) return CLOSED_FILE;
  const before = record.textOf(mine[0]!.beforeSha256, path), after = record.textOf(mine.at(-1)!.afterSha256, path);
  if (before !== null && after !== null) return compared(path, before, after, lines);
  // An edit without lines, such as an empty new file, says nothing about the others.
  const all = mine.map((change) => ({ change, edit: record.editOf(change, lines) })), some = all.filter(({ edit }) => edit === null || edit.added !== 0 || edit.removed !== 0);
  const told = some.length > 0 ? some : all, edits = told.map(({ edit }) => edit);
  const missing = edits.findIndex((edit) => edit?.text == null);
  if (missing >= 0) return edits[missing] ?? notKept(record.reasonOf(before === null ? mine[0]! : told[missing]!.change));
  const cut = edits.some((edit) => edit!.cut);
  const sum = (key: "added" | "removed"): number | null => cut ? null : edits.reduce((all, edit) => all + edit![key]!, 0);
  return { added: sum("added"), removed: sum("removed"), text: edits.map((edit) => edit!.text).join("\n"), cut, edits: mine.length > 1, why: null };
}

/** The record of one chat, checked. */
export function chatHistory(workspace: string, sessionId: string): readonly EvidenceEvent[] {
  try { return loadSessionEventHistory({ workspace, sessionId }).events.map((row) => evidenceWithOpenedMetadata(workspace, row)); } catch (error) {
    if (error instanceof SessionHistoryRefused && error.code === "MISSING" && /no persisted events|no events/.test(error.message)) {
      throw new ChangesRefused("UNKNOWN", "AMC has no chat with this number in this folder. To see the whole number of each chat, type: amc sessions list --full");
    }
    if (error instanceof SessionHistoryRefused && error.code === "CHANGED") throw new ChangesRefused("CHANGED", "The record of this chat grew while AMC read it. Try again.");
    throw new ChangesRefused("UNREADABLE", "AMC could not check the record of this chat, so it shows and changes nothing. In a terminal, amc session check shows why.");
  }
}

/** What a chat changed in the files. It takes no writer, so it also answers while the chat stands open. */
export const sessionChanges = (workspace: string, sessionId: string, wanted: ChangesWanted = {}): SessionChanges =>
  changesOf(workspace, sessionId, chatHistory(workspace, sessionId), wanted);

/** What the file tools did to each file, in one answer or in all these rows, without reading any text. */
export function filesTouched(workspace: string, rows: readonly EvidenceEvent[], answer: number | null = null): ReadonlyMap<string, readonly Change[]> {
  const files = new Map<string, Change[]>();
  for (const change of changesIn(workspace, answer === null ? rows : rows.filter((row) => turnOf(row) === answer))) {
    if (!FILE_TOOLS.has(change.tool)) continue;
    const mine = files.get(change.path);
    if (mine === undefined) files.set(change.path, [change]); else mine.push(change);
  }
  return files;
}
/** Made and removed again, or put back to what it was. */
const asBefore = (mine: readonly FileChange[]): boolean => mine[0]!.beforeSha256 === mine.at(-1)!.afterSha256;

/** The files that a chat left other than they were, and those that are again as they were before it. */
export function leftAndBack(touched: ReadonlyMap<string, readonly FileChange[]>): { readonly changed: readonly string[]; readonly back: readonly string[] } {
  const paths = [...touched.keys()], isBack = (path: string): boolean => asBefore(touched.get(path)!);
  return { changed: paths.filter((path) => !isBack(path)), back: paths.filter(isBack) };
}

/** The files that one answer or the whole chat changed, each with the later answers that changed it too: what "Put back" is about. `onward`: also those that only later answers changed. */
export function filesOfAnswer(workspace: string, rows: readonly EvidenceEvent[], answer: number | null, onward = false): readonly { readonly path: string; readonly later: readonly number[] }[] {
  const all = filesTouched(workspace, rows);
  const mine = answer === null ? all : onward ? filesTouched(workspace, rows.filter((row) => turnOf(row) >= answer)) : filesTouched(workspace, rows, answer);
  return [...mine].filter(([, mine]) => !asBefore(mine)).map(([path]) => ({ path,
    later: answer === null ? [] : [...new Set(all.get(path)!.map((change) => turnOf(change.row)))].filter((of) => of > answer) }));
}

/** The number of the answer that somebody asked about, null for the whole chat, and how many answers there are. */
export function answerOf(rows: readonly EvidenceEvent[], wanted: ChangesWanted["answer"]): { readonly answer: number | null; readonly answers: number } {
  const turns = [...new Set(rows.filter((row) => row.event_type === "turn/start").map(turnOf))], last = turns.at(-1) ?? 0, answer = wanted === "last" ? last : wanted ?? null;
  if (answer !== null && answer !== last && !turns.includes(answer)) {
    const copied = rows.some((row) => row.event_type === "session/open" && metaOf(row).parentSession !== undefined);
    throw new ChangesRefused("ANSWER_UNKNOWN", `This chat has no answer ${answer}. Its last answer is number ${last}.${copied ? " It is a copy, and its own answers count from 1 again." : ""}`);
  }
  return { answer, answers: turns.length };
}

/** Steps that may have changed something and that no kept text covers: commands, jobs, other agents, outside tools. `all`: the whole chat, when `rows` is one answer of it. */
export function otherStepsIn(rows: readonly EvidenceEvent[], all: readonly EvidenceEvent[] = rows): number {
  const refused = new Set(rows.filter((row) => row.event_type === "tool/result" && metaOf(row).outcome === "DENIED").map((row) => metaOf(row).toolCallId)), looked = lookedOnly(all);
  return rows.filter((row) => row.event_type === "tool/call" && !refused.has(metaOf(row).toolCallId) && !looked.has(metaOf(row).toolCallId)
    && !FILE_TOOLS.has(String(metaOf(row).toolName)) && !READ_ONLY_TOOLS.has(String(metaOf(row).toolName))).length;
}

export function changesOf(workspace: string, sessionId: string, rows: readonly EvidenceEvent[], wanted: ChangesWanted = {}): SessionChanges {
  const { answer, answers } = answerOf(rows, wanted.answer);
  try {
    const asked = answer === null ? rows : rows.filter((row) => turnOf(row) === answer);
    const record = new ChatRecord(workspace, rows);
    const files = [...filesTouched(workspace, rows, answer)].filter(([path]) => wanted.path === undefined || path === wanted.path).flatMap(([path, mine]): ChangedFile[] => {
      const before = mine[0]!.beforeSha256, after = mine.at(-1)!.afterSha256;
      if (asBefore(mine)) return [];
      return [{ path, kind: before === null ? "new" : after === null ? "removed" : "changed", answers: [...new Set(mine.map((change) => turnOf(change.row)))], calls: mine.map((change) => change.callId),
        ...linesOfFile(record, path, mine, wanted.lines) }];
    });
    const from = rows.find((row) => row.event_type === "session/open"), parent = from && (metaOf(from).parentSession as { readonly sessionId?: unknown } | undefined)?.sessionId;
    return { sessionId, answer, answers, files, otherSteps: otherStepsIn(asked, rows), copyOf: typeof parent === "string" ? parent : null };
  } catch (error) {
    if (error instanceof SessionRewindRefused && error.code === "UNREADABLE") {
      throw new ChangesRefused("UNREADABLE", "AMC could not read the record of this chat, so no changes are shown. If this folder is locked, type amc session changes in a terminal, where AMC asks for the passphrase.");
    }
    throw error;
  }
}
