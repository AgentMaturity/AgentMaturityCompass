import { loadInstructionFiles } from "../prompt/context/instructionFiles.js";
import type { WorkspaceHarness } from "./harnessRecord.js";
import { HarnessReadError } from "./harnessRead.js";

const MAX_PATH = 512;
const slash = (path: string): string => {
  const normal = path.replaceAll("\\", "/");
  if (normal.length > MAX_PATH) throw new HarnessReadError("path-too-long"); // review M5: that part only, never the record
  return normal;
};

/**
 * The instruction files a session in this folder loads (the session's own bounded, non-blocking loader, workspace files
 * only), each with its imports: path with `/` separators and digest. None from a folder this machine has not trusted.
 */
export function instructionFilesPart(workspace: string, trusted: boolean): WorkspaceHarness["instructionFiles"] {
  if (!trusted) return [];
  return loadInstructionFiles({ workspace, workspaceOnly: true }).included.map(file => ({ path: slash(file.candidate.displayPath), sha256: file.sha256,
    imports: file.imports.map(one => ({ path: slash(one.displayPath), sha256: one.sha256 })) }));
}
