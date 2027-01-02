import { insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import { isPlainRelativePath, readContained } from "../utils/containedFs.js";

/** Limit remote report names to ordinary workspace files, excluding protected directories. */
export function validReportPath(workspace: string, file: string, format: "json" | "md"): boolean {
  if (!isPlainRelativePath(file) || !file.toLowerCase().endsWith("." + format)) return false;
  try { return insideWorkspaceNoLinks(workspace, file).rel === file; }
  catch { return false; }
}

export function readReportText(workspace: string, file: string): string | null {
  if (!validReportPath(workspace, file, "json")) return null;
  try { return readContained(workspace, file, 16 * 1024 * 1024).toString("utf8"); }
  catch { return null; }
}
