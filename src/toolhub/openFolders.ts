/** When AMC keeps a folder outside the workspace closed, although an owner opened it or wants to (folderFields.ts). */
import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { shellSecretPaths } from "../sandbox/shellSecretPaths.js";
import { isWithin } from "../utils/pathSafety.js";
import { isClosedPath } from "./closedPaths.js";
import { FOLDER_TOOL, UNREADABLE } from "./folderFields.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot } from "./toolhubValidators.js";
import type { ToolsConfig } from "./toolsSchema.js";

const realOf = (path: string): string => { try { return realpathSync.native(path); } catch { return path; } };

/** The folders outside the workspace that this signed list opens for this agent. */
export const foldersFor = (config: ToolsConfig, agentId: string): readonly string[] =>
  (findToolDefinition(config, FOLDER_TOOL)?.folders ?? []).filter(({ agent }) => agent === agentId).map(({ path }) => path);
/** The same from the signed list as it is now. */
export function openFoldersNow(workspace: string, agentId: string): readonly string[] {
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
  return signatureValid && config !== null ? foldersFor(config, agentId) : [];
}

/** Why AMC does not read in this folder, or null. Asked when an owner opens it and again at every call. */
export function closedFolder(workspace: string, path: string): string | null {
  let real: string;
  try {
    real = realpathSync.native(path);
    if (!statSync(real).isDirectory()) return "This is a file and not a folder.";
  } catch { return "AMC finds no folder there."; }
  if (real !== path) return "Something else is in the place of this folder now. An owner has to open it again.";
  if (UNREADABLE.test(path)) return "The name of this folder holds characters that nobody can see. Rename it first.";
  const here = realOf(resolve(workspace));
  if (isWithin(here, path)) return "This folder is a part of the one that agents work in, so they can read it already.";
  if (isWithin(path, here)) return "The folder that agents work in lies inside this one. Open a folder beside it.";
  // Asked with a name behind it, so that a folder such as `secrets` counts as what it is.
  if (isClosedPath(`${path.replaceAll("\\", "/").replace(/^\/+/, "")}/a`)) return "Folders with this name usually hold keys or passwords, so AMC keeps them closed.";
  if (shellSecretPaths().some((secret) => [secret, realOf(secret)].some((place) => isWithin(path, place) || isWithin(place, path)))) return "Programs keep keys and passwords in this folder. Open a folder further inside.";
  return null;
}
