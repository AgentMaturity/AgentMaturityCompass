import { realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { readRegularFile, regularFileStat, scanRegularFile } from "../../tools/builtin/fsRegularFile.js";
import { commitPinnedChanges, CommitStopped, pinnedWorkspaceRoot, refuseBeforeWrite } from "../../tools/builtin/fsWritePrimitives.js";
import { isWithin, physicalPathWithMissingSuffix } from "../../utils/pathSafety.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { fileIdentity } from "../protectedPaths.js";
import { pathAllowedByPatterns } from "../toolhubValidators.js";
import type { ToolDefinition } from "../toolsSchema.js";

export type CheckedFile = { root: ReturnType<typeof pinnedWorkspaceRoot>; path: string; identity: string | null };

/** Bind the exact file argument used by the executor to the signed policy and the workspace directory identity. */
export function checkFsTarget(workspace: string, path: string, tool: ToolDefinition):
  { ok: true; file: CheckedFile } | { ok: false; reason: string } {
  try {
    const root = pinnedWorkspaceRoot(workspace);
    const file = pathAllowedByPatterns(workspace, path, tool.allow?.paths, tool.deny?.paths);
    if (!file.ok) return file;
    if (file.checkedRoot !== root.path || !isWithin(root.path, file.checkedPath)) return { ok: false, reason: "File is outside the ToolHub workspace." };
    const identity = tool.name === "fs.read" ? fileIdentity(file.checkedPath) : null;
    return { ok: true, file: { root, path: file.checkedPath, identity } };
  } catch {
    return { ok: false, reason: "Could not verify the ToolHub file identity." };
  }
}

export function executeFsRead(params: {
  path: string;
  checkedPath: string;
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
  if (realpathSync.native(params.path) !== params.checkedPath) throw new Error("File changed location after ToolHub path validation.");
  const slice = readRegularFile(params.checkedPath, params.maxBytes, params.identity);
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
    if (process.platform === "win32" || regularFileStat(checkedPath) === null) return null;
    return scanRegularFile(checkedPath).digest;
  } catch (error) {
    // Nothing has been written. Keep the filesystem code for callers and the definite failure for the journal.
    throw Object.assign(refuseBeforeWrite(error instanceof Error ? error.message : String(error)), { code: (error as NodeJS.ErrnoException)?.code });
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
    writeFileSync(checkedPath, params.content, "utf8");
  } else {
    try {
      commitPinnedChanges(root, [{ kind: "write", path: oneLineText(path), full: checkedPath,
        before, after: Buffer.from(params.content, "utf8"), makeFolders: false }]);
    } catch (error) {
      if (error instanceof CommitStopped && !error.unknown) throw refuseBeforeWrite(error.message);
      throw error;
    }
    if (realpathSync.native(path) !== checkedPath) throw new Error("The named file changed location after the ToolHub write. Read it before retrying.");
  }
  return {
    output: `WROTE ${params.path}`,
    bytes: Buffer.byteLength(params.content, "utf8")
  };
}
