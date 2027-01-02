/**
 * The look after a command on a Mac. AMC ends the process group of a command, and a program can leave that group: `setsid`,
 * a second fork, `detached: true` of Node. macOS has nothing that holds such a program to its command, so AMC looks at the
 * list of processes for programs that lost their parent since the command began, and at what these started.
 *
 * AMC ends only what certainly came from this command: a program whose environment names the private folder of this one
 * call, and everything that such a program started. macOS shows the environment of most programs, and hides it for its own,
 * such as /bin/sh and /usr/bin/perl. One of those may be a program of the person, so AMC names it and leaves it alone.
 * The same goes for a program that got another environment, except one that names the private folder of another call.
 */
import { basename } from "node:path";
import { runProcess } from "../exec/runProcess.js";
import { within } from "./writeGrant.js";

const LOOK_MS = 2_000;
const LOOK_BYTES = 16_000_000;
/** How long a program gets to end after a signal. */
const END_MS = 400;
const NAMED = 5;
/** launchd. It takes in every program whose parent is gone. */
const ORPHAN = 1;
/** The private folder of any call, as seatbeltNativeShell.ts names it. */
const OTHER_CALL = / TMPDIR=[^=]*\/amc-sb-/;
/** Asks macOS which of these programs run in no fence at all. What a command starts can never leave its fence. */
const OUTSIDE = 'function run(pids) { ObjC.bindFunction("sandbox_check", ["int", ["int", "void *", "int"]]); return pids.filter(pid => $.sandbox_check(Number(pid), null, 0) === 0).join(" "); }';

export const LEFTOVERS_LIMITATION = "After a command AMC looks for programs that left its process group. It ends those whose environment names the private folder of this command, and what they started. macOS hides the environment of its own programs, such as /bin/sh and /usr/bin/perl: such a program, or one that got another environment, is named and left running when it runs in a fence and works in the folders of the command or comes from /bin or /usr/bin. AMC does not see a program that got another environment, works somewhere else and does not come from /bin or /usr/bin.";
export const LEFTOVERS_NOT_LOOKED = "AMC could not look at the list of processes after this command, so a program that left its process group may still run.";

interface CommandTraces {
  /** Date.now() before the command began. */
  readonly startedAt: number;
  /** The private folder of this one call. No other call has it. */
  readonly privateTmp: string;
  /** Where the command could work: its folder, its private folder, its home. */
  readonly folders: readonly string[];
}

export interface Leftovers {
  readonly looked: boolean;
  /** Whether nothing is left that came, or may have come, from the command. */
  readonly clear: boolean;
  /** Plain sentences for the output of the step. */
  readonly notes: readonly string[];
}

interface Candidate {
  readonly pid: number;
  readonly parent: number;
  /** What macOS shows of its environment. Empty when it shows nothing. */
  readonly environment: string;
  readonly program: string;
  readonly folder: string;
}

class CannotLook extends Error {}

async function ask(program: string, args: readonly string[]): Promise<string> {
  const { stdout, terminatedBy } = await runProcess({ argv: [program, ...args], cwd: "/", env: { LC_ALL: "C", TZ: "UTC" }, stdin: "ignore", stdout: "capture", stderr: "ignore",
    maxCaptureBytes: LOOK_BYTES, scrubValues: [], graceMs: 100, timeoutMs: LOOK_MS }).done;
  if (terminatedBy !== null || stdout.droppedBytes > 0) throw new CannotLook();
  return stdout.text;
}

/** Everything below `roots` in the list, the roots included. */
function family(roots: readonly number[], all: readonly { readonly pid: number; readonly parent: number }[]): Set<number> {
  const found = new Set(roots);
  for (let before = -1; before !== found.size;) {
    before = found.size;
    for (const { pid, parent } of all) if (found.has(parent)) found.add(pid);
  }
  return found;
}

/** Numbers and times only: a program cannot write a line of its own into this list. */
async function newOrphans(startedAt: number): Promise<{ readonly pid: number; readonly parent: number }[]> {
  const since = Math.floor(startedAt / 1_000) * 1_000, me = process.getuid?.();
  const all = (await ask("/bin/ps", ["-axo", "pid=,ppid=,uid=,lstart="])).split("\n").flatMap(line => {
    const [, pid, parent, uid, started] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*\d)\s*$/.exec(line) ?? [];
    return started === undefined ? [] : [{ pid: Number(pid), parent: Number(parent), uid: Number(uid), started: Date.parse(`${started} UTC`) }];
  });
  if (!all.some(({ pid }) => pid === process.pid)) throw new CannotLook();
  const mine = all.filter(({ uid }) => uid === me);
  const found = family(mine.filter(({ parent, started }) => parent === ORPHAN && started >= since).map(({ pid }) => pid), mine);
  return mine.filter(({ pid }) => found.has(pid));
}

/** One line for each number. ps writes a line break in an argument or a variable as \012. */
async function commandLines(pids: string, environment: boolean): Promise<Map<number, string>> {
  const text = await ask("/bin/ps", [environment ? "-Eww" : "-ww", "-o", "pid=,command=", "-p", pids]);
  return new Map(text.split("\n").flatMap(line => { const [, pid, words] = /^\s*(\d+) (.*)$/.exec(line) ?? []; return words === undefined ? [] : [[Number(pid), words.trimEnd()] as const]; }));
}

/** The working folder and the file of each program. Its first name in the list of processes is one that it can choose itself. */
async function places(pids: string): Promise<Map<number, { folder: string; program: string }>> {
  const found = new Map<number, { folder: string; program: string }>();
  let kind = "", at = { folder: "", program: "" };
  for (const field of (await ask("/usr/sbin/lsof", ["-nPw", "-a", "-d", "cwd,txt", "-p", pids, "-Fpfn"])).split("\n")) {
    const value = field.slice(1);
    if (field.startsWith("p")) found.set(Number(value), at = { folder: "", program: "" });
    else if (field.startsWith("f")) kind = value;
    else if (kind === "cwd") at.folder = value;
    else if (kind === "txt") at.program ||= value;
  }
  return found;
}

async function candidates(startedAt: number): Promise<Candidate[]> {
  const orphans = await newOrphans(startedAt);
  if (orphans.length === 0) return [];
  const pids = orphans.map(({ pid }) => pid).join(",");
  const [plain, full, at] = await Promise.all([commandLines(pids, false), commandLines(pids, true), places(pids)]);
  return orphans.flatMap(({ pid, parent }) => {
    const words = plain.get(pid), all = full.get(pid);
    if (words === undefined || all === undefined) return []; // it ended meanwhile
    return [{ pid, parent, environment: all.startsWith(words) ? all.slice(words.length) : "", ...at.get(pid) ?? { folder: "", program: "" } }];
  });
}

const runs = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function untilGone(pids: readonly number[]): Promise<void> {
  for (const until = Date.now() + END_MS; pids.some(runs) && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 20));
}

function signal(pids: readonly number[], name: "SIGTERM" | "SIGKILL"): void {
  for (const pid of pids) try { process.kill(pid, name); } catch { /* It ended by itself. The next look decides. */ }
}

function fromThisCall(all: readonly Candidate[], privateTmp: string): Candidate[] {
  // The folder itself or a place in it, as the whole beginning of a value.
  const names = (environment: string): boolean => [" ", "/"].some(end => `${environment} `.includes(`=${privateTmp}${end}`));
  const found = family(all.filter(({ environment }) => names(environment)).map(({ pid }) => pid), all);
  return all.filter(({ pid }) => found.has(pid));
}

/** What may have come from the command, and AMC cannot know it. */
async function undecided(all: readonly Candidate[], folders: readonly string[]): Promise<Candidate[]> {
  const mayBe = all.filter(({ environment, folder, program }) => !OTHER_CALL.test(environment) && (/^(\/usr)?\/bin\/[^/]+$/.test(program) || folders.some(path => folder !== "" && within(path, folder))));
  if (mayBe.length === 0) return [];
  const outside = new Set((await ask("/usr/bin/osascript", ["-l", "JavaScript", "-e", OUTSIDE, ...all.map(({ pid }) => String(pid))])).trim().split(" ").map(Number));
  // What a program outside started, such as another AMC with a command of its own, did not come from this command either.
  const others = family(all.filter(({ pid }) => outside.has(pid)).map(({ pid }) => pid), all);
  const open = mayBe.filter(({ pid }) => !others.has(pid));
  await untilGone(open.map(({ pid }) => pid)); // many a program is only about to end
  return open.filter(({ pid }) => runs(pid));
}

function named(programs: readonly Candidate[]): string {
  const more = programs.length - NAMED;
  const shown = programs.slice(0, NAMED).map(({ pid, program }) => `${basename(program).replace(/[^\w.+-]/g, "_").slice(0, 40) || "a program"} (number ${pid})`);
  return `${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** Ends what the command left running, and says what it ended and what it could not decide. */
export async function endLeftovers({ startedAt, privateTmp, folders }: CommandTraces): Promise<Leftovers> {
  const ended = new Map<number, Candidate>(), notes: string[] = [];
  const say = (left: readonly Candidate[], looked: boolean): Leftovers => {
    const gone = [...ended.values()].filter(({ pid }) => !left.some(one => one.pid === pid));
    if (gone.length === 1) notes.push(`AMC ended a program that this command had left running: ${named(gone)}. Use job_start for a program that should go on.`);
    if (gone.length > 1) notes.push(`AMC ended ${gone.length} programs that this command had left running: ${named(gone)}. Use job_start for programs that should go on.`);
    if (left.length > 0) notes.push(`AMC cannot tell whether everything that this command started has ended. ${left.length === 1 ? "This program" : "These programs"} may come from it and still ${left.length === 1 ? "runs" : "run"}: ${named(left)}.`);
    return { looked, clear: left.length === 0, notes };
  };
  try {
    for (const name of ["SIGTERM", "SIGKILL", "SIGKILL"] as const) {
      const all = await candidates(startedAt), ours = fromThisCall(all, privateTmp);
      if (ours.length === 0) return say(await undecided(all, folders), true);
      for (const one of ours) ended.set(one.pid, one);
      signal(ours.map(({ pid }) => pid), name);
      await untilGone(ours.map(({ pid }) => pid));
    }
    const all = await candidates(startedAt), ours = fromThisCall(all, privateTmp);
    return say([...ours, ...await undecided(all.filter(one => !ours.includes(one)), folders)], true);
  } catch {
    // One of the programs that AMC asks did not answer. What still runs of the programs that AMC knew is told; the rest is one line in the record.
    return say([...ended.values()].filter(({ pid }) => runs(pid)), false);
  }
}
