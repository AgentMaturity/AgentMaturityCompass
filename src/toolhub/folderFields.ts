/** How the signed list writes one more folder that an agent may read, outside the folder it works in. openFolders.ts says when AMC keeps such a folder closed. */
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";

/** The one tool that reads there (src/tools/builtin/folderReadTool.ts). Every other tool for files stays in the workspace. */
export const FOLDER_TOOL = "folder_read";
/** Line breaks, control characters and signs that turn the direction of a text could make a path look like another one. */
export const UNREADABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export const folderFields = {
  /** Each folder by its real path, for one agent. Needs version 4. */
  folders: z.array(z.strictObject({
    path: z.string().min(2).max(1024).refine((path) => isAbsolute(path) && resolve(path) === path && !UNREADABLE.test(path), "a folder is written as its whole path, in plain characters"),
    agent: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/)
  })).min(1).max(16).optional()
};
