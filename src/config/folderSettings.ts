/**
 * `.amc/amc.config.yaml` can name the programs that AMC starts (`runtimes`) and set their environment
 * (`supervise.extraEnv`). A folder can bring such a file along, so AMC keeps the two apart:
 * - work that starts a program takes those parts only from a folder that a person trusts, out of a file that is signed as
 *   it stands. Otherwise AMC starts its own programs and says so;
 * - a settings file that lies in a folder before AMC sets it up is kept beside under another name. AMC signs its own.
 */
import { renameSync } from "node:fs";
import { join } from "node:path";
import { keysetAnchoring } from "../keys/keyset.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import type { AMCConfig } from "../types.js";
import { pathExists } from "../utils/fs.js";
import { canonicalize } from "../utils/json.js";
import { applyAMCConfigProfile, loadAMCConfig, parseAMCConfigBytes } from "../workspace.js";
import { verifyAmcConfigSignature } from "./amcConfigSignature.js";

const FILE = ".amc/amc.config.yaml";

/** The settings without programs and environment values of the folder's own; what a profile of AMC sets stays. */
function withOwnPrograms(config: AMCConfig): AMCConfig {
  const profile = applyAMCConfigProfile(config.profile ?? "dev").supervise.extraEnv;
  const extraEnv = Object.fromEntries(Object.entries(config.supervise.extraEnv).filter(([name, value]) => profile[name] === value));
  return { ...config, runtimes: parseAMCConfigBytes(null).runtimes, supervise: { ...config.supervise, extraEnv } };
}

/** The settings of a folder for work that starts a program. */
export function loadRunConfig(workspace: string): AMCConfig {
  const config = loadAMCConfig(workspace), own = withOwnPrograms(config);
  if (canonicalize(own) === canonicalize(config)) return config;
  const trusted = admitFolderContent(workspace).loaded;
  if (trusted && verifyAmcConfigSignature(workspace).valid) return config;
  process.stderr.write(`The settings of this folder (${FILE}) name programs or environment values of their own. AMC did not use them, because `
    + `${trusted ? "the file is not signed as it stands" : "nobody has trusted this folder on this computer"}. `
    + `To use them, read the file, then run: ${trusted ? "amc verify --sign-config" : "amc trust workspace"}\n`);
  return own;
}

/** Before AMC sets a folder up for the first time: keeps settings that lie there already beside, and says where they are. */
export function keepFoundSettings(workspace: string): void {
  if (!pathExists(join(workspace, FILE)) || keysetAnchoring(workspace).state !== "none") return;
  const start = parseAMCConfigBytes(null), found = loadAMCConfig(workspace);
  if (canonicalize({ ...found, security: start.security }) === canonicalize(start)) return; // AMC's own, from a start that broke off
  const kept = `${FILE}.found-${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}`;
  renameSync(join(workspace, FILE), join(workspace, kept));
  process.stderr.write(`This folder held AMC settings before AMC was set up here. They are not in use. AMC kept them in ${kept} and begins with its own. `
    + "Read them, then set again what you want to keep.\n");
}
