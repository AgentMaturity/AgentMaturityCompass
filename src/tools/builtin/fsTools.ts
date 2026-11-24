import { z } from "zod";
import { sha256Hex } from "../../utils/hash.js";
import { defineTool } from "../toolRegistry.js";
import type { ToolDefinition, ToolExecution } from "../toolTypes.js";
import type { FileCheckpoint } from "./fileCheckpoint.js";
import type { ReadBeforeEditLedger } from "./readBeforeEdit.js";
import { closestMatchHint } from "./editHint.js";
import { FORM_WORDS } from "./editMatch.js";
import { EditPlanError, planLiteralEdits, type LiteralEdit } from "./fsEditPlan.js";
import { scanRegularFile } from "./fsRegularFile.js";
import { commitOne, readBeforeWrite, refuseBeforeWrite, refuseRedactionPlaceholder, shownDiff, strictJsonNote, utf8, writeTarget } from "./fsWritePrimitives.js";
import type { PinnedRunOptions } from "./pinnedWriteHelper.js";
import { readPinnedFile } from "../../toolhub/toolhubExecutors/pinnedRead.js";
import { confinedRoot, insideWorkspace } from "./workspacePath.js";

export { insideWorkspace } from "./workspacePath.js";

/**
 * Filesystem tools (P4.3).
 *
 * Three tools and one policy. The policy — read before you edit — lives in `readBeforeEdit.ts` and is threaded through
 * here rather than reimplemented, because a rule enforced in three bodies is a rule that will shortly be enforced in
 * two. The workspace bound (`workspacePath.ts`) and the write primitives (`fsWritePrimitives.ts`) are shared with
 * `apply_patch` for the same reason.
 */

const readArgs = z.object({
  path: z.string().min(1),
  maxBytes: z.number().int().positive().max(10_000_000).default(400_000),
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(20_000).optional()
});
const writeArgs = z.object({ path: z.string().min(1), content: z.string() });
const literalEdit = z.strictObject({ find: z.string().min(1), replace: z.string(), replaceAll: z.boolean().optional() });
// Exclusivity is checked here, not with `oneOf` in the published schema, which some providers reject.
const editArgs = z.object({
  path: z.string().min(1),
  find: z.string().min(1).optional(),
  replace: z.string().optional(),
  replaceAll: z.boolean().optional(),
  edits: z.array(literalEdit).min(1).max(50).optional()
}).refine(
  (args) => args.edits === undefined
    ? args.find !== undefined && args.replace !== undefined
    : args.find === undefined && args.replace === undefined && args.replaceAll === undefined,
  { message: "pass either find and replace (with optional replaceAll) or edits, not both" }
);

/** HP-14: the names other agent harnesses give these parameters. Renamed only when the parameter itself is absent. */
const PATH_ALIAS = { aliases: { file_path: "path" } } as const;
// `edits` carries file content: never wrapped or parsed from text.
const EDIT_DRIFT = { aliases: { file_path: "path", old_string: "find", new_string: "replace", replace_all: "replaceAll" }, exact: ["edits"] } as const;

const DEFAULT_LINE_LIMIT = 2_000;
/** Header-only signatures: the retained prefix is enough to name a common binary type (R15). */
function binaryMediaType(prefix: Buffer): string {
  if (prefix.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return "image/png";
  if (prefix.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (prefix.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (prefix.subarray(0, 4).toString("latin1") === "RIFF" && prefix.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (prefix.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return "application/octet-stream";
}

/** Stream the full observation while retaining only a capped raw prefix or numbered line range. */
/**
 * The file's bytes through `consume`: from disk, or for a confined call (HP-36 fifth review) through the pinned reader
 * with the saved attempt folder as the held root, so the open happens inside that folder whatever is at its path.
 */
function observe(full: string, path: string, boundary: ToolExecution["fileBoundary"], consume: (chunk: Buffer) => void): { readonly digest: string; readonly bytes: number } {
  if (boundary === undefined) return scanRegularFile(full, consume);
  // ponytail: the confined read holds the whole file in memory (attempt files are small); stream it if that changes.
  const bytes = readPinnedFile(confinedRoot(boundary), full);
  if (bytes === null) throw Object.assign(new Error(`"${path}" does not exist`), { code: "ENOENT" });
  for (let at = 0; at < bytes.length; at += 64 * 1024) consume(bytes.subarray(at, at + 64 * 1024));
  return { digest: sha256Hex(bytes), bytes: bytes.length };
}

function readPresentation(full: string, path: string, maxBytes: number, range: { offset: number; limit: number } | null, boundary?: ToolExecution["fileBoundary"]) {
  const chunks: Buffer[] = [];
  let retained = 0;
  let shownBytes = 0;
  const append = (chunk: Buffer): void => {
    shownBytes += chunk.length;
    // Up to four lookahead bytes let the final cut keep a whole UTF-8 character.
    const count = Math.min(chunk.length, maxBytes + 4 - retained);
    if (count > 0) {
      chunks.push(Buffer.from(chunk.subarray(0, count)));
      retained += count;
    }
  };
  const decoder = range === null ? null : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let line = 1;
  let lineStarted = false;
  let selectedLines = 0;
  let endsWithNewline = true;
  const notText = () => new Error(`"${path}" is not UTF-8 text (binary or another encoding); read it without offset and limit`);
  const observation = observe(full, path, boundary, chunk => {
    if (range === null) { append(chunk); return; }
    try {
      if (chunk.includes(0)) throw notText();
      decoder!.decode(chunk, { stream: true });
    } catch { throw notText(); }
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      if (line >= range.offset && line - range.offset < range.limit) {
        if (!lineStarted) {
          append(Buffer.from(`${selectedLines === 0 ? "" : "\n"}${String(line).padStart(6)}\t`, "utf8"));
          selectedLines++;
          lineStarted = true;
        }
        append(chunk.subarray(start, end));
      }
      endsWithNewline = newline !== -1;
      if (newline === -1) break;
      line++;
      lineStarted = false;
      start = newline + 1;
    }
  });
  if (decoder !== null) {
    try { decoder.decode(); } catch { throw notText(); }
  }
  const totalLines = line - (endsWithNewline ? 1 : 0);
  if (range !== null && range.offset > totalLines) {
    throw new Error(`offset ${range.offset} is past the end of the file (${totalLines} lines)`);
  }
  const shown = Buffer.concat(chunks, retained);
  let end = Math.min(shown.length, maxBytes);
  // A cut before a continuation byte falls inside its character: omit that character.
  while (end > 0 && end < shown.length && (shown[end]! & 0xc0) === 0x80) end--;
  const slice = shown.subarray(0, end);
  const truncated = shownBytes > slice.length
    ? `\n[amc: truncated at ${maxBytes} bytes; ${shownBytes - slice.length} more]`
    : "";
  const trailer = range === null ? "" : `\n[amc: lines ${range.offset}-${Math.min(totalLines, range.offset + range.limit - 1)} of ${totalLines}]`;
  // A NUL in the first 8 KB marks binary content (grep's heuristic): describe it rather than decode bytes into the
  // model's context and the ledger. NUL-free invalid UTF-8 (Latin-1, CP1252) is still shown, lossily and labelled.
  if (range === null && slice.subarray(0, 8_000).includes(0)) {
    const description = `[amc: "${path}" is binary (${binaryMediaType(slice)}, ${observation.bytes} bytes, sha256 ${observation.digest}); fs.read shows UTF-8 text only]`;
    return { ...observation, retainedBytes: 0, seen: null, output: description };
  }
  const notice = range === null && utf8(slice) === null ? "\n[amc: not valid UTF-8; shown with replacement characters]" : "";
  // HP-13: the lines this read showed, so a later edit's hint stays inside them (null: the whole file).
  const shownLines = slice.toString("utf8").split("\n").length;
  const seen: readonly [number, number] | null = range === null ? (truncated === "" ? null : [1, shownLines])
    : [range.offset, Math.min(totalLines, range.offset + (truncated === "" ? range.limit : shownLines) - 1)];
  return { ...observation, retainedBytes: slice.length, seen, output: `${slice.toString("utf8")}${truncated}${notice}${trailer}` };
}

function editsOf(args: z.infer<typeof editArgs>): LiteralEdit[] {
  if (args.edits !== undefined) return args.edits;
  return [{ find: args.find ?? "", replace: args.replace ?? "", ...(args.replaceAll === undefined ? {} : { replaceAll: args.replaceAll }) }];
}

/** The file's dominant line ending, in words for a result line. */
const eolName = (bytes: Buffer): string => {
  const text = bytes.toString("utf8"), crlf = text.split("\r\n").length - 1, cr = text.split("\r").length - 1 - crlf, lf = text.split("\n").length - 1 - crlf;
  return crlf > lf && crlf >= cr ? "CRLF" : cr > lf && cr > crlf ? "CR" : "LF";
};

const withDiff = (head: string, diff: string): string => (diff === "" ? head : `${head}\n${diff}`);

export interface FsToolDeps {
  readonly ledger: ReadBeforeEditLedger;
  /** HP-06: keeps a file's prior bytes before a write lands (./fileCheckpoint.ts). */
  readonly checkpoint?: FileCheckpoint;
  /** Tests only: the write helper's hook, timeout or command (./pinnedWriteHelper.ts). Never set by production code. */
  readonly pinned?: PinnedRunOptions;
}

export function fsTools(deps: FsToolDeps): readonly ToolDefinition[] {
  const { ledger } = deps;

  const simulated = (execution: ToolExecution): boolean => execution.effectiveMode === "SIMULATE";

  return [
    defineTool({
      name: "fs.read",
      argumentDrift: PATH_ALIAS,
      actionClass: "READ_ONLY",
      description:
        "Read a regular file from the workspace, with file content capped at maxBytes on UTF-8 character boundaries. " +
        "Binary content (a NUL byte in the first 8 KB) is described by media type, size and sha256, not shown. " +
        "With offset or limit, returns numbered UTF-8 lines: each line is its number " +
        "right-aligned in 6 columns, a tab, then the text. The number and tab are not part of the file; leave them out " +
        "of fs.edit find text.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "workspace-relative path" },
          maxBytes: { type: "integer", minimum: 1, maximum: 10_000_000, description: "bytes to return before truncating" },
          offset: { type: "integer", minimum: 1, description: "1-based first line to return" },
          limit: { type: "integer", minimum: 1, maximum: 20000, description: "lines to return (default 2000)" }
        },
        required: ["path"]
      },
      body: (execution) => {
        const args = readArgs.parse(execution.arguments);
        const { full } = insideWorkspace(execution.workspace, args.path, execution.fileBoundary);
        const range = args.offset === undefined && args.limit === undefined
          ? null
          : { offset: args.offset ?? 1, limit: args.limit ?? DEFAULT_LINE_LIMIT };
        const shown = readPresentation(full, args.path, args.maxBytes, range, execution.fileBoundary);
        // The streamed digest covers bytes outside the retained prefix/range too.
        ledger.recordReadDigest(execution.agentId, full, shown.digest, shown.seen);
        return { ok: true, output: shown.output, bytes: shown.retainedBytes };
      }
    }),

    defineTool({
      name: "fs.write",
      argumentDrift: PATH_ALIAS,
      actionClass: "WRITE_LOW",
      description:
        "Write a UTF-8 file, creating it if absent. Overwriting an existing file requires reading it first, and returns a unified diff.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "workspace-relative path" },
          content: { type: "string" }
        },
        required: ["path", "content"]
      },
      body: (execution) => {
        const args = writeArgs.parse(execution.arguments);
        refuseRedactionPlaceholder(args.content, "fs.write");
        const { full, rel } = writeTarget(execution.workspace, args.path, execution.fileBoundary);
        const before = readBeforeWrite(full, args.path, execution.fileBoundary);
        const verdict = ledger.mayWrite(execution.agentId, full, before === null ? undefined : sha256Hex(before));
        if (!verdict.ok) throw refuseBeforeWrite(verdict.reason);
        const after = Buffer.from(args.content, "utf8");
        const diff = before === null ? null : shownDiff(rel, before, after);
        if (simulated(execution)) {
          return { ok: true, output: withDiff(`SIMULATE fs.write ${args.path} (${after.length} bytes)`, diff?.text ?? ""), bytes: 0 };
        }
        deps.checkpoint?.(execution, rel, before, after);
        commitOne(execution, ledger, { kind: "write", full, path: args.path, before, after, makeFolders: true }, deps.pinned);
        // Refresh: the agent now knows this file's contents, because it just
        // produced them.
        ledger.recordRead(execution.agentId, full, after);
        const change = {
          path: rel, beforeSha256: before === null ? null : sha256Hex(before), afterSha256: sha256Hex(after),
          bytesBefore: before?.length ?? 0, bytesAfter: after.length, replacements: null,
          diffSha256: diff === null ? null : sha256Hex(diff.text), diffTruncated: diff?.truncated ?? false
        };
        return { ok: true, output: (diff === null ? `created ${args.path}` : withDiff(`wrote ${args.path}`, diff.text)) + strictJsonNote(args.path, after), bytes: after.length, fileChanges: [change] };
      }
    }),

    defineTool({
      name: "fs.edit",
      argumentDrift: EDIT_DRIFT,
      actionClass: "WRITE_LOW",
      description:
        "Replace exact text in a workspace file you have read, and return a unified diff. Give find and replace (the text " +
        "must appear exactly once, or set replaceAll), or edits: up to 50 such replacements applied in order, all or " +
        "nothing. Text is literal; fs.read line-number prefixes are not part of the file.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "workspace-relative path" },
          find: { type: "string", description: "exact text to replace; must appear exactly once unless replaceAll is true" },
          replace: { type: "string" },
          replaceAll: { type: "boolean", description: "replace every occurrence of find (at least one)" },
          edits: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            description: "instead of find and replace: several edits applied in order to one read of the file, all or nothing",
            items: {
              type: "object",
              properties: {
                find: { type: "string" },
                replace: { type: "string" },
                replaceAll: { type: "boolean" }
              },
              required: ["find", "replace"],
              additionalProperties: false
            }
          }
        },
        required: ["path"]
      },
      body: (execution) => {
        const args = editArgs.parse(execution.arguments);
        // SH-SANDBOX-06: an argument check, so it comes before any policy verdict names another reason.
        const edits = editsOf(args);
        for (const edit of edits) refuseRedactionPlaceholder(edit.replace, "fs.edit");
        const { full, rel } = writeTarget(execution.workspace, args.path, execution.fileBoundary);
        // Read before the policy check, and write only if the file still holds
        // these bytes: the plan, the diff and the evidence all describe them.
        const raw = readBeforeWrite(full, args.path, execution.fileBoundary);
        const verdict = ledger.mayEdit(execution.agentId, full, raw === null ? undefined : sha256Hex(raw));
        if (!verdict.ok) throw refuseBeforeWrite(verdict.reason);
        if (raw === null) throw refuseBeforeWrite(`"${args.path}" changed while this call ran — read it again, then retry`);
        const before = utf8(raw);
        if (before === null) {
          throw refuseBeforeWrite(`"${args.path}" is not valid UTF-8; fs.edit would change bytes it was not asked to change`);
        }
        let plan;
        try {
          plan = planLiteralEdits(before, edits, args.path);
        } catch (error) {
          // HP-13: after the read-before-edit check, so the hint shows only a file this agent may edit. File text: fenced.
          const hint = error instanceof EditPlanError && error.unmatched !== null
            ? closestMatchHint(error.unmatched.text, error.unmatched.find, args.path, ledger.seenLines(execution.agentId, full)) : null;
          const message = (error instanceof Error ? error.message : String(error)) + (hint === null ? "" : `. ${hint}`);
          // A canonical refusal is named in the audit row (by name only); every other refusal stays as before.
          if (error instanceof EditPlanError && error.refusal !== null) return { ok: false, output: message, effect: "not_applied", refusal: error.refusal };
          throw refuseBeforeWrite(message);
        }
        const after = Buffer.from(plan.after, "utf8");
        const diff = shownDiff(rel, raw, after);
        const matched = plan.matches.map((match) => `${plan.matches.length === 1 && edits.length === 1 ? "the text" : `edit ${match.edit}`} matched ${FORM_WORDS[match.form]}`);
        const converted = plan.lineEndingsChanged.length === 0 ? []
          : [`your replacement's line endings were written as the file's (${eolName(after)})`];
        const summary = `${plan.replacements} replacement${plan.replacements === 1 ? "" : "s"}${[...matched, ...converted].map((part) => `; ${part}`).join("")}`;
        if (simulated(execution)) {
          return { ok: true, output: withDiff(`SIMULATE fs.edit ${args.path} (${summary})`, diff.text), bytes: 0 };
        }
        deps.checkpoint?.(execution, rel, raw, after);
        commitOne(execution, ledger, { kind: "write", full, path: args.path, before: raw, after, makeFolders: false }, deps.pinned);
        ledger.recordRead(execution.agentId, full, after);
        const change = {
          path: rel, beforeSha256: sha256Hex(raw), afterSha256: sha256Hex(after), bytesBefore: raw.length,
          bytesAfter: after.length, replacements: plan.replacements, diffSha256: sha256Hex(diff.text), diffTruncated: diff.truncated,
          ...(plan.matches.length === 0 ? {} : { canonicalMatches: plan.matches })
        };
        return { ok: true, output: withDiff(`edited ${args.path} (${summary})`, diff.text) + strictJsonNote(args.path, after), bytes: after.length, fileChanges: [change] };
      }
    })
  ];
}
