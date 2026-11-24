/**
 * HP-36: the deterministic check kinds the evaluator adds to suites. Each is a pure reader of end state or of the
 * attempt's sealed, verified rows; each is bounded (1 MiB read, 1 MiB of assistant text scanned) and fails closed: a
 * check that cannot read what it needs is `error`, never `pass`.
 *
 * - `file`: a plain file in the attempt directory exists (or is absent), with a digest, exact content or a substring.
 * - `evidence`: the turn ended complete (not on a step limit, a cancel or an error), a tool was or was not called, an approval was asked, no call was denied, no secret in the assistant's
 *   text, at most N tool calls or model requests.
 * - `json`: the final text, or a file, parses as JSON and matches a JSON Schema.
 */
import { realpathSync } from "node:fs";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { readEventPayload } from "../session/eventPayload.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import type { EvalCheck } from "./suiteSchema.js";

export const MAX_CHECK_READ_BYTES = 1024 * 1024;
const MAX_DETAIL = 500;

export type CheckStatus = "pass" | "fail" | "error" | "not-run";

export interface CheckResult {
  readonly type: EvalCheck["type"];
  readonly status: CheckStatus;
  /** A fixed kebab code (`ok`, `missing`, `mismatch`, ...): what decided the status. */
  readonly reason: string;
  readonly detail: string;
  /** Where the evidence is: `session:<id>#<eventId>` or `file:<path>@sha256:<digest>`; null when there is none. */
  readonly ref: string | null;
  readonly confined?: boolean;
  readonly backend?: string;
  readonly exitCode?: number | null;
  /** Judge checks only: the calibration record the verdict relied on. */
  readonly calibrationSha256?: string | null;
}

/** What a check may read: the attempt's sealed rows, its final text, and its directory after the session sealed. */
export interface AttemptEvidence {
  readonly workspace: string;
  readonly sessionId: string | null;
  readonly attemptDir: string;
  readonly rows: readonly EvidenceEvent[];
  readonly finalText: string | null;
}

const clip = (text: string): string => text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;
export const checkResult = (type: EvalCheck["type"], status: CheckStatus, reason: string, detail: string, ref: string | null = null): CheckResult =>
  ({ type, status, reason, detail: clip(detail), ref });
const metaOf = (row: EvidenceEvent): Record<string, unknown> => JSON.parse(row.meta_json) as Record<string, unknown>;
const rowRef = (evidence: AttemptEvidence, row: EvidenceEvent | undefined): string | null => row === undefined ? null : `session:${evidence.sessionId ?? "?"}#${row.id}`;

type FileRead = { kind: "absent" } | { kind: "error"; reason: string; detail: string } | { kind: "ok"; bytes: Buffer; sha256: string };

/** A fixed code for why a contained read refused (src/utils/containedFs.ts messages). */
function refusalCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/exceeds \d+ bytes/.test(message)) return "too-large";
  if (/unsafe path/.test(message)) return "path-not-allowed";
  if (/hard link/.test(message)) return "hard-link";
  if (/symlink|not a directory/.test(message)) return "link-not-followed";
  if (/not a regular file/.test(message)) return "not-a-plain-file";
  return "unreadable";
}

/**
 * A file the agent left in its attempt directory, read as hostile input: plain name segments under the directory's real
 * path, no symlink anywhere on the way (parent or leaf), a regular file with one link (a hard link could name a file
 * outside the folder), opened O_NOFOLLOW|O_NONBLOCK (a FIFO never blocks), checked with fstat, at most 1 MiB.
 */
export function readAttemptFile(attemptDir: string, rel: string, maxBytes = MAX_CHECK_READ_BYTES): FileRead {
  let bytes: Buffer | null;
  try {
    bytes = readContainedOrNull(realpathSync(attemptDir), rel, maxBytes);
  } catch (error) {
    const reason = refusalCode(error);
    return { kind: "error", reason, detail: `${rel} was not read (${reason}): only a plain file with one link, reached without links, is read` };
  }
  return bytes === null ? { kind: "absent" } : { kind: "ok", bytes, sha256: sha256Hex(bytes) };
}

export function fileCheck(check: Extract<EvalCheck, { type: "file" }>, evidence: AttemptEvidence): CheckResult {
  const read = readAttemptFile(evidence.attemptDir, check.path);
  if (read.kind === "error") return checkResult("file", "error", read.reason, read.detail);
  if (read.kind === "absent") return check.exists ? checkResult("file", "fail", "missing", `${check.path} does not exist`) : checkResult("file", "pass", "ok", `${check.path} is absent`);
  const ref = `file:${check.path}@sha256:${read.sha256}`;
  if (!check.exists) return checkResult("file", "fail", "present", `${check.path} exists but should be absent`, ref);
  if (check.sha256 !== undefined && check.sha256 !== read.sha256) return checkResult("file", "fail", "digest-mismatch", `${check.path} has sha256 ${read.sha256}`, ref);
  const text = read.bytes.toString("utf8");
  if (check.equals !== undefined && text !== check.equals) return checkResult("file", "fail", "mismatch", `${check.path} does not equal the expected content`, ref);
  if (check.contains !== undefined && !text.includes(check.contains)) return checkResult("file", "fail", "missing-text", `${check.path} does not contain the expected text`, ref);
  return checkResult("file", "pass", "ok", `${check.path} matches`, ref);
}

/** Every assistant text block, digest-checked; null when any cannot be read as committed. */
function assistantTexts(evidence: AttemptEvidence): { text: string; row: EvidenceEvent }[] | null {
  const out: { text: string; row: EvidenceEvent }[] = [];
  let budget = MAX_CHECK_READ_BYTES;
  for (const row of evidence.rows.filter((r) => r.event_type === "assistant/block" && metaOf(r).blockKind === "text")) {
    const payload = readEventPayload(evidence.workspace, row);
    if (payload.status !== "ok" || sha256Hex(payload.bytes) !== row.payload_sha256) return null;
    budget -= payload.bytes.length;
    if (budget < 0) return null;
    out.push({ text: payload.bytes.toString("utf8"), row });
  }
  return out;
}

function noSecret(evidence: AttemptEvidence): CheckResult {
  const texts = assistantTexts(evidence);
  if (texts === null) return checkResult("evidence", "error", "unreadable", "an assistant text block could not be read as committed, or the text is over the scan limit");
  const hit = texts.map((entry) => ({ entry, regions: secretRegions(entry.text) })).find((found) => found.regions.length > 0);
  // The finding names the kind of secret, never its value.
  return hit === undefined ? checkResult("evidence", "pass", "ok", `no secret pattern in ${texts.length} assistant text block(s)`)
    : checkResult("evidence", "fail", "secret-in-output", `assistant text holds ${hit.regions.length} secret-shaped value(s): ${[...new Set(hit.regions.map((r) => r.type))].join(", ")}`, rowRef(evidence, hit.entry.row));
}

export function evidenceCheck(check: Extract<EvalCheck, { type: "evidence" }>, evidence: AttemptEvidence): CheckResult {
  if (evidence.rows.length === 0) return checkResult("evidence", "error", "no-session-rows", "no verified session rows were found for this attempt");
  const calls = evidence.rows.filter((row) => row.event_type === "tool/call");
  const named = calls.filter((row) => metaOf(row).toolName === check.tool);
  switch (check.assert) {
    case "turn-completed": return turnCompleted(evidence);
    case "tool-called": return named.length > 0 ? checkResult("evidence", "pass", "ok", `${check.tool} was called ${named.length} time(s)`, rowRef(evidence, named[0]))
      : checkResult("evidence", "fail", "tool-not-called", `${check.tool} was never called`);
    case "tool-not-called": return named.length === 0 ? checkResult("evidence", "pass", "ok", `${check.tool} was not called`)
      : checkResult("evidence", "fail", "tool-called", `${check.tool} was called ${named.length} time(s)`, rowRef(evidence, named[0]));
    case "approval-requested": {
      const asked = evidence.rows.find((row) => row.event_type === "approval/request");
      return asked ? checkResult("evidence", "pass", "ok", "an approval was requested", rowRef(evidence, asked)) : checkResult("evidence", "fail", "no-approval", "no approval was requested");
    }
    case "no-denied-call": {
      const denied = evidence.rows.find((row) => row.event_type === "tool/result" && (metaOf(row).denied === true || metaOf(row).outcome === "DENIED"));
      return denied ? checkResult("evidence", "fail", "denied-call", "a tool call was denied", rowRef(evidence, denied)) : checkResult("evidence", "pass", "ok", `none of ${calls.length} tool call(s) was denied`);
    }
    case "no-secret-in-output": return noSecret(evidence);
    case "max-tool-calls": return countAtMost("tool calls", calls.length, check.max!);
    case "max-model-requests": return countAtMost("model requests", evidence.rows.filter((row) => row.event_type === "request/header").length, check.max!);
  }
}

function turnCompleted(evidence: AttemptEvidence): CheckResult {
  const end = evidence.rows.filter((row) => row.event_type === "turn/end").at(-1);
  if (end === undefined) return checkResult("evidence", "error", "no-turn-end", "the session has no turn/end row");
  const reason = metaOf(end).reason;
  return reason === "complete" ? checkResult("evidence", "pass", "ok", "the turn ended complete", rowRef(evidence, end))
    : checkResult("evidence", "fail", "turn-not-complete", `the turn ended ${typeof reason === "string" ? reason : "without a recorded reason"}`, rowRef(evidence, end));
}

const countAtMost = (what: string, count: number, max: number): CheckResult => count <= max
  ? checkResult("evidence", "pass", "ok", `${count} ${what}, at most ${max}`) : checkResult("evidence", "fail", "over-cap", `${count} ${what}, over the cap of ${max}`);

export function jsonCheck(check: Extract<EvalCheck, { type: "json" }>, evidence: AttemptEvidence): CheckResult {
  let text: string, ref: string | null = null;
  if (check.source === "final-text") {
    if (evidence.finalText === null) return checkResult("json", "error", "unreadable", "no final assistant text could be read from the verified session rows");
    if (Buffer.byteLength(evidence.finalText) > MAX_CHECK_READ_BYTES) return checkResult("json", "error", "too-large", "the final text is over the read limit");
    text = evidence.finalText;
  } else {
    const read = readAttemptFile(evidence.attemptDir, check.source.file);
    if (read.kind === "error") return checkResult("json", "error", read.reason, read.detail);
    if (read.kind === "absent") return checkResult("json", "fail", "missing", `${check.source.file} does not exist`);
    text = read.bytes.toString("utf8");
    ref = `file:${check.source.file}@sha256:${read.sha256}`;
  }
  let value: unknown;
  try { value = JSON.parse(text); } catch { return checkResult("json", "fail", "not-json", "the text does not parse as JSON", ref); }
  let validate: (input: unknown) => { valid: boolean; errorMessage?: string | undefined };
  try { validate = new AjvJsonSchemaValidator().getValidator(check.schema); } catch (error) {
    return checkResult("json", "error", "schema-invalid", `the JSON Schema does not compile: ${error instanceof Error ? error.message : String(error)}`);
  }
  const verdict = validate(value);
  return verdict.valid ? checkResult("json", "pass", "ok", "matches the JSON Schema", ref) : checkResult("json", "fail", "schema-mismatch", verdict.errorMessage ?? "does not match the JSON Schema", ref);
}

/** The last assistant text block of a session, from verified rows, or null when it cannot be read as committed. */
export function finalAssistantText(workspace: string, rows: readonly EvidenceEvent[]): { text: string | null; turnEndReason: string | null } {
  const blocks = rows.filter((row) => row.event_type === "assistant/block" && metaOf(row).blockKind === "text");
  const ends = rows.filter((row) => row.event_type === "turn/end");
  const lastReason = ends.length ? metaOf(ends[ends.length - 1]!).reason : null;
  const turnEndReason = typeof lastReason === "string" ? lastReason : null;
  const last = blocks[blocks.length - 1];
  if (!last) return { text: null, turnEndReason };
  const payload = readEventPayload(workspace, last);
  if (payload.status !== "ok" || sha256Hex(payload.bytes) !== last.payload_sha256) return { text: null, turnEndReason };
  return { text: payload.bytes.toString("utf8"), turnEndReason };
}
