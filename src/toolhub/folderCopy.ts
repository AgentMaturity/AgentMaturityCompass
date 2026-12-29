/**
 * Copies of the folder, so that two chats work side by side and neither changes the files of the other. A copy is a linked
 * copy of Git in `.agents/copies/<name>`, on the branch `amc/<name>`, and it starts from the last commit. A `.gitignore`
 * beside the copies keeps them out of every commit and every search of the folder. Git runs only inside AMC's fence
 * (./fencedGit.ts), and AMC signs a row for each copy: the row holds the commit that the copy started from.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ordinaryWorkspace } from "../studio/regulatedWorkspace.js";
import { getMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";
import { loadCompleteSessionEventHistory } from "../session/sessionEventHistory.js";
import { metaOf, payloadOf } from "../session/sessionRewind.js";
import type { rewindActor } from "../session/sessionRewindApply.js";
import { insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import { branchOf, COPIES, copyEntry, copyNames, copyPlace, copyTop, isCopyName } from "./copyPlaces.js";
import { gitIn, GitRefused, type Git } from "./fencedGit.js";
import { pathPatterns } from "./pathPatterns.js";
import { loadVerifiedToolsConfigSnapshot } from "./toolhubValidators.js";

export const COPY_MADE = "FOLDER_COPY_MADE";
export const COPY_TAKEN_OVER = "FOLDER_COPY_TAKEN_OVER";
export const NO_COPY = "No copy was made.";
/** The number of a commit or of a state of the files. */
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
/** Git's own cleaning up must not go on behind AMC, and the entry of a copy names its whole place, whatever the person's settings say. */
const WRITES = ["-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "worktree.useRelativePaths=false"];
const WHY = {
  AGENT: "This folder is in agent mode, so AMC makes no copy of it.",
  NO_GIT: "A copy needs Git, and this folder has none. Open a terminal in this folder and type: git init. Then make a first commit.",
  ABOVE: "The Git folder lies outside this folder, and AMC writes only in this one. Open the folder that holds it.",
  NO_COMMIT: "Make a first commit, then AMC can copy the folder.",
  RULES: "The rules of this folder let an AI change files in one place at most. So a copy would not help.",
  PLACE: `Something else stands in ${COPIES}, so AMC puts no copy there.`,
  NAME: "Use small letters, digits and dashes for the name, for example new-prices.",
  TAKEN: "There is a copy or a branch with this name already. Choose another name.",
  STEP: "“take” and “remove” are steps of /worktree. Choose another name.",
  MANY: "This folder has 20 copies already. Remove one first.",
  FAILED: "Git did not make the copy. Your folder is as it was."
} as const;

export interface FolderCopy { readonly name: string; readonly branch: string; /** The newest commit in the copy. */ readonly head: string }
export interface CopyOptions { /** For tests. */ readonly backend?: SandboxBackend }
const readGit = (workspace: string, { backend }: CopyOptions): Promise<Git> => gitIn(workspace, backend === undefined ? {} : { backend });
const writeGit = async (workspace: string, { backend }: CopyOptions): Promise<Git> => {
  const git = await gitIn(workspace, { write: true, ...(backend && { backend }) });
  return (...args) => git(...WRITES, ...args);
};

/** Whether the signed list lets an AI change a file at the top of a copy. A strict list opens one place below it. Null: AMC has no list that it can trust. */
function filesOpen(workspace: string): boolean | null {
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace), file = "a-new-file.txt";
  return !signatureValid || config === null ? null : config.tools.allowedTools.some(({ name, allow, deny }) => (name === "fs.write" || name === "fs.edit")
    && pathPatterns(allow?.paths ?? [], [])(file) === null && pathPatterns([], deny?.paths ?? [])(`${copyPlace("copy")}/${file}`) === null);
}

/** Why AMC cannot copy this folder, as far as it shows without Git, or null. The rules come before Git: nobody makes a Git project for a copy that would not help. */
export function whyNoCopy(workspace: string): string | null {
  const git = lstatSync(join(workspace, ".git"), { throwIfNoEntry: false }), open = filesOpen(workspace);
  if (getMode(workspace) === "agent") return WHY.AGENT;
  if (!ordinaryWorkspace(workspace)) return "This folder has strict rules, so every chat works in the folder itself.";
  if (open === false) return WHY.RULES;
  if (git === undefined) return WHY.NO_GIT;
  if (!git.isDirectory()) return WHY.ABOVE;
  return open ? null : WHY.RULES;
}

/** The copies that Git knows, each in its own place and nowhere else. */
export async function listCopies(folder: string, options: CopyOptions = {}, git?: Git): Promise<readonly FolderCopy[]> {
  const workspace = realpathSync.native(folder), { code, text, cut } = await (git ?? await readGit(workspace, options))("worktree", "list", "--porcelain");
  if (code !== 0 || cut) throw new GitRefused("Git did not list the copies of this folder.");
  return text.split("\n\n").flatMap((block) => {
    const lines = new Map(block.split("\n").filter(Boolean).map((line) => { const at = line.indexOf(" "); return at < 0 ? [line, ""] as const : [line.slice(0, at), line.slice(at + 1)] as const; }));
    const place = lines.get("worktree") ?? "", name = place.slice(join(workspace, COPIES).length + 1), head = lines.get("HEAD") ?? "";
    // A folder that somebody put elsewhere, or a copy whose folder is gone, is none of these.
    return isCopyName(name) && place === copyTop(workspace, name) && COMMIT.test(head) && isRealFolder(place)
      ? [{ name, branch: (lines.get("branch") ?? "").replace(/^refs\/heads\//, ""), head }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
}
const isRealFolder = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** Whether this copy stands in its place. Quick, without Git: for the start of a chat. */
export const copyStands = (workspace: string, name: string): boolean => {
  if (!isCopyName(name)) return false;
  try { return insideWorkspaceNoLinks(workspace, copyPlace(name)).full === copyTop(realpathSync.native(workspace), name) && existsSync(join(copyTop(workspace, name), ".git")); } catch { return false; }
};

/** What the work in a copy is compared with: what a person took over last, or else the commit that it started from. Out of AMC's own signed rows, where no chat can write. */
export function baseOf(workspace: string, name: string): string {
  const row = loadCompleteSessionEventHistory({ workspace }).events.filter((one) => { const meta = metaOf(one); return one.event_type === "audit" && (meta.auditType === COPY_MADE || meta.auditType === COPY_TAKEN_OVER) && meta.subjectId === name; }).at(-1);
  const { tree, start } = row === undefined ? {} as Record<string, unknown> : payloadOf(workspace, row), base = tree ?? start;
  if (typeof base !== "string" || !COMMIT.test(base)) throw new GitRefused("AMC has no record of the state that this copy started from. Use your own Git for it.");
  return base;
}

const EVERYTHING = "*\n";
/** The place for the copies: a real folder, and a file that keeps Git and every search of the folder out of it. */
function readyPlace(workspace: string): void {
  const keepsOut = join(workspace, COPIES, ".gitignore");
  try {
    mkdirSync(join(workspace, COPIES), { recursive: true });
    insideWorkspaceNoLinks(workspace, COPIES);
    if (lstatSync(keepsOut, { throwIfNoEntry: false }) === undefined) writeFileSync(keepsOut, EVERYTHING, { flag: "wx" });
    if (lstatSync(keepsOut).isFile() && readFileSync(keepsOut, "utf8") === EVERYTHING) return;
  } catch { /* a file, a link or no permission: the same words */ }
  throw new GitRefused(`${WHY.PLACE} ${NO_COPY}`);
}

/** Makes a copy from the last commit. Open changes of the folder stay in the folder. Without a name it is `copy-1`, `copy-2` and so on. */
export async function makeCopy(folder: string, by: Omit<ReturnType<typeof rewindActor>, "how"> & { readonly how: string }, wanted?: string, options: CopyOptions = {}): Promise<FolderCopy> {
  const workspace = realpathSync.native(folder), why = whyNoCopy(workspace);
  if (why !== null) throw new GitRefused(`${why} ${NO_COPY}`);
  if (wanted !== undefined && !isCopyName(wanted)) throw new GitRefused(`${WHY.NAME} ${NO_COPY}`);
  if (wanted === "take" || wanted === "remove") throw new GitRefused(`${WHY.STEP} ${NO_COPY}`);
  for (const path of [".agents", COPIES]) {
    const part = lstatSync(join(workspace, path), { throwIfNoEntry: false });
    if (part && !part.isDirectory()) throw new GitRefused(`${WHY.PLACE} ${NO_COPY}`);
  }
  // Each copy holds all files of the last commit.
  if (copyNames(workspace).length >= 20) throw new GitRefused(`${WHY.MANY} ${NO_COPY}`);
  const git = await writeGit(workspace, options), newest = await git("rev-parse", "--verify", "-q", "HEAD^{commit}"), head = newest.text.trim();
  if (newest.code !== 0 || !COMMIT.test(head)) throw new GitRefused(`${WHY.NO_COMMIT} ${NO_COPY}`);
  const branches = await git("for-each-ref", "--format=%(refname)", "refs/heads/amc/");
  if (branches.code !== 0 || branches.cut) throw new GitRefused(`${WHY.FAILED}`);
  // The branch of a copy stays when the copy goes, so its name stays taken too.
  const taken = new Set(branches.text.split("\n")), free = (name: string): boolean => !taken.has(`refs/heads/${branchOf(name)}`) && lstatSync(copyTop(workspace, name), { throwIfNoEntry: false }) === undefined;
  let name = wanted ?? "";
  for (let at = 1; wanted === undefined && (name === "" || !free(name)); at++) name = `copy-${at}`;
  if (!free(name)) throw new GitRefused(`${WHY.TAKEN} ${NO_COPY}`);
  const now = whyNoCopy(workspace);
  if (now !== null) throw new GitRefused(`${now} ${NO_COPY}`);
  readyPlace(workspace);
  // The branch is the claim. Of several makers at one moment only one gets it, so what goes away below is always its own.
  const branch = `refs/heads/${branchOf(name)}`;
  if ((await git("update-ref", branch, head, "0".repeat(head.length))).code !== 0) throw new GitRefused(WHY.FAILED);
  try {
    const made = await git("worktree", "add", "--quiet", "--", copyPlace(name), branchOf(name));
    if (made.code !== 0 || !copyStands(workspace, name)) throw new GitRefused(WHY.FAILED);
    appendOpsAuditEvent({ workspace, auditType: COPY_MADE, subjectId: name, payload: { by, username: by.user, name, start: head } });
  } catch (error) {
    // Nobody has worked in it: a copy without its signed row does not stay. A folder without an entry of Git is not AMC's.
    if (copyEntry(workspace, name) !== null) takeAway(workspace, name);
    await git("update-ref", "-d", branch, head).catch(() => null);
    throw error;
  }
  return { name, branch: branchOf(name), head };
}

/**
 * Takes away what is left of a copy: its folder, and the entry that Git keeps for it. The fence holds a part of each entry
 * closed (src/sandbox/closedPlaces.ts), so Git cannot do that from inside. The entry has to name exactly this copy, and
 * no link is followed. The branch and its commits stay.
 */
export function takeAway(workspace: string, name: string): void {
  const top = copyTop(workspace, name), entry = copyEntry(workspace, name);
  if (isRealFolder(top) && realpathSync.native(top) === top) rmSync(top, { recursive: true });
  if (entry !== null) rmSync(entry, { recursive: true });
}
