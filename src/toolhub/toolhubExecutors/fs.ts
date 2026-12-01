import { realpathSync } from "node:fs";
import { dirname, relative } from "node:path";
import { writeFileAtomicSync } from "../../tools/builtin/atomicWrite.js";
import { readRegularFile, regularFileStat, scanRegularFile } from "../../tools/builtin/fsRegularFile.js";
import { commitPinnedChanges, CommitStopped, pinnedWorkspaceRoot, refuseBeforeWrite } from "../../tools/builtin/fsWritePrimitives.js";
import { isWithin, physicalPathWithMissingSuffix } from "../../utils/pathSafety.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { readBinding } from "./pinnedReadBinding.js";
import { runPinnedRead } from "./pinnedRead.js";
import { pathAllowedByPatterns } from "../toolhubValidators.js";
import type { ToolDefinition } from "../toolsSchema.js";

export type CheckedFile = { root: ReturnType<typeof pinnedWorkspaceRoot>; path: string; identity: string | null; folders?: readonly (string | null)[] };

/** Bind the exact file argument used by the executor to the signed policy and the workspace directory identity. */
export function checkFsTarget(workspace: string, path: string, tool: ToolDefinition):
  { ok: true; file: CheckedFile } | { ok: false; reason: string } {
  try {
    const root = pinnedWorkspaceRoot(workspace);
    const file = pathAllowedByPatterns(workspace, path, tool.allow?.paths, tool.deny?.paths);
    if (!file.ok) return file;
    if (file.checkedRoot !== root.path || !isWithin(root.path, file.checkedPath)) return { ok: false, reason: "File is outside the ToolHub workspace." };
    const binding = tool.name === "fs.read" ? readBinding(root, file.checkedPath) : { identity: null };
    if (tool.name === "fs.read" && physicalPathWithMissingSuffix(path) !== file.checkedPath) {
      return { ok: false, reason: "File changed location during ToolHub path validation." };
    }
    return { ok: true, file: { root, path: file.checkedPath, ...binding } };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    const cause = typeof code === "string" && /^[A-Z][A-Z0-9_]{0,47}$/.test(code) ? ` (${code})` : "";
    return { ok: false, reason: `Could not verify the ToolHub file identity${cause}.` };
  }
}

function assertNamedReadPath(path: string, checkedPath: string, root: string, phase: "after ToolHub path validation" | "during ToolHub read"): void {
  let actual: string;
  try { actual = realpathSync.native(path); } catch (error) {
    const errno = (error as NodeJS.ErrnoException | null)?.code;
    const code = typeof errno === "string" && /^E[A-Z0-9_]{1,63}$/.test(errno) ? errno : "ESTALE";
    throw Object.assign(new Error(`ToolHub could not read "${oneLineText(relative(root, checkedPath) || ".")}" (${code}).`), { code });
  }
  if (actual !== checkedPath) throw Object.assign(new Error(`File changed location ${phase}.`), { code: "ESTALE" });
}

export function executeFsRead(params: {
  path: string;
  checkedPath: string;
  root: CheckedFile["root"] | undefined;
  folders: CheckedFile["folders"];
  identity: string | null;
  maxBytes: number;
  simulate: boolean;
}): { output: string; bytes: number } {
  if (params.simulate) {
    return {
      output: `SIMULATE fs.read ${params.path} (maxBytes=${params.maxBytes})`,
      bytes: 0
    };
  }
  if (!params.root || !params.folders) throw new Error("Missing checked ToolHub read directories.");
  assertNamedReadPath(params.path, params.checkedPath, params.root.path, "after ToolHub path validation");
  const slice = process.platform === "win32" ? readRegularFile(params.checkedPath, params.maxBytes, params.identity) :
    runPinnedRead({ root: params.root, path: params.checkedPath, folders: params.folders, identity: params.identity, end: String(params.maxBytes) });
  assertNamedReadPath(params.path, params.checkedPath, params.root.path, "during ToolHub read");
  return {
    output: slice.toString("utf8"),
    bytes: slice.length
  };
}

function writeSnapshot(path: string, checkedPath: string): string | null {
  try {
    if (physicalPathWithMissingSuffix(path) !== checkedPath || realpathSync.native(dirname(checkedPath)) !== dirname(checkedPath)) {
      throw new Error("File changed location after ToolHub path validation.");
    }
    if (process.platform === "win32" || regularFileStat(checkedPath, "EISDIR") === null) return null;
    return scanRegularFile(checkedPath).digest;
  } catch (error) {
    // Nothing has been written. Keep the filesystem code for callers and the definite failure for the journal.
    const code = (error as NodeJS.ErrnoException | null)?.code;
    const reasonCode = code === "EISDIR" || code === "ERR_AMC_NON_REGULAR_FILE" ? "not-regular" : "preflight";
    throw Object.assign(refuseBeforeWrite(error instanceof Error ? error.message : String(error)), { code, reasonCode });
  }
}

export function executeFsWrite(params: {
  root: CheckedFile["root"] | undefined;
  path: string;
  checkedPath: string;
  content: string;
  simulate: boolean;
}): { output: string; bytes: number } {
  if (params.simulate) {
    return {
      output: `SIMULATE fs.write ${params.path} (${Buffer.byteLength(params.content, "utf8")} bytes)`,
      bytes: 0
    };
  }
  const { path, checkedPath, root } = params;
  if (!root) throw refuseBeforeWrite("Missing checked ToolHub workspace.");
  const before = writeSnapshot(path, checkedPath);
  if (process.platform === "win32") {
    const createOnly = regularFileStat(checkedPath, "EISDIR") === null;
    writeFileAtomicSync(checkedPath, params.content, { createOnly, beforeCommit: () => { writeSnapshot(path, checkedPath); } });
  } else {
    try {
      commitPinnedChanges(root, [{ kind: "write", path: oneLineText(path), full: checkedPath,
        before, after: Buffer.from(params.content, "utf8"), makeFolders: false }]);
    } catch (error) {
      if (error instanceof CommitStopped && !error.unknown) {
        const failure = error.refusal;
        if (failure && "code" in failure) {
          throw Object.assign(refuseBeforeWrite(error.message), { code: failure.errno, reasonCode: failure.code });
        }
        throw refuseBeforeWrite(error.message);
      }
      throw error;
    }
    if (realpathSync.native(path) !== checkedPath) throw new Error("The named file changed location after the ToolHub write. Read it before retrying.");
  }
  return {
    output: `WROTE ${params.path}`,
    bytes: Buffer.byteLength(params.content, "utf8")
  };
}
