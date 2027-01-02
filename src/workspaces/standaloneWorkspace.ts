import { lstatSync } from "node:fs";
import { basename, dirname } from "node:path";
import { physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { hostDbPath } from "./workspacePaths.js";

/** The host owns every workspace beneath its managed directory, including retained
 * copies. Resolve parent aliases even when a previously archived path is absent. */
export function assertStandaloneWorkspace(workspace: string): void {
  const root = physicalPathWithMissingSuffix(workspace);
  for (let parent = root; parent !== dirname(parent); parent = dirname(parent)) {
    if (basename(parent) !== "workspaces") continue;
    try { lstatSync(hostDbPath(dirname(parent))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    throw new Error("This is a hosted workspace. Start Studio with its host directory and open the workspace through the host.");
  }
}
