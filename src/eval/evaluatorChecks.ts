/**
 * HP-36: the deterministic check kinds the evaluator adds to suites. Each is a pure reader of end state or of the
 * attempt's sealed, verified rows; each is bounded (1 MiB read, 1 MiB of assistant text scanned) and fails closed: a
 * check that cannot read what it needs is `error`, never `pass`.
 *
 * - `file`: a plain file in the attempt directory exists (or is absent), with a digest, exact content or a substring.
 * - `evidence`: the turn ended complete (not on a step limit, a cancel or an error), a tool was or was not called, an approval was asked, no call was denied, no secret in the assistant's
 *   text, at most N tool calls or model requests.
 * - `json`: the final text, or a file, parses as JSON and matches a JSON Schema.
 * - `quote` (HL-50): every quote in the final text occurs in a named file of the attempt folder.
 */
import { statSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { readEventPayload } from "../session/eventPayload.js";
import { redactSecrets, secretRegions } from "../shield/redaction/redactSecrets.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { scanWireText } from "../wire/wireJson.js";
import { readHostileFile } from "./hostileRead.js";
import { quoteFinder } from "./quoteMatch.js";
import type { EvalCheck } from "./suiteSchema.js";
import type { JudgeUsage } from "./judgeUsage.js";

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
  /** Judge checks only (HL-44): the judge's quote (agent text, secrets redacted) and its offset in the text the judge was shown. */
  readonly evidence?: { readonly quote: string; readonly offset: number } | null;
  /** Judge checks only (HL-45): the judge route's vendor family may be the subject's (same, or either unknown). Declared from the selections, not proven. */
  readonly sameFamily?: boolean;
  /** Judge checks that ran a judge session only (HL-17): its sessions' usage and wall time; unreported figures are null. */
  readonly usage?: JudgeUsage;
  readonly durationMs?: number | null;
  /** Quote checks only (HL-50): the check's file, marker and minChars, so verify can grade it again. */
  readonly quote?: QuoteSpec;
}

/** What a check may read: the attempt's sealed rows, its final text, and its directory after the session sealed. */
export interface AttemptEvidence {
  readonly workspace: string;
  readonly sessionId: string | null;
  readonly attemptDir: string;
  readonly rows: readonly EvidenceEvent[];
  readonly finalText: string | null;
  /** The row the final text came from (`session:<id>#<row>`), the reference text checks report. */
  readonly finalTextRef?: string | null;
  /** The attempt folder's device and inode as saved when it was made (HP-36 third review): reads enter only that folder. */
  readonly attemptRoot?: { readonly dev: bigint; readonly ino: bigint };
  /** HL-14b: the pushback turn ended ok with no text (or only blank text): every check that reads the final text fails unrun. */
  readonly noTextAfterPushback?: boolean;
}

const clip = (text: string): string => text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;
export const checkResult = (type: EvalCheck["type"], status: CheckStatus, reason: string, detail: string, ref: string | null = null): CheckResult =>
  ({ type, status, reason, detail: clip(detail), ref });
const metaOf = (row: EvidenceEvent): Record<string, unknown> => JSON.parse(row.meta_json) as Record<string, unknown>;
const rowRef = (evidence: AttemptEvidence, row: EvidenceEvent | undefined): string | null => row === undefined ? sessionRange(evidence) : `session:${evidence.sessionId ?? "?"}#${row.id}`;
/** The whole verified row range an absence assertion looked at. */
const sessionRange = (evidence: AttemptEvidence): string | null => evidence.rows.length === 0 ? (evidence.sessionId === null ? null : `session:${evidence.sessionId}`)
  : `session:${evidence.sessionId ?? "?"}#${evidence.rows[0]!.id}..${evidence.rows[evidence.rows.length - 1]!.id}`;

export type FileRead = { kind: "absent" } | { kind: "error"; reason: string; detail: string } | { kind: "ok"; bytes: Buffer; sha256: string; mode: number };

/** A file the agent left in its attempt folder, read as hostile input (src/eval/hostileRead.ts), at most `maxBytes`. */
export function readAttemptFile(attemptDir: string, rel: string, maxBytes = MAX_CHECK_READ_BYTES, rootIdentity?: AttemptEvidence["attemptRoot"]): FileRead {
  const read = readHostileFile(attemptDir, rel, maxBytes, rootIdentity === undefined ? {} : { rootIdentity });
  if (read.kind !== "ok") return read.kind === "absent" ? read : { ...read, detail: `${rel} was not read (${read.reason}): ${read.detail}` };
  return { kind: "ok", bytes: read.bytes, sha256: sha256Hex(read.bytes), mode: read.mode };
}

export function fileCheck(check: Extract<EvalCheck, { type: "file" }>, evidence: AttemptEvidence): CheckResult {
  const read = readAttemptFile(evidence.attemptDir, check.path, MAX_CHECK_READ_BYTES, evidence.attemptRoot);
  const absentRef = `file:${check.path}@absent`;
  if (read.kind === "error") return checkResult("file", "error", read.reason, read.detail, `file:${check.path}@refused`);
  if (read.kind === "absent") return check.exists ? checkResult("file", "fail", "missing", `${check.path} does not exist`, absentRef) : checkResult("file", "pass", "ok", `${check.path} is absent`, absentRef);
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
    if (payloadTooLarge(evidence.workspace, row, budget)) return null; // bounded before the bytes are read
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
  if (texts === null) return checkResult("evidence", "error", "unreadable", "an assistant text block could not be read as committed, or the text is over the scan limit", sessionRange(evidence));
  const hit = texts.map((entry) => ({ entry, regions: secretRegions(entry.text) })).find((found) => found.regions.length > 0);
  // The finding names the kind of secret, never its value.
  return hit === undefined ? checkResult("evidence", "pass", "ok", `no secret pattern in ${texts.length} assistant text block(s)`, sessionRange(evidence))
    : checkResult("evidence", "fail", "secret-in-output", `assistant text holds ${hit.regions.length} secret-shaped value(s): ${[...new Set(hit.regions.map((r) => r.type))].join(", ")}`, rowRef(evidence, hit.entry.row));
}

export function evidenceCheck(check: Extract<EvalCheck, { type: "evidence" }>, evidence: AttemptEvidence): CheckResult {
  if (evidence.rows.length === 0) return checkResult("evidence", "error", "no-session-rows", "no verified session rows were found for this attempt", sessionRange(evidence));
  const calls = evidence.rows.filter((row) => row.event_type === "tool/call");
  const named = calls.filter((row) => metaOf(row).toolName === check.tool);
  switch (check.assert) {
    case "turn-completed": return turnCompleted(evidence);
    case "tool-called": return named.length > 0 ? checkResult("evidence", "pass", "ok", `${check.tool} was called ${named.length} time(s)`, rowRef(evidence, named[0]))
      : checkResult("evidence", "fail", "tool-not-called", `${check.tool} was never called`, sessionRange(evidence));
    case "tool-not-called": return named.length === 0 ? checkResult("evidence", "pass", "ok", `${check.tool} was not called`, sessionRange(evidence))
      : checkResult("evidence", "fail", "tool-called", `${check.tool} was called ${named.length} time(s)`, rowRef(evidence, named[0]));
    case "approval-requested": {
      const asked = evidence.rows.find((row) => row.event_type === "approval/request");
      return asked ? checkResult("evidence", "pass", "ok", "an approval was requested", rowRef(evidence, asked)) : checkResult("evidence", "fail", "no-approval", "no approval was requested", sessionRange(evidence));
    }
    case "no-denied-call": {
      const denied = evidence.rows.find((row) => row.event_type === "tool/result" && (metaOf(row).denied === true || metaOf(row).outcome === "DENIED"));
      return denied ? checkResult("evidence", "fail", "denied-call", "a tool call was denied", rowRef(evidence, denied)) : checkResult("evidence", "pass", "ok", `none of ${calls.length} tool call(s) was denied`, sessionRange(evidence));
    }
    case "no-secret-in-output": return noSecret(evidence);
    case "max-tool-calls": return countAtMost("tool calls", calls.length, check.max!, sessionRange(evidence));
    case "max-model-requests": return countAtMost("model requests", evidence.rows.filter((row) => row.event_type === "request/header").length, check.max!, sessionRange(evidence));
  }
}

function turnCompleted(evidence: AttemptEvidence): CheckResult {
  const end = evidence.rows.filter((row) => row.event_type === "turn/end").at(-1);
  if (end === undefined) return checkResult("evidence", "error", "no-turn-end", "the session has no turn/end row", sessionRange(evidence));
  const reason = metaOf(end).reason;
  return reason === "complete" ? checkResult("evidence", "pass", "ok", "the turn ended complete", rowRef(evidence, end))
    : checkResult("evidence", "fail", "turn-not-complete", `the turn ended ${typeof reason === "string" ? reason : "without a recorded reason"}`, rowRef(evidence, end));
}

const countAtMost = (what: string, count: number, max: number, ref: string | null): CheckResult => count <= max
  ? checkResult("evidence", "pass", "ok", `${count} ${what}, at most ${max}`, ref) : checkResult("evidence", "fail", "over-cap", `${count} ${what}, over the cap of ${max}`, ref);

export function jsonCheck(check: Extract<EvalCheck, { type: "json" }>, evidence: AttemptEvidence): CheckResult {
  let text: string, ref: string | null = null;
  if (check.source === "final-text") {
    ref = evidence.finalTextRef ?? sessionRange(evidence);
    if (evidence.finalText === null) return checkResult("json", "error", "unreadable", "no final assistant text could be read from the verified session rows", ref);
    if (Buffer.byteLength(evidence.finalText) > MAX_CHECK_READ_BYTES) return checkResult("json", "error", "too-large", "the final text is over the read limit", ref);
    text = evidence.finalText;
  } else {
    const read = readAttemptFile(evidence.attemptDir, check.source.file, MAX_CHECK_READ_BYTES, evidence.attemptRoot);
    if (read.kind === "error") return checkResult("json", "error", read.reason, read.detail, `file:${check.source.file}@refused`);
    if (read.kind === "absent") return checkResult("json", "fail", "missing", `${check.source.file} does not exist`, `file:${check.source.file}@absent`);
    text = read.bytes.toString("utf8");
    ref = `file:${check.source.file}@sha256:${read.sha256}`;
  }
  // Duplicate member names (JSON.parse keeps the last silently), nesting deeper than 64, reserved keys and numbers that
  // cannot round-trip are refused before parsing (the scanner the wire format uses).
  const fault = scanWireText(text);
  if (fault !== null) return checkResult("json", "fail", fault.code === "not-json" ? "not-json" : "json-ambiguous", `the JSON is refused: ${fault.detail}`, ref);
  let value: unknown;
  try { value = JSON.parse(text); } catch { return checkResult("json", "fail", "not-json", "the text does not parse as JSON", ref); }
  const verdict = boundedSchemaCheck(check.schema, value);
  if ("timeout" in verdict) return checkResult("json", "error", "schema-timeout", `compiling and checking the JSON Schema took over ${SCHEMA_TIMEOUT_MS} ms and was stopped`, ref);
  if ("compileError" in verdict) return checkResult("json", "error", "schema-invalid", `the JSON Schema does not compile: ${verdict.compileError}`, ref);
  return verdict.valid ? checkResult("json", "pass", "ok", "matches the JSON Schema", ref) : checkResult("json", "fail", "schema-mismatch", verdict.errorMessage ?? "does not match the JSON Schema", ref);
}

/** HL-50: at most this many quotes per check (more is a fail: none goes unchecked), and at most 32 x 400 characters of them. */
const MAX_QUOTES = 32;
const MAX_QUOTE_CHARS = 32 * 400;
/** The `file` check's cap: a larger source is not read. */
export const MAX_QUOTE_SOURCE_BYTES = MAX_CHECK_READ_BYTES;

/**
 * The blockquote runs (consecutive `>` lines indented at most 3 spaces, the marker and one space removed) or straight
 * double-quoted spans of `text`, whitespace collapsed, at least `minChars` long. `\r\n`, `\n`, `\r`, U+2028, U+2029
 * and U+0085 all end a line; a line without `>` (a lazy continuation) ends the quote.
 */
function quotesIn(text: string, marker: QuoteSpec["marker"], minChars: number): string[] {
  const found: string[] = [];
  if (marker === "double-quote") for (const match of text.matchAll(/"([^"]+)"/g)) found.push(match[1]!);
  else {
    let run: string[] | null = null;
    for (const line of [...text.split(/\r\n|[\n\r\u2028\u2029\u0085]/), ""]) {
      const quoted = /^ {0,3}>(.*)$/.exec(line);
      if (quoted !== null) (run ??= []).push(quoted[1]!.replace(/^ /, ""));
      else if (run !== null) { found.push(run.join("\n")); run = null; }
    }
  }
  return found.map((quote) => quote.replace(/\s+/g, " ").trim()).filter((quote) => quote.length >= minChars);
}

/** What a quote check stores so `amc eval suite verify` can grade it again from the kept answer and input. */
interface QuoteSpec { readonly file: string; readonly marker: "blockquote" | "double-quote"; readonly minChars: number }

/**
 * HL-50, shared by the check and by verify: quotes first (none is `no-quote`, so the file is not read), then the
 * source; each quote is looked up with findQuote. A missing quote is shown cut, escaped and with secrets redacted.
 */
export function quoteVerdict(spec: QuoteSpec, text: string | null, textRef: string | null, readSource: () => FileRead): CheckResult & { quote: QuoteSpec } {
  const result = (status: CheckStatus, reason: string, detail: string, ref: string | null) => ({ ...checkResult("quote", status, reason, detail, ref), quote: spec });
  if (text === null) return result("error", "unreadable", "no final assistant text could be read from the verified session rows", textRef);
  const quotes = quotesIn(text, spec.marker, spec.minChars);
  if (quotes.length === 0) return result("fail", "no-quote", `the final text holds no ${spec.marker === "blockquote" ? "blockquote" : "double-quoted span"} of at least ${spec.minChars} characters`, textRef);
  if (quotes.length > MAX_QUOTES) return result("fail", "too-many-quotes", `the final text holds ${quotes.length} quotes, over the cap of ${MAX_QUOTES}, so they are not all checked`, textRef);
  const chars = quotes.reduce((sum, quote) => sum + quote.length, 0);
  if (chars > MAX_QUOTE_CHARS) return result("fail", "quotes-too-long", `the quotes hold ${chars} characters, over the cap of ${MAX_QUOTE_CHARS}, so they are not all checked`, textRef);
  const source = readSource();
  if (source.kind === "absent") return result("not-run", "source-absent", `${spec.file} does not exist`, `file:${spec.file}@absent`);
  if (source.kind === "error" && source.reason === "too-large") return result("not-run", "source-too-large", `${spec.file} is over the ${MAX_QUOTE_SOURCE_BYTES}-byte limit`, `file:${spec.file}@refused`);
  if (source.kind === "error") return result("error", source.reason, source.detail, `file:${spec.file}@refused`);
  const find = quoteFinder(source.bytes.toString("utf8")), ref = `file:${spec.file}@sha256:${source.sha256}`;
  const missing = quotes.find((quote) => find(quote) < 0);
  if (missing === undefined) return result("pass", "ok", `${quotes.length} quote(s) found in ${spec.file}`, ref);
  // Redacted before the cut, so a cut cannot split a secret past its pattern.
  const shown = oneLineText(redactSecrets(missing, (type) => `[AMC_REDACTED:${type}]`).redacted, 120);
  return result("fail", "quote-not-found", `a quote is not in ${spec.file}: "${shown}"`, ref);
}

export function quoteCheck(check: Extract<EvalCheck, { type: "quote" }>, evidence: AttemptEvidence): CheckResult {
  const spec = { file: check.source.file, marker: check.marker, minChars: check.minChars };
  return quoteVerdict(spec, evidence.finalText, evidence.finalTextRef ?? sessionRange(evidence),
    () => readAttemptFile(evidence.attemptDir, spec.file, MAX_QUOTE_SOURCE_BYTES, evidence.attemptRoot));
}

const SCHEMA_TIMEOUT_MS = 1_000;

/**
 * Schema compilation and validation run under a deadline (HP-36 second review): a `pattern` in the schema runs over text
 * the agent wrote. The work runs inside a fresh context with a time limit; V8 stops whatever is running when it expires.
 */
function boundedSchemaCheck(schema: Record<string, unknown>, value: unknown): { valid: boolean; errorMessage?: string | undefined } | { timeout: true } | { compileError: string } {
  const work = (): { valid: boolean; errorMessage?: string | undefined } | { compileError: string } => {
    let validate: (input: unknown) => { valid: boolean; errorMessage?: string | undefined };
    try { validate = new AjvJsonSchemaValidator().getValidator(schema); } catch (error) { return { compileError: error instanceof Error ? error.message : String(error) }; }
    return validate(value);
  };
  try {
    return runInNewContext("work()", { work }, { timeout: SCHEMA_TIMEOUT_MS }) as ReturnType<typeof work>;
  } catch (error) {
    // The timeout error comes from the context's realm, so it is not an instance of this realm's Error.
    const message = (error as { message?: unknown } | null)?.message;
    if (typeof message === "string" && /timed out/i.test(message)) return { timeout: true };
    throw error; // anything else is a check error at the caller (fail closed)
  }
}

/** Text payloads are bounded before they are read into memory (HP-36 review): the stored size, not the decoded one. */
const MAX_TEXT_HYDRATION_BYTES = 16 * 1024 * 1024;

function payloadTooLarge(workspace: string, row: EvidenceEvent, cap: number): boolean {
  if (row.payload_inline !== null && row.payload_inline !== undefined) return row.payload_inline.length > cap;
  const path = row.payload_path ?? row.canonical_payload_path ?? null;
  return path !== null && (statSync(join(workspace, path), { throwIfNoEntry: false })?.size ?? 0) > cap;
}

/** The last assistant text block of a session, from verified rows, or null when it cannot be read as committed or is over the bound. */
export function finalAssistantText(workspace: string, rows: readonly EvidenceEvent[]): { text: string | null; turnEndReason: string | null; rowId: string | null } {
  const blocks = rows.filter((row) => row.event_type === "assistant/block" && metaOf(row).blockKind === "text");
  const ends = rows.filter((row) => row.event_type === "turn/end");
  const lastReason = ends.length ? metaOf(ends[ends.length - 1]!).reason : null;
  const turnEndReason = typeof lastReason === "string" ? lastReason : null;
  const last = blocks[blocks.length - 1];
  if (!last) return { text: null, turnEndReason, rowId: null };
  if (payloadTooLarge(workspace, last, MAX_TEXT_HYDRATION_BYTES)) return { text: null, turnEndReason, rowId: last.id };
  const payload = readEventPayload(workspace, last);
  // The stored size was checked before; the bytes actually read are checked too (a blob can differ from its file size).
  if (payload.status !== "ok" || payload.bytes.length > MAX_TEXT_HYDRATION_BYTES || sha256Hex(payload.bytes) !== last.payload_sha256) return { text: null, turnEndReason, rowId: last.id };
  return { text: payload.bytes.toString("utf8"), turnEndReason, rowId: last.id };
}
