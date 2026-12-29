import { join } from "node:path";
import { lookForHooks } from "../extensions/hookImport.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { pathExists } from "../utils/fs.js";
import { bringPlaces, skills, texts } from "./bringFinder.js";
import { readSettings } from "./configImport.js";

/**
 * What the open folder has from Claude Code besides its tool programs. Each has a page of its own where a person reads it
 * and decides, so here is only how many there are. AMC counts the names in the folders. It opens the files with the hooks
 * and the rules after a person trusted the folder. `settings`: such a file is there and still closed.
 */
export interface FolderThings {
  readonly trusted: boolean;
  readonly hooks: number;
  /** Kinds of helper, in `.claude/agents`. */
  readonly helpers: number;
  /** Rules that forbid something: `permissions.deny`. */
  readonly rules: number;
  readonly skills: number;
  readonly commands: number;
  readonly settings: boolean;
}

export function folderThings(workspace: string): FolderThings {
  const folder = bringPlaces(workspace).folder!, claude = join(folder, ".claude"), trusted = admitFolderContent(workspace).loaded;
  return {
    trusted,
    // The hooks of the home folder are told with the program itself.
    hooks: trusted ? lookForHooks(folder).finds.hooks.filter(({ place }) => !place.startsWith("~")).length : 0,
    helpers: texts("note", folder, ".claude/agents").things.length,
    rules: trusted ? readSettings(claude).deny.length : 0,
    skills: skills(folder, ".claude/skills").things.length,
    commands: texts("command", folder, ".claude/commands").things.length,
    settings: !trusted && ["settings.json", "settings.local.json"].some(name => pathExists(join(claude, name)))
  };
}
