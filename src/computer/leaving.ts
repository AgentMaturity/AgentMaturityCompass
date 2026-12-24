import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { cameFrom, packageFolder, type CameFrom } from "./newerVersion.js";

/**
 * How a person takes AMC off this computer: the steps in their order, and every folder that stays behind with its size.
 * AMC removes nothing here. What a person worked on goes only when they throw the folder away themselves.
 */
export interface LeavingStep { readonly title: string; readonly text: string; readonly run: string | null }
export interface LeavingFolder { readonly what: string; readonly path: string; readonly bytes: number; readonly atLeast: boolean }
export interface Leaving { readonly steps: readonly LeavingStep[]; readonly folders: readonly LeavingFolder[] }

/** A folder with more entries than this is measured in part, so that the answer comes at once. */
const MOST_ENTRIES = 50_000;

function sizeOf(folder: string): Pick<LeavingFolder, "bytes" | "atLeast"> | null {
  if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) return null;
  const open = [folder];
  let bytes = 0, seen = 0;
  for (let at = open.pop(); at !== undefined; at = open.pop()) {
    let entries;
    try { entries = readdirSync(at, { withFileTypes: true }); } catch { continue; } // not readable: it counts as nothing
    for (const entry of entries) {
      seen += 1;
      if (seen > MOST_ENTRIES) return { bytes, atLeast: true };
      const path = join(at, entry.name);
      if (entry.isDirectory()) open.push(path); // a link is not a folder here, so nothing outside is measured
      else bytes += lstatSync(path, { throwIfNoEntry: false })?.size ?? 0;
    }
  }
  return { bytes, atLeast: false };
}

const PROGRAM: Readonly<Record<CameFrom, Omit<LeavingStep, "title">>> = {
  app: { text: "Quit AMC and put the app Agent Maturity Compass into the Bin.", run: null },
  container: { text: "AMC runs in a container here. Whoever runs it stops it and removes its image.", run: null },
  source: { text: "Put the folder .amc-source in your home folder into the Bin. Then delete the line \"AMC source install\" in the profile of your shell.", run: null },
  clone: { text: "Put the folder with the source of AMC into the Bin.", run: null },
  npm: { text: "This removes the program and leaves your folders alone.", run: "npm uninstall -g agent-maturity-compass" }
};

export function leaving(workspace: string, folder = packageFolder()): Leaving {
  const steps: LeavingStep[] = [
    { title: "Keep a copy", text: "Nobody can bring your chats and records back later. Make a locked copy first and keep it on another disk.", run: "amc backup create --help" },
    { title: "Take AMC out of other programs", text: "If you connected Claude Code, Codex or another program, remove AMC there. Repeat this for each one with its name.", run: "amc connect hooks remove --help" },
    { title: "Forget the password", text: "This removes the password for this workspace that AMC keeps on this computer. If you chose that password yourself, write it down first. The copy needs it later.", run: "amc vault forget" },
    { title: "Stop AMC", text: "Everything that AMC runs in this workspace ends.", run: "amc down" },
    { title: "Remove the program", ...PROGRAM[cameFrom(folder)] },
    { title: "Decide about your folders", text: "They stay until you put them into the Bin yourself. Without them AMC cannot open this workspace again.", run: null }
  ];
  const folders = [["Chats, records and keys of this workspace", join(workspace, ".amc")], ["Your AMC keys and what this computer remembers about your workspaces", resolveAmcHome()]]
    .flatMap(([what = "", path = ""]): LeavingFolder[] => { const size = sizeOf(path); return size ? [{ what, path, ...size }] : []; });
  return { steps, folders };
}

export const inMegabytes = ({ bytes, atLeast }: Pick<LeavingFolder, "bytes" | "atLeast">): string =>
  `${atLeast ? "more than " : ""}${bytes < 1_048_576 ? "less than 1" : Math.round(bytes / 1_048_576)} MB`;
