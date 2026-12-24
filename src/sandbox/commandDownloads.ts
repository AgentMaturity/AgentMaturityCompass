/** What the commands of this workspace downloaded into their home folder (commandHome.ts): its size, and emptying it. */
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, renameSync } from "node:fs";
import { chmod, lstat, opendir, rm } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { ownerAlive } from "../actions/actionJournal.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { DeletionDenied, withDeletionGate } from "../residency/deletionGate.js";
import { commandHomePath, gitLeavesOut, isOwnFolder } from "./commandHome.js";
import { assertCanSign, PersonCommandRefused } from "./personCommand.js";

const LINK = "The folder for downloads of commands is a link, or it belongs to somebody else. AMC does not use it, so nothing stays there.";

/** What lies beside the folder and belongs to it: files about running commands, and folders on their way out. */
const beside = (home: string, ending: string): string[] => {
  try { return readdirSync(dirname(home)).filter(name => name.startsWith(`${basename(home)}.`) && name.endsWith(ending)).map(name => join(dirname(home), name)); }
  catch { return []; }
};

const stillRuns = (file: string): boolean => ownerAlive(Number(basename(file).split(".")[1]), hostname()) === true;

/** The page waits for the number, so AMC counts this long at most and then says "more than". */
const COUNT_MS = 1_500;

/** The size of all files, or of those that AMC saw until then. With `open`, each folder also gets the right to be emptied: Go takes that right from its own. */
async function sizeOf(folder: string, { open = false, until = Infinity } = {}): Promise<{ readonly bytes: number; readonly all: boolean }> {
  const ours = gitLeavesOut(folder); // AMC wrote this one, no command did
  let bytes = 0;
  for (const left = [folder]; left.length > 0;) {
    if (performance.now() > until) return { bytes, all: false };
    const here = left.pop()!;
    try {
      if (open) await chmod(here, 0o700);
      for await (const entry of await opendir(here)) {
        const path = join(here, entry.name);
        if (performance.now() > until) return { bytes, all: false };
        if (entry.isDirectory()) left.push(path); // a link to a folder is no folder here
        else if (path !== ours) bytes += (await lstat(path)).size;
      }
    } catch { /* something that went away or cannot be opened counts nothing */ }
  }
  return { bytes, all: true };
}

export function sizeInWords(bytes: number): string {
  if (bytes === 0) return "nothing";
  const mb = bytes / 1_000_000;
  return mb < 1 ? "less than 1 MB" : mb < 1_000 ? `${Math.round(mb)} MB` : `${(mb / 1_000).toFixed(1)} GB`;
}

export interface CommandDownloads { readonly folder: string; readonly bytes: number; readonly sentence: string }

const isStrange = (folder: string): boolean => lstatSync(folder, { throwIfNoEntry: false }) !== undefined && !isOwnFolder(folder);

export async function commandDownloads(workspace: string): Promise<CommandDownloads> {
  const folder = commandHomePath(workspace);
  if (isStrange(folder)) return { folder, bytes: 0, sentence: LINK };
  const { bytes, all } = await sizeOf(folder, { until: performance.now() + COUNT_MS });
  return { folder, bytes, sentence: !all ? `Downloads of commands take more than ${sizeInWords(Math.max(bytes, 1))}.` : bytes === 0 ? "Commands have left no downloads here." : `Downloads of commands take ${sizeInWords(bytes)}.` };
}

/** Takes this one folder and nothing else. A signed row says who did it and how much there was. */
export async function emptyCommandDownloads(workspace: string, person: string | null): Promise<CommandDownloads> {
  assertCanSign(workspace);
  const folder = commandHomePath(workspace);
  if (isStrange(folder)) throw new PersonCommandRefused(LINK);
  const { bytes } = await sizeOf(folder);
  if (beside(folder, ".running").some(stillRuns)) throw new PersonCommandRefused("A command is still running. Try again when it is done.");
  try {
    withDeletionGate({ workspace, executor: "sandbox.command-downloads", target: { kind: "caches" } }, () => {
      // Another name first: a command that starts now makes a new folder and does not work in one that goes away.
      if (existsSync(folder)) renameSync(folder, `${folder}.${randomUUID().slice(0, 8)}.old`);
    });
  } catch (error) {
    if (error instanceof DeletionDenied) throw new PersonCommandRefused("A hold on the records of this folder keeps the downloads too. amc legal-hold --list names it.");
    throw error;
  }
  appendOpsAuditEvent({ workspace, auditType: "COMMAND_DOWNLOADS_EMPTIED", payload: { person, bytes } });
  // One that an emptying before this left behind goes as well.
  for (const path of beside(folder, ".old")) { await sizeOf(path, { open: true }); await rm(path, { recursive: true, force: true }); }
  for (const path of beside(folder, ".running")) if (!stillRuns(path)) await rm(path, { force: true }); // left by an AMC that ended suddenly
  return { folder, bytes: 0, sentence: bytes === 0 ? "There was nothing to empty." : `Emptied. That was ${sizeInWords(bytes)}. The next build downloads what it needs again.` };
}
