/**
 * What becomes of the work in a copy of the folder (./folderCopy.ts). A person takes it over into the folder, or takes the
 * copy away. A commit on the branch of the copy goes the way of every commit (./commitChange.ts). Git runs in AMC's fence.
 * Taking over never merges: when the folder changed in the same places, nothing changes and the person reads so. A copy with
 * work in it that no commit holds, and that nobody took over, stays where it is. AMC signs a row before each step and one with the result.
 */
import { randomBytes } from "node:crypto";
import { lstatSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { getMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { closedPlacesAtOnce } from "../sandbox/closedPlaces.js";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";
import { within } from "../sandbox/writeGrant.js";
import { assertNobodyIn, SessionRewindRefused } from "../session/sessionRewind.js";
import { rewindActor, type SignedInOwner } from "../session/sessionRewindApply.js";
import type { ChangedFile } from "../session/sessionRewindChanges.js";
import { regularFileStat, scanRegularFile } from "../tools/builtin/fsRegularFile.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { sha256Hex } from "../utils/hash.js";
import { isClosedPath } from "./closedPaths.js";
import { branchOf, COPIES, copyPlace, copyTop } from "./copyPlaces.js";
import { gitIn, GitRefused, type Git } from "./fencedGit.js";
import { baseOf, COPY_TAKEN_OVER, copyStands, takeAway } from "./folderCopy.js";
import { openGitChanges, workingEntries } from "./gitChanges.js";
import { assertOnItsBranch } from "./personCommit.js";
import { foldName } from "./protectedPaths.js";

export const NOT_TAKEN = "Nothing was taken over.";
export const NOT_REMOVED = "The copy is still there.";
/** Git's own words stay here. Only names that AMC knows already go on. */
const clash = (files: CopyWork["files"], said: string): string => {
  const same = files.map(({ path }) => path).filter((path) => [`error: ${path}: `, `error: patch failed: ${path}:`].some((one) => said.includes(one)));
  return `Your folder changed in the same places${same.length > 0 ? `: ${names(same)}` : ""}. ${NOT_TAKEN} The copy and its branch are still there.`;
};
const MOST_NAMED = 5;
const names = (paths: readonly string[]): string => `${paths.slice(0, MOST_NAMED).map(path => oneLineText(path, path.length)).join(", ")}${paths.length > MOST_NAMED ? ` and ${paths.length - MOST_NAMED} more` : ""}`;
const MANY = `This copy changed more files than AMC takes over at once. Commit them on its branch, then merge the branch with your own Git. ${NOT_TAKEN}`;
const HALF = "Git stopped before it was done, so some files of your folder may be new and others not. Look at all open changes of your folder. The copy still holds everything.";
/** Git's own cleaning up must not go on behind AMC, and the folder's settings for patches do not count here. */
const WRITES = ["-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "apply.ignoreWhitespace=no"];
/** A link, and a Git folder inside the folder. */
const LEADS_ELSEWHERE = new Set(["120000", "160000"]);
/** Git lists an untracked nested project with a final slash. Its tree entry has none. */
const treePath = (path: string): string => path.replace(/\/$/, "");

export interface CopyPlace { readonly workspace: string; readonly name: string; /** For tests. */ readonly backend?: SandboxBackend }
export interface CopyWork {
  readonly name: string;
  readonly branch: string;
  /** What the folder would get. */
  readonly files: readonly { readonly path: string; readonly kind: ChangedFile["kind"] }[];
  /** Files that usually hold keys. They stay in the copy. */
  readonly stays: readonly string[];
  readonly more: boolean;
  /** Stands for this state of the copy. The next step names it. */
  readonly mark: string;
}

function assertPlace({ workspace, name }: CopyPlace, nothing: string): void {
  if (getMode(workspace) === "agent") throw new GitRefused(`This folder is in agent mode, so nobody does this here. ${nothing}`);
  if (!copyStands(workspace, name)) throw new GitRefused("This copy of the folder is gone.");
}
/** Another chat can work in the same copy, in a terminal or in another window. */
function assertQuiet({ workspace, name }: CopyPlace, nothing: string): void {
  try { assertNobodyIn(workspace, name); } catch (error) {
    throw error instanceof SessionRewindRefused ? new GitRefused(`A chat in this copy is still open, perhaps in a terminal or in another window. Close it there, then try again. ${nothing}`) : error;
  }
}
const signed = ({ workspace, name }: CopyPlace, owner: SignedInOwner | undefined) => {
  const by = rewindActor(owner);
  return (auditType: string, more: Record<string, unknown> = {}): string => appendOpsAuditEvent({ workspace, auditType, subjectId: name, payload: { by, username: by.user, name, ...more } }).eventId;
};
const inPlaceOf = ({ workspace, backend }: CopyPlace, more: { readonly write?: boolean; readonly index?: string; readonly copy?: string } = {}): Promise<Git> => gitIn(workspace, { ...more, ...(backend && { backend }) });

const CHANGED = `The copy changed while you were reading. Open the list again. ${NOT_TAKEN}`;
type Snapshot = ReadonlyMap<string, string>;
const markFor = (name: string, base: string, entries: Snapshot, held: readonly string[]): string => sha256Hex(JSON.stringify([name, base, [...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0), [...held].sort()]));

/** Both hold the same words, or neither is there. */
function sameFile(one: string, other: string): boolean {
  try {
    const first = regularFileStat(one), second = regularFileStat(other);
    return first === null || second === null ? first === second : (first.mode & 0o100) === (second.mode & 0o100) && first.size === second.size && scanRegularFile(one).digest === scanRegularFile(other).digest;
  } catch { return false; }
}
/** `held`: what the folder has already, with the same words. That is no change for it. */
async function newInCopy(place: CopyPlace): Promise<CopyWork & { readonly held: readonly string[] }> {
  assertPlace(place, NOT_TAKEN);
  const { name, backend } = place, workspace = realpathSync(place.workspace), top = copyTop(workspace, name);
  const base = baseOf(workspace, name);
  const { files: all, more } = await openGitChanges(workspace, { copy: name, base, ...(backend && { backend }) });
  const work = all.filter(({ path }) => !isClosedPath(path)).map(({ path, kind }) => ({ path: treePath(path), kind }));
  const present = work.filter(file => file.kind !== "removed");
  const entries = more || present.length === 0 ? new Map<string, string>() : await workingEntries(await inPlaceOf(place, { copy: name }), top, present, base);
  for (const file of work) if (file.kind === "removed") entries.set(file.path, "removed");
  const held = work.map(({ path }) => path).filter((path) => { const one = join(top, path), other = join(workspace, path); return sameFile(one, other); });
  return { name, branch: branchOf(name), more, held, files: work.filter(({ path }) => !held.includes(path)), stays: all.filter(({ path }) => isClosedPath(path)).map(({ path }) => path),
    mark: markFor(name, base, entries, held) };
}

/** What is new in the copy since it was made, or since a person took it over last, and not in the folder yet. It changes nothing. */
export async function workInCopy(place: CopyPlace): Promise<CopyWork> {
  const { held: _, ...work } = await newInCopy(place);
  return work;
}

/** `:100644 100755 <id> <id> M`, then the path. Why AMC does not carry one of them into the folder, or nothing. What the folder holds already is not written, so a person may have put it in any place. `stay`: what the person leaves in the copy. */
function assertCarries(workspace: string, list: string, held: readonly string[], stay: ReadonlySet<string>): Snapshot {
  const entries = new Map<string, string>();
  const parts = list.split("\0").slice(0, -1), root = realpathSync(workspace), { places } = closedPlacesAtOnce({ workspace: root, writable: [root] });
  // Also in other letters: on most Macs and on Windows `.VSCode` is the same folder as `.vscode`.
  const starts = (full: string): boolean => [join(root, COPIES), ...places].some((one) => within(one, full) || within(foldName(one), foldName(full)));
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const [before = "", after = "", , id] = parts[at]!.slice(1).split(" "), path = parts[at + 1]!, full = join(root, path);
    entries.set(path, after === "000000" ? "removed" : `${after} ${id}`);
    if (stay.has(path)) continue;
    const stop = (why: string): never => { throw new GitRefused(`${path}: ${why} ${NOT_TAKEN}`); };
    if (LEADS_ELSEWHERE.has(before) || LEADS_ELSEWHERE.has(after)) stop("This is a link or a Git folder of its own, and AMC carries over neither.");
    if (isClosedPath(path)) stop("This file usually holds keys, so AMC does not carry it over.");
    if (!held.includes(path) && (path.normalize("NFKC").split("/").some((part) => /^\.(?:git|amc)$/iu.test(part.replace(/\p{Cf}/gu, ""))) || starts(full))) {
      stop("Programs of this computer start what stands here, so AMC does not write it. Carry it over yourself.");
    }
  }
  return entries;
}

/** `yes` asks the person, after everything was looked at once. When it says no, nothing happens and the answer is null. `leave`: files that stay in the copy. They are offered again the next time. */
export async function takeOver(place: CopyPlace, mark: string, owner: SignedInOwner | undefined, yes: () => Promise<boolean>, leave: readonly string[] = []): Promise<{ readonly files: number; readonly record: string } | null> {
  const { workspace, name } = place, row = signed(place, owner), stay = new Set(leave);
  const look = async (): ReturnType<typeof newInCopy> => {
    assertQuiet(place, NOT_TAKEN);
    const work = await newInCopy(place);
    if (work.more) throw new GitRefused(MANY);
    if (work.files.length === 0) throw new GitRefused("Your folder has everything from this copy already.");
    const all = new Set(work.files.map(({ path }) => path));
    if (work.mark !== mark || leave.some((path) => !all.has(path))) throw new GitRefused(CHANGED);
    if (stay.size === all.size) throw new GitRefused(`Choose at least one file. ${NOT_TAKEN}`);
    return work;
  };
  await look();
  if (!await yes()) return null;
  const { files: all, held } = await look(), files = all.filter(({ path }) => !stay.has(path)), carried = files.map(({ path }) => path);
  const counted = { files: files.length, ...(stay.size > 0 && { left: stay.size }) }, intendedEventId = row("FOLDER_COPY_TAKE_OVER_INTENDED", counted);
  // Nobody knows this name before, and Git and every search of the folder leave it out.
  const patch = join(realpathSync(workspace), COPIES, `${name}.${randomBytes(8).toString("hex")}.patch`);
  const index = `${patch}.index`;
  try {
    const copy = await inPlaceOf(place, { write: true, copy: name, index }), folder = await inPlaceOf(place, { write: true });
    const told = async (...args: readonly string[]): Promise<string> => {
      const { code, text, cut } = await copy(...WRITES, ...args);
      if (cut) throw new GitRefused(MANY);
      if (code !== 0) throw new GitRefused(`Git could not read the copy. ${NOT_TAKEN}`);
      return text;
    };
    // A private index starts at the reviewed base. The person's staged files stay as they are.
    const base = baseOf(workspace, name);
    await told("read-tree", base);
    await told("add", "-A", "--", ...carried, ...held, ...stay);
    // From here on it is about this one state, whatever else happens in the copy.
    const whole = (await told("write-tree")).trim();
    const staged = assertCarries(workspace, await told("diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", base, whole), held, stay);
    if (markFor(name, base, staged, held) !== mark) throw new GitRefused(CHANGED);
    // The next list compares with this tree. What stays in the copy is not in it, so it is new there as before.
    if (stay.size > 0) await told("restore", "--staged", `--source=${base}`, "--", ...stay);
    const tree = stay.size > 0 ? (await told("write-tree")).trim() : whole, states = ["--no-renames", base, tree];
    await told("diff-tree", "-r", "-p", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", `--output=${patch}`, ...states, "--", ...carried);
    const apply = (...more: readonly string[]) => folder(...WRITES, "apply", "--whitespace=nowarn", ...more, "--", patch), fits = await apply("--check");
    if (fits.code !== 0) throw new GitRefused(clash(files, fits.problem));
    if ((await apply()).code !== 0) throw new GitRefused(HALF);
    return { files: files.length, record: row(COPY_TAKEN_OVER, { tree, ...counted, ...(held.length > 0 && { held: held.length }), intendedEventId }) };
  } catch (error) {
    row("FOLDER_COPY_NOT_TAKEN_OVER", { intendedEventId });
    throw error;
  } finally { rmSync(index, { force: true }); rmSync(patch, { force: true }); }
}

/** What stands in the copy and in no commit. */
export interface OnlyInCopy {
  /** Nobody took it over yet, and the folder does not hold the same. It would be lost with the copy. */
  readonly open: readonly string[];
  /** No commit takes it, because Git leaves it out or because it usually holds keys. It would be lost too. */
  readonly leftOut: readonly string[];
  /** The folder got it: a person took it over, or it holds the same words. */
  readonly taken: readonly string[];
  /** Of these, what the folder holds with other words by now, or no more. */
  readonly since: readonly string[];
  /** Identifies what would disappear with this copy. */
  readonly removeMark: string;
}

/** `work`: what workInCopy said a moment ago, for whoever asked already. */
export async function onlyInCopy(place: CopyPlace, work?: CopyWork): Promise<OnlyInCopy> {
  assertPlace(place, NOT_REMOVED);
  const { name, backend } = place, git = await inPlaceOf(place, { copy: name });
  // Commits that lie on no branch would be lost with the copy.
  await assertOnItsBranch(git, name, NOT_REMOVED);
  // Each new file by itself: a folder can hold one that everybody may have and one with a key. A folder that Git leaves out stays one line: it can hold thousands.
  const { code, text, cut } = await git("status", "--porcelain", "-z", "--ignored=matching", "--untracked-files=all", "--no-renames");
  if (code !== 0) throw new GitRefused(`Git could not read the copy. ${NOT_REMOVED}`);
  if (cut || text.includes("\ufffd") || (text && !text.endsWith("\0"))) throw new GitRefused(`Git could not list every file. ${NOT_REMOVED}`);
  const all = text.split("\0").filter(Boolean), stays = (one: string): boolean => one.startsWith("!!") || isClosedPath(one.slice(3));
  const open = all.filter((one) => !stays(one)).map((one) => treePath(one.slice(3))), leftOut = all.filter(stays).map((one) => one.slice(3));
  const nothing = { taken: [], since: [], removeMark: sha256Hex(JSON.stringify([name, all])) };
  if (open.length === 0) return { open, leftOut, ...nothing };
  // The index may hold a third version, different from the commit and the working file.
  const staged = new Set(all.filter(one => !one.startsWith("??") && one[0] !== " " && one[1] !== " ").map(one => one.slice(3)));
  const { files, more, mark } = work ?? await workInCopy(place), untaken = new Set(files.map(({ path }) => path));
  const left = more ? open : open.filter((path) => staged.has(path) || untaken.has(path));
  if (left.length > 0) return { open: left, leftOut, ...nothing };
  const workspace = realpathSync(place.workspace), top = copyTop(workspace, name);
  const taken = (await openGitChanges(workspace, { copy: name, lines: 1, ...(backend && { backend }) })).files.map(({ path }) => path).filter((path) => !isClosedPath(path));
  // What Git names and AMC does not list, nobody could take over.
  const unlisted = open.filter((path) => !taken.includes(path));
  if (unlisted.length > 0) return { open: unlisted, leftOut, ...nothing };
  const since = taken.filter((path) => !sameFile(join(top, path), join(workspace, path)));
  return { open: [], leftOut, taken, since, removeMark: sha256Hex(JSON.stringify([mark, all, since])) };
}

export async function removeCopy(place: CopyPlace, owner: SignedInOwner | undefined, yes: () => Promise<boolean>, reviewed?: string): Promise<{ readonly branch: string; readonly record: string } | null> {
  const { workspace, name } = place, row = signed(place, owner);
  const look = async (): Promise<OnlyInCopy> => {
    assertQuiet(place, NOT_REMOVED);
    const result = await onlyInCopy(place), { open, leftOut } = result;
    if (open.length > 0) throw new GitRefused(`These are in no commit, and you did not take them over yet: ${names(open)}. Do one of the two, then remove the copy. ${NOT_REMOVED}`);
    if (leftOut.length > 0) throw new GitRefused(`No commit takes these: ${names(leftOut)}. Git leaves them out, or they usually hold keys. Move or delete them yourself in ${copyPlace(name)}, then remove the copy. ${NOT_REMOVED}`);
    if (reviewed !== undefined && reviewed !== result.removeMark && (reviewed !== "" || result.taken.length > 0)) throw changed();
    return result;
  };
  const changed = (): GitRefused => new GitRefused(`The folder or copy changed. Read the list again. ${NOT_REMOVED}`);
  const first = await look();
  if (!await yes()) return null;
  const git = await inPlaceOf(place, { write: true }), last = await look();
  if (first.removeMark !== last.removeMark) throw changed();
  assertQuiet(place, NOT_REMOVED);
  const takenOverBefore = last.taken.length, intendedEventId = row("FOLDER_COPY_REMOVE_INTENDED", { takenOverBefore });
  try {
    // With force only for what the folder got. Else Git looks once more by itself. The fence keeps a part of its entry closed, so it ends with an error after the files are gone.
    await git(...WRITES, "worktree", "remove", ...(takenOverBefore > 0 ? ["--force"] : []), "--", copyPlace(name));
    if (lstatSync(copyTop(realpathSync(workspace), name), { throwIfNoEntry: false }) !== undefined) throw new GitRefused(`Git did not remove the copy. ${NOT_REMOVED}`);
    takeAway(realpathSync.native(workspace), name);
  } catch (error) {
    row("FOLDER_COPY_NOT_REMOVED", { intendedEventId });
    throw error;
  }
  return { branch: branchOf(name), record: row("FOLDER_COPY_REMOVED", { intendedEventId }) };
}
