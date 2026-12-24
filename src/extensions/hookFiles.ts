import { lstatSync } from "node:fs";
import { resolve } from "node:path";
import { eachFile } from "../tools/builtin/fileApproval.js";
import { readRegularFile } from "../tools/builtin/fsRegularFile.js";
import { insideWorkspace, insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import type { ToolExecution } from "../tools/toolTypes.js";
import { sha256Hex } from "../utils/hash.js";

/**
 * The files of a call, for its hooks. `sh` cannot read JSON, so a hook gets them in AMC_HOOK_FILES, one full path on each
 * line. Two rules, because two kinds of hooks read them:
 *
 * BEFORE A CALL a hook may be a guard, so it gets every file that the call names, also one that is not there yet and both
 * ends of a move, each at the place that the tool would open. A name that cannot stand on a line refuses the call. A call
 * whose files cannot be told goes without the variable; the tool resolves the same way and refuses it.
 *
 * AFTER A CALL a hook may change what it gets, with the person's rights and outside the fence. It gets only what the call
 * wrote: usual files inside the folder with no link on the way, looked at again right before each hook.
 */
const WRITES: ReadonlySet<string> = new Set(["fs.write", "fs.edit", "apply_patch"]);
const NAMES_ONE: ReadonlySet<string> = new Set(["fs.read", "ls", "glob", "grep"]);
/** Linux takes 128 KiB for one variable. */
const ROOM = 100_000;
const BREAK = /[\r\n]/;
const oneLine = (paths: readonly string[]): boolean => !paths.some(path => BREAK.test(path)) && Buffer.byteLength(paths.join("\n")) <= ROOM;

type Call = Pick<ToolExecution, "name" | "arguments" | "fileBoundary">;
/** Their places inside the folder, or undefined when this is no call about files, or one whose files cannot be told. */
function placesOf(workspace: string, call: Call): readonly string[] | undefined {
  const named: string[] = [];
  try {
    if (WRITES.has(call.name)) eachFile({ ...call, workspace }, path => { named.push(path); });
    else if (NAMES_ONE.has(call.name) && typeof call.arguments.path === "string") named.push(call.arguments.path);
    else return undefined;
    return [...new Set(named.map(path => insideWorkspace(workspace, path, call.fileBoundary).rel || "."))];
  } catch { return undefined; }
}
const full = (workspace: string, places: readonly string[]): readonly string[] => places.map(rel => `${resolve(workspace)}/${rel}`);

export function filesBefore(workspace: string, call: Call): readonly string[] | undefined | { readonly refused: string } {
  const places = placesOf(workspace, call);
  if (places === undefined) return undefined;
  const files = full(workspace, places);
  return oneLine(files) ? files : { refused: "a file name with a line break, or too many files at once, cannot be shown to a hook" };
}

/** What the hooks after a call need from before it: its input, up to the limit, and what it is about to write. */
interface Started { readonly input: Record<string, unknown>; readonly places: readonly string[] }
export interface HandedOn { readonly files: readonly string[]; readonly leftOut: number }

/** The calls under way. A refused one never ends here, so the oldest goes when there are many. */
export class StartedCalls {
  private readonly calls = new Map<string, Started>();
  constructor(private readonly workspace: string) {}
  begin(execution: ToolExecution, input: Record<string, unknown>): void {
    if (execution.preApproval !== undefined || execution.parentToken !== null) return; // an early look, or a part of another call
    this.calls.delete(execution.callId);
    this.calls.set(execution.callId, { input, places: WRITES.has(execution.name) && execution.effectiveMode === "EXECUTE" ? placesOf(this.workspace, execution) ?? [] : [] });
    if (this.calls.size > 32) this.calls.delete(this.calls.keys().next().value!);
  }
  take(callId: string | undefined): Started | undefined {
    const one = callId === undefined ? undefined : this.calls.get(callId);
    if (callId !== undefined) this.calls.delete(callId);
    return one;
  }
}

/** The files as they stand now. One that is gone, such as the old place of a move, is no file of the call any more. */
export function filesAfter(workspace: string, places: readonly string[]): HandedOn {
  const files: string[] = [];
  let leftOut = 0, room = ROOM;
  for (const rel of places) {
    try {
      // ponytail: one look, right before each hook.
      const path = insideWorkspaceNoLinks(workspace, rel).full, file = lstatSync(path), shown = full(workspace, [rel])[0]!;
      room -= Buffer.byteLength(shown) + 1;
      if (file.isFile() && file.nlink === 1 && !BREAK.test(shown) && room >= 0) files.push(shown); else leftOut += 1;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") leftOut += 1; }
  }
  return { files, leftOut };
}

const HOOK_CHANGED_AUDIT = "NATIVE_HOOK_CHANGED_FILES";
/** Paths and fingerprints stand in the closed part of the row only. */
export type ClosedRow = { readonly eventType: "audit"; readonly payload: string; readonly meta: Record<string, unknown> };
interface Changed { readonly path: string; readonly beforeSha256: string; readonly afterSha256: string }

/** Looks at the files before hooks run. The answer, called afterwards, writes one row when a hook changed any of them. */
export function watchFiles(workspace: string, places: readonly string[], callId: string, record: ((row: ClosedRow) => unknown) | undefined): () => void {
  if (record === undefined || places.length === 0) return () => {};
  const look = (rel: string): string | null => { try { return sha256Hex(readRegularFile(insideWorkspaceNoLinks(workspace, rel).full)); } catch { return null; } };
  const before = new Map(places.map(rel => [rel, look(rel)]));
  return () => {
    const files = [...before].flatMap(([path, was]): Changed[] => { const now = look(path); return was === null || now === null || now === was ? [] : [{ path, beforeSha256: was, afterSha256: now }]; });
    if (files.length > 0) record({ eventType: "audit", payload: JSON.stringify({ files }), meta: { auditType: HOOK_CHANGED_AUDIT, v: 1, callId, files: files.length } });
  };
}

/**
 * For going back: what a file holds after the hooks of the call that wrote it last. A row counts only when it begins at what
 * that call left, so a change that somebody else made in between stays a change of somebody else.
 */
export function leftByHooks(rows: readonly { readonly meta: Record<string, unknown>; readonly payload: () => Record<string, unknown> }[], callId: string, path: string, left: string | null): string | null {
  let now = left;
  for (const { meta, payload } of rows) {
    if (meta.auditType !== HOOK_CHANGED_AUDIT || meta.callId !== callId) continue;
    const files = payload().files;
    for (const one of Array.isArray(files) ? files as Changed[] : []) if (one.path === path && one.beforeSha256 === now && typeof one.afterSha256 === "string") now = one.afterSha256;
  }
  return now;
}
