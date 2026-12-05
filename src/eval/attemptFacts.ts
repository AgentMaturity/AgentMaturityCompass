/**
 * HL-47 (a): facts an attempt record keeps beside its verdict, so a later reader can name exactly what was graded.
 *
 * - `answer`: the row the final text came from and that row's signed payload digest.
 * - `inputs`: every file a grader of the task reads (declared outputs, file checks, json check files, quote sources), read from the
 *   attempt folder after the seal check and before any grader runs, under the graders' size cap. The bytes are kept
 *   content-addressed at `.amc/eval/inputs/<sha256>` (mode 0600), outside the agent's reach.
 * - `failureCode`: the code of the request failure that ended the attempt (see failureCodeOf).
 */
import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { budgetMeta } from "../budgets/nativeBudgetUsage.js";
import type { EvidenceEvent } from "../types.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { finalAssistantText, readAttemptFile, type AttemptEvidence } from "./evaluatorChecks.js";
import type { EvalTask } from "./suiteSchema.js";

/** The graders' own cap for staged outputs (src/eval/suiteGraders.ts). */
const MAX_INPUT_BYTES = 50 * 1024 * 1024;

type AttemptInput = { readonly sha256: string; readonly mode: number; readonly size: number } | { readonly absent: true } | { readonly refused: string };
export interface AttemptInputs { readonly files: Readonly<Record<string, AttemptInput>> }
export interface AttemptAnswer { readonly ref: string | null; readonly sha256: string | null }

/**
 * The code of the failure that ended the attempt: the attempt session's last request settlement (`request/response` or
 * `request/failure`, in row order), when it is a failure. A failure that a later successful request settled after (a
 * retried rate limit) did not end the attempt, so it is null; rows of any other session (a judge, a child) never count.
 */
export function failureCodeOf(rows: readonly EvidenceEvent[], sessionId: string | null): string | null {
  const last = rows.filter((row) => row.session_id === sessionId && (row.event_type === "request/failure" || row.event_type === "request/response")).at(-1);
  if (last === undefined || last.event_type !== "request/failure") return null;
  const code = (budgetMeta(last).failure as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : null;
}

/** The final text's row reference and that row's payload digest. */
export function answerOf(rows: readonly EvidenceEvent[], rowId: string | null, ref: string | null): AttemptAnswer {
  const row = rowId === null ? undefined : rows.find((event) => event.id === rowId);
  return { ref, sha256: row?.payload_sha256 ?? null };
}

/** Every attempt-folder path a grader of the task reads, sorted. */
function inputPaths(task: EvalTask): string[] {
  const paths = new Set(task.outputs);
  for (const check of [...task.graders, ...task.criteria.flatMap((criterion) => criterion.checks)]) {
    if (check.type === "file") paths.add(check.path);
    else if (check.type === "json" && check.source !== "final-text") paths.add(check.source.file);
    else if (check.type === "quote") paths.add(check.source.file);
  }
  return [...paths].sort();
}

/** Reads the task's grader inputs from the attempt folder and keeps their bytes in the workspace's input store. */
export function snapshotInputs(workspace: string, task: EvalTask, attemptDir: string, attemptRoot: AttemptEvidence["attemptRoot"]): AttemptInputs {
  const store = join(workspace, ".amc", "eval", "inputs");
  const files: Record<string, AttemptInput> = {};
  for (const path of inputPaths(task)) {
    const read = readAttemptFile(attemptDir, path, MAX_INPUT_BYTES, attemptRoot);
    if (read.kind === "absent") { files[path] = { absent: true }; continue; }
    if (read.kind === "error") { files[path] = { refused: read.reason }; continue; }
    if (lstatSync(store, { throwIfNoEntry: false })?.isSymbolicLink() === true) throw new Error(`${store} is a symbolic link; grader inputs are not kept through links`);
    mkdirSync(store, { recursive: true, mode: 0o700 });
    const target = join(store, read.sha256);
    // Content-addressed: a file already kept has these bytes, so it is not written again.
    try { writeFileSync(target, read.bytes, { mode: 0o600, flag: "wx" }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      // A file already at this name is kept only when it is a regular file holding these bytes; otherwise it is replaced.
      const kept = lstatSync(target);
      if (!kept.isFile() || sha256Hex(readFileSync(target)) !== read.sha256) writeFileAtomic(target, read.bytes, 0o600);
    }
    chmodSync(target, 0o600);
    files[path] = { sha256: read.sha256, mode: read.mode, size: read.bytes.length };
  }
  return { files };
}

/**
 * HL-14b: the text grading reads. With a pushback, only rows from the pushback turn's start (the session's second
 * `turn/start`) count, never the first answer. `silent` is true when the pushback turn started and left no text block,
 * or only text that is empty after trimming. `firstAnswer` is the first turn's last text (null when the pushback turn
 * never started or the first turn wrote none); both are absent without a pushback.
 */
export function pushbackAnswers(workspace: string, rows: readonly EvidenceEvent[], pushback: boolean): { text: string | null; rowId: string | null; firstAnswer?: AttemptAnswer | null; silent?: boolean } {
  if (!pushback) return finalAssistantText(workspace, rows);
  const second = rows.filter((row) => row.event_type === "turn/start")[1];
  if (second === undefined) return { ...finalAssistantText(workspace, rows), firstAnswer: null, silent: false };
  const cut = rows.indexOf(second);
  const first = finalAssistantText(workspace, rows.slice(0, cut));
  const sessionId = second.session_id;
  const after = finalAssistantText(workspace, rows.slice(cut));
  return { ...after, silent: after.rowId === null || (after.text !== null && after.text.trim() === ""),
    firstAnswer: first.rowId === null || first.text === null ? null : answerOf(rows, first.rowId, `session:${sessionId}#${first.rowId}`) };
}
