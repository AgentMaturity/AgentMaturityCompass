/** The folders that this computer trusts, each with the AMC that runs in it, for the page Folders and `amc folders`. It starts nothing. */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { verifiedStudio } from "../setup/openPrivately.js";

export interface FolderState {
  /** gone: not there any more, or it belongs to another account of this computer. */
  readonly state: "running" | "stopped" | "gone";
  /** Where its own AMC answers. Only an AMC that shows it holds the keys of this folder gets a link. */
  readonly address: string | null;
  /** What a person types to start it. Null when it runs or is gone, or when its name cannot stand in a command. */
  readonly command: string | null;
}

/** One line that opens a folder and starts AMC there. The name is one word for the shell, whatever stands in it. */
export function startLine(folder: string, windows = process.platform === "win32"): string | null {
  if (/[\p{Cc}\p{Cf}]/u.test(folder)) return null; // a line break or a hidden sign could show another command than it runs
  if (windows) return /["%$`!]/.test(folder) ? null : `cd /d "${folder}" && amc`; // for the Command Prompt
  return `cd '${folder.replaceAll("'", `'\\''`)}' && amc`;
}

export function folderIsThere(folder: string): boolean {
  try {
    const info = statSync(folder);
    return info.isDirectory() && existsSync(join(folder, ".amc")) && (process.getuid === undefined || info.uid === process.getuid());
  } catch { return false; }
}

export async function folderState(folder: string): Promise<FolderState> {
  if (!folderIsThere(folder)) return { state: "gone", address: null, command: null };
  const studio = await verifiedStudio(folder);
  return studio === null ? { state: "stopped", address: null, command: startLine(folder) } : { state: "running", address: `${studio.base}/console/home`, command: null };
}
