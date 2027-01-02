/**
 * Programs that a person installed for themselves look for the rest of themselves through a name, or in the home folder.
 * A command has another home folder, so AMC tells it where the real place is. A command can read such a place and not
 * change it. On Linux the place is mounted for that, and only what lies there of the person's PATH counts.
 */
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { SandboxPolicy } from "./sandboxTypes.js";
import { within } from "./writeGrant.js";

/** The name, and where the place usually is. A place without a name holds only programs. */
const KNOWN: readonly { readonly name?: string; readonly usual?: string }[] = [
  { name: "RUSTUP_HOME", usual: ".rustup" }, { usual: ".cargo/bin" }, { name: "PYENV_ROOT", usual: ".pyenv" }, { name: "RBENV_ROOT", usual: ".rbenv" },
  { name: "VOLTA_HOME", usual: ".volta" }, { name: "ASDF_DATA_DIR", usual: ".asdf" }, { name: "MISE_DATA_DIR", usual: ".local/share/mise" },
  { name: "NVM_DIR", usual: ".nvm" }, { name: "JAVA_HOME" },
  { usual: ".local/share/uv" }, { usual: ".local/share/pipx" }, { usual: ".local/share/pypoetry" }
];

export const TOOL_HOME_NAMES: readonly string[] = KNOWN.flatMap(({ name }) => name ?? []);

export type ToolHomes = Required<Pick<SandboxPolicy, "readAlso" | "toolNames">>;

/** Only places that exist. Never one that is closed, lies in a closed one, or holds one, the home folder or the workspace. */
export function toolHomes(workspace: string, closed: readonly string[], env: NodeJS.ProcessEnv = process.env): ToolHomes {
  const toolNames: Record<string, string> = {}, readAlso = new Set<string>();
  let home = homedir();
  try { home = realpathSync(home); } catch { /* as it is written */ }
  for (const { name, usual } of KNOWN) {
    const place = folder(name === undefined ? undefined : env[name]) ?? (usual === undefined ? null : folder(join(home, usual)));
    if (place === null || within(place, home) || within(place, workspace) || closed.some(one => within(one, place) || within(place, one))) continue;
    if (name !== undefined) toolNames[name] = place;
    if (!within(workspace, place)) readAlso.add(place);
  }
  return { toolNames, readAlso: [...readAlso] };
}

/** For the row about a command: the names, never where they lead. */
export function homeForRecord({ home, toolNames = {} }: Pick<SandboxPolicy, "home" | "toolNames">): { keptHome?: true; toolNames?: string[] } {
  const names = Object.keys(toolNames);
  return { ...(home === undefined ? {} : { keptHome: true }), ...(names.length === 0 ? {} : { toolNames: names }) };
}

function folder(path: string | undefined): string | null {
  if (path === undefined || !isAbsolute(path) || /[\x00-\x1f\x7f]/.test(path)) return null;
  try { const real = realpathSync(path); return statSync(real).isDirectory() ? real : null; } catch { return null; }
}

/** The entries of PATH that lie in these places, in their order. */
export function pathWithin(places: readonly string[], path: string = process.env["PATH"] ?? ""): string[] {
  return [...new Set(path.split(delimiter).map(folder).filter(entry => entry !== null && places.some(place => within(place, entry))) as string[])];
}
