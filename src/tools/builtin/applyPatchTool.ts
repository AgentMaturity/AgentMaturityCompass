import { statSync } from "node:fs";
import { z } from "zod";
import { sessionPayloadCap } from "../../session/sessionPayloadCap.js";
import { sha256Hex } from "../../utils/hash.js";
import { defineTool } from "../toolRegistry.js";
import type { FileChange, ToolBodyResult, ToolDefinition, ToolExecution } from "../toolTypes.js";
import { MAX_PATCH_BYTES, parsePatch, type PatchSection } from "./applyPatchParse.js";
import { applyHunks, locateBudget, type HunkPlan, type LocateBudget } from "./applyPatchPlan.js";
import { commitPlanned, CommitStopped, readBeforeWrite, refuseBeforeWrite, refuseRedactionPlaceholder, shownDiff, staleReadNote, strictJsonNote, utf8, type PlannedChange } from "./fsWritePrimitives.js";
import type { PinnedRunOptions } from "./pinnedWriteHelper.js";
import type { FileCheckpoint } from "./fileCheckpoint.js";
import type { ReadBeforeEditLedger } from "./readBeforeEdit.js";
import { insideWorkspaceNoLinks } from "./workspacePath.js";

/**
 * `apply_patch` (SH-TOOLS-01): the Codex multi-file patch format through the same read-before-edit ledger, workspace
 * bound and signed path policy as `fs.write`/`fs.edit`.
 *
 * Two phases. Phase 1 reads, checks and plans every section and writes nothing: any refusal there is a definite
 * failure with no effect, including a read that fails for any reason but absence (a directory in the way, no
 * permission). Phase 1 also projects the call's `fileChanges` evidence and refuses a patch whose evidence row would
 * not fit the workspace's signed per-event payload cap: the edit must never land while its evidence is lost. Phase 2
 * re-checks every section against the bytes phase 1 planned on (all of them before any lands), then lands them in order
 * through one helper process (./pinnedWriteHelper.ts), which checks each again right before its system call. A phase-2
 * failure after some files were written is reported, not hidden: the result is `ok: false, effect: "applied"` (or
 * `"unknown"` when the helper process died, with the file it was changing named as maybe written), its output lists the
 * files written and not written (from what actually landed), and `fileChanges` names every file that changed. There is
 * no rollback; the files written hold exactly the planned bytes.
 *
 * Paths must not traverse a symlink below the workspace root (`insideWorkspaceNoLinks`): a delete or move acts on the
 * entry named, never on a link's target elsewhere in the workspace, which the signed `allow.paths` globs never saw.
 * Two paths that differ only by case or Unicode normalization are one file on the volumes most agents run on, so they
 * are refused as a duplicate on every platform. A move keeps the source file's permission bits.
 */

const argsSchema = z.object({ patch: z.string().min(1).max(MAX_PATCH_BYTES) }).strict();

/** Room left in the audit payload for its other fields beside `fileChanges`. */
const EVIDENCE_HEADROOM_BYTES = 4_096;

interface Target { readonly full: string; readonly rel: string; readonly path: string }

type Operation =
  | { readonly kind: "add"; readonly target: Target; readonly after: Buffer }
  | { readonly kind: "delete"; readonly target: Target; readonly before: Buffer; readonly diff: string }
  | { readonly kind: "update"; readonly target: Target; readonly before: Buffer; readonly after: Buffer; readonly diff: string;
      readonly truncated: boolean; readonly moveTo: Target | null; readonly mode: number | null; readonly notes: readonly string[]; readonly replacements: number;
      readonly matches: HunkPlan["matches"] };

function resolveTarget(execution: ToolExecution, path: string): Target {
  try {
    return { ...insideWorkspaceNoLinks(execution.workspace, path), path };
  } catch (error) {
    throw refuseBeforeWrite(error instanceof Error ? error.message : String(error));
  }
}

/** Phase 1: every section checked and planned, nothing written. */
function planSection(execution: ToolExecution, ledger: ReadBeforeEditLedger, section: PatchSection, budget: LocateBudget): Operation {
  const target = resolveTarget(execution, section.path);
  const agent = execution.agentId;
  if (section.kind === "add") {
    for (const line of section.lines) refuseRedactionPlaceholder(line, "apply_patch");
    if (readBeforeWrite(target.full, section.path) !== null) throw refuseBeforeWrite(`"${section.path}" already exists; use Update File to change it`);
    const verdict = ledger.mayWrite(agent, target.full);
    if (!verdict.ok) throw refuseBeforeWrite(verdict.reason);
    return { kind: "add", target, after: Buffer.from(section.lines.length === 0 ? "" : `${section.lines.join("\n")}\n`, "utf8") };
  }
  const before = readBeforeWrite(target.full, section.path);
  if (before === null) throw refuseBeforeWrite(`"${section.path}" does not exist`);
  const verdict = ledger.mayEdit(agent, target.full, sha256Hex(before));
  if (!verdict.ok) throw refuseBeforeWrite(verdict.reason);
  if (section.kind === "delete") {
    return { kind: "delete", target, before, diff: shownDiff(target.rel, before, Buffer.alloc(0)).text };
  }
  for (const hunk of section.hunks) {
    for (const line of hunk.lines) {
      if (line.op === "+") refuseRedactionPlaceholder(line.text, "apply_patch");
    }
  }
  const text = utf8(before);
  if (text === null) throw refuseBeforeWrite(`"${section.path}" is not valid UTF-8; apply_patch would change bytes it was not asked to change`);
  let plan;
  try {
    plan = applyHunks(text, section.hunks, section.path, budget, ledger.seenLines(execution.agentId, target.full));
  } catch (error) {
    throw refuseBeforeWrite(error instanceof Error ? error.message : String(error));
  }
  let moveTo: Target | null = null;
  let mode: number | null = null;
  if (section.moveTo !== null) {
    moveTo = resolveTarget(execution, section.moveTo);
    if (readBeforeWrite(moveTo.full, section.moveTo) !== null) throw refuseBeforeWrite(`Move to "${section.moveTo}" refused: a file exists there`);
    const allowed = ledger.mayWrite(agent, moveTo.full);
    if (!allowed.ok) throw refuseBeforeWrite(allowed.reason);
    try {
      mode = statSync(target.full).mode & 0o7777;
    } catch (error) {
      throw refuseBeforeWrite(`"${section.path}": ${error instanceof Error ? error.message : String(error)}`.split(target.full).join(section.path));
    }
  }
  const after = Buffer.from(plan.after, "utf8");
  const diff = shownDiff(moveTo?.rel ?? target.rel, before, after);
  return { kind: "update", target, before, after, diff: diff.text, truncated: diff.truncated, moveTo, mode, notes: plan.notes, replacements: plan.removed + plan.added, matches: plan.matches };
}

const change = (rel: string, before: Buffer | null, after: Buffer | null, replacements: number | null, diff: string | null, truncated = false,
  matches: HunkPlan["matches"] = []): FileChange => ({
  path: rel, beforeSha256: before === null ? null : sha256Hex(before), afterSha256: after === null ? null : sha256Hex(after),
  bytesBefore: before?.length ?? 0, bytesAfter: after?.length ?? 0, replacements, diffSha256: diff === null ? null : sha256Hex(diff), diffTruncated: truncated,
  ...(matches.length === 0 ? {} : { canonicalMatches: matches })
});

/** The evidence one operation will carry once it lands, in the order phase 2 lands it. */
function plannedChanges(op: Operation): FileChange[] {
  if (op.kind === "add") return [change(op.target.rel, null, op.after, null, null)];
  if (op.kind === "delete") return [change(op.target.rel, op.before, null, null, op.diff)];
  if (op.moveTo === null) return [change(op.target.rel, op.before, op.after, op.replacements, op.diff, op.truncated, op.matches)];
  return [change(op.moveTo.rel, null, op.after, op.replacements, op.diff, op.truncated, op.matches), change(op.target.rel, op.before, null, null, null)];
}

/** Phase 2's changes for one operation, in the order `plannedChanges` lists their evidence: a move writes, then removes. */
function plannedWrites(op: Operation): PlannedChange[] {
  const write = (target: Target, after: Buffer, mode?: number): PlannedChange =>
    ({ kind: "write", full: target.full, path: target.path, before: null, after, makeFolders: true, ...(mode === undefined ? {} : { mode }) });
  if (op.kind === "add") return [write(op.target, op.after)];
  const remove: PlannedChange = { kind: "remove", full: op.target.full, path: op.target.path, before: op.before };
  if (op.kind === "delete") return [remove];
  if (op.moveTo === null) return [{ kind: "write", full: op.target.full, path: op.target.path, before: op.before, after: op.after, makeFolders: false }];
  return [write(op.moveTo, op.after, op.mode ?? undefined), remove];
}

const describe = (op: Operation): string => op.kind === "add" ? `added ${op.target.path} (${op.after.length} bytes)`
  : op.kind === "delete" ? `deleted ${op.target.path}`
    : op.moveTo === null ? `updated ${op.target.path} (${op.replacements} line${op.replacements === 1 ? "" : "s"} changed)`
      : `moved ${op.target.path} to ${op.moveTo.path} (${op.replacements} line${op.replacements === 1 ? "" : "s"} changed)`;

const diffOf = (op: Operation): string => op.kind === "add" ? "" : op.diff;

const targetsOf = (op: Operation): Target[] => [op.target, ...(op.kind === "update" && op.moveTo !== null ? [op.moveTo] : [])];

/** One key per real file on a case-insensitive volume: NFC and case only, never compatibility forms. */
const fileKey = (full: string): string => full.normalize("NFC").toLowerCase();

/** HP-06: each file's prior bytes, kept for every section before the first one lands. */
function checkpointAll(checkpoint: FileCheckpoint | undefined, execution: ToolExecution, operations: readonly Operation[]): void {
  for (const op of operations) {
    if (op.kind === "add") checkpoint?.(execution, op.target.rel, null, op.after);
    else if (op.kind === "delete") checkpoint?.(execution, op.target.rel, op.before, null);
    else if (op.moveTo === null) checkpoint?.(execution, op.target.rel, op.before, op.after);
    else { checkpoint?.(execution, op.moveTo.rel, null, op.after); checkpoint?.(execution, op.target.rel, op.before, null); }
  }
}

export function applyPatchTool(deps: { readonly ledger: ReadBeforeEditLedger; readonly checkpoint?: FileCheckpoint; readonly pinned?: PinnedRunOptions }): ToolDefinition {
  const { ledger } = deps;
  return defineTool({
    name: "apply_patch",
    actionClass: "WRITE_LOW",
    description:
      "Apply a Codex-format patch to workspace files you have read: \"*** Begin Patch\", then sections \"*** Add File: p\" " +
      "(lines prefixed +), \"*** Delete File: p\", \"*** Update File: p\" (optional \"*** Move to: q\", then hunks starting " +
      "\"@@\" with lines prefixed space, - or +; \"*** End of File\" anchors a hunk at the end), then \"*** End Patch\". " +
      "Every section is checked before any file is written; each hunk must match exactly once. Returns one unified diff per file.",
    parameters: {
      type: "object",
      properties: {
        patch: { type: "string", minLength: 1, maxLength: MAX_PATCH_BYTES, description: "the patch text, from *** Begin Patch to *** End Patch" }
      },
      required: ["patch"],
      additionalProperties: false
    },
    body: (execution): ToolBodyResult => {
      const parsed = argsSchema.safeParse(execution.arguments);
      if (!parsed.success) throw refuseBeforeWrite(parsed.error.message);
      let sections: PatchSection[];
      try {
        sections = parsePatch(parsed.data.patch);
      } catch (error) {
        throw refuseBeforeWrite(error instanceof Error ? error.message : String(error));
      }
      // One locate budget for the whole call: many cheap hunks across sections must not add up to minutes.
      const budget = locateBudget();
      const operations = sections.map((section) => planSection(execution, ledger, section, budget));
      // Lexical duplicates were refused by the parser; two spellings of one real file (a link-free path resolved two
      // ways, or a case or normalization variant) are refused here.
      const touched = new Set<string>();
      for (const op of operations) {
        for (const target of targetsOf(op)) {
          const key = fileKey(target.full);
          if (touched.has(key)) throw refuseBeforeWrite(`the patch names one file twice (paths differing only by case or Unicode form count as one): ${target.path}`);
          touched.add(key);
        }
      }
      // The evidence this call will write, bounded before anything lands: a row the ledger refuses loses the audit of
      // an edit that happened and wedges the session.
      const changes = operations.map(plannedChanges);
      const evidenceBytes = Buffer.byteLength(JSON.stringify({ fileChanges: changes.flat() }), "utf8");
      let cap: number;
      try {
        cap = sessionPayloadCap(execution.workspace);
      } catch (error) {
        throw refuseBeforeWrite(`the workspace's per-event payload cap could not be read (${error instanceof Error ? error.message : String(error)}); nothing was written`);
      }
      if (evidenceBytes + EVIDENCE_HEADROOM_BYTES > cap) {
        throw refuseBeforeWrite(`the patch's ${changes.flat().length} file changes need ${evidenceBytes} bytes of evidence, over this workspace's ${cap}-byte per-event payload cap; split the patch into smaller calls`);
      }
      const notes = operations.flatMap((op) => (op.kind === "update" ? op.notes : []));
      const render = (head: string, ops: readonly Operation[]): string =>
        [head, ...ops.map(describe), ...notes.map((note) => `[amc: ${note}]`), ...ops.map(diffOf).filter((diff) => diff !== "")].join("\n");
      if (execution.effectiveMode === "SIMULATE") {
        return { ok: true, output: render(`SIMULATE apply_patch: ${operations.length} file(s), nothing written`, operations), bytes: 0 };
      }
      checkpointAll(deps.checkpoint, execution, operations);
      const planned = operations.flatMap(plannedWrites);
      const sectionOf = operations.flatMap((op, index) => plannedWrites(op).map(() => index));
      const all = changes.flat();
      const remember = (count: number): void => {
        for (const change of planned.slice(0, count)) if (change.kind === "write") ledger.recordRead(execution.agentId, change.full, change.after);
      };
      try {
        commitPlanned(execution, ledger, planned, deps.pinned);
      } catch (error) {
        if (!(error instanceof CommitStopped)) throw error;
        remember(error.landed);
        const landed = all.slice(0, error.landed);
        if (landed.length === 0 && !error.unknown) throw refuseBeforeWrite(error.message);
        // From what landed, not from the section index: a move whose target was written before its source delete
        // failed has written one file and not the other.
        const index = sectionOf[error.landed] ?? operations.length - 1;
        const written = new Set(landed.map((entry) => entry.path));
        const maybe = error.unknown ? planned[error.landed]?.path : undefined;
        const output = [`apply_patch stopped at section ${index + 1} of ${operations.length}: ${error.message}`,
          `written: ${operations.flatMap(targetsOf).filter((target) => written.has(target.rel)).map((target) => target.path).join(", ")}`,
          ...(maybe === undefined ? [] : [`may have been written: ${maybe}`]),
          `not written: ${operations.flatMap(targetsOf).filter((target) => !written.has(target.rel) && target.path !== maybe).map((target) => target.path).join(", ")}`,
          ...operations.slice(0, index).map(diffOf).filter((diff) => diff !== "")].join("\n");
        return { ok: false, output, effect: error.unknown ? "unknown" : "applied", fileChanges: landed };
      }
      remember(planned.length);
      const landed = all;
      const bytes = landed.reduce((sum, entry) => sum + entry.bytesAfter, 0);
      const jsonNotes = operations.map(op => op.kind === "delete" ? "" : strictJsonNote((op.kind === "update" && op.moveTo !== null ? op.moveTo : op.target).path, op.after)).join("");
      const staleNotes = operations.map(op => op.kind === "update" && op.moveTo === null ? staleReadNote(op.target.path, op.after) : "").join("");
      return { ok: true, output: render(`applied patch: ${operations.length} file(s)`, operations) + staleNotes + jsonNotes, bytes, effect: "applied", fileChanges: landed };
    }
  });
}
