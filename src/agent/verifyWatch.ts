/**
 * HL-09: record a turn's changes to what the workspace checks test. When the signed `afterEdits.watch` lists globs, a
 * snapshot of the matching regular files is taken at turn start and again at the end of a turn that changed files; when
 * a compared file differs, was added or was deleted, one signed `native-verification-changed` row is written before the
 * status row. Record only: nothing is refused or asked. The compare reads the files, not the calls, so a change made
 * through the shell is found like one made by a file tool.
 */
import { createHash } from "node:crypto";
import { readdirSync, realpathSync } from "node:fs";
import { join, posix } from "node:path";
import { readShellCommand } from "../enforce/shellCommandJudge.js";
import type { SessionService } from "../session/sessionService.js";
import { compilePathGlob, matchPathGlob, pathGlobProblem, type PathMatcher } from "../skills/skillPathGlob.js";
import { readRegularFile, regularFileStat } from "../tools/builtin/fsRegularFile.js";
import { insideWorkspace } from "../tools/builtin/workspacePath.js";
import { foldName } from "../toolhub/protectedPaths.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";

export interface WatchConfig { readonly commands?: readonly string[]; readonly paths?: readonly string[]; readonly tests?: readonly string[] }
export const VERIFICATION_CHANGED_KIND = "native-verification-changed";
/** Matching files per snapshot, bytes per file, and paths listed in a row. */
const LIMITS = Object.freeze({ files: 5_000, fileBytes: 1024 * 1024, listed: 50 });
/** Directories never walked. Python writes into the last one whenever it runs. ponytail: a glob into these matches nothing; walk them only if a check list needs it. */
const SKIPPED_DIRS: ReadonlySet<string> = new Set([".git", "node_modules", "__pycache__"]);
/** Fixed markers that skip or focus tests (JS/TS, pytest, unittest, Go, Rust). `only` runs one test and skips the rest. */
const ONLY_MARKERS = /\b(?:it|test|describe|suite)\.only\b|\b(?:fit|fdescribe)\s*\(/g;
const SKIP_MARKERS = /\b(?:it|test|describe|suite)\.(?:skip|todo)\b|\b(?:xit|xdescribe|xtest)\s*\(|@pytest\.mark\.(?:skip|skipif|xfail)\b|\bunittest\.skip\b|\bt\.Skip\(|#\[ignore\]/g;

interface FileFacts { readonly size: number; readonly sha256: string | null; readonly watched: boolean; readonly test: boolean; readonly skip: number; readonly only: number }
export interface WatchSnapshot {
  readonly files: ReadonlyMap<string, FileFacts>;
  /** False when a cap was reached or a file could not be read: a difference may then be missing. */
  readonly complete: boolean;
  /** Past the file cap: only some matching files are held, so only files both snapshots hold are compared. */
  readonly capped: boolean;
  /** Every matching file found, including those past the cap. */
  readonly matched: number;
  readonly tooLarge: number;
  readonly unread: number;
}
export interface WatchCounts {
  readonly watchedEdited: number; readonly testsDeleted: number; readonly testsEdited: number; readonly testsAdded: number;
  readonly skipAdded: number; readonly onlyAdded: number; readonly complete: boolean;
}

/** Programs that run a file which the command names: shells, languages and runners of tests. And programs that start one of them. */
const SHELL = /^(?:ba|z|da|k|fi)?sh$/, LANGUAGE = /^(?:node(?:js)?|deno|bun|tsx|ts-node|python[\d.]*|ruby|perl|php|lua|Rscript)$/, RUNNER = /^(?:pytest|mocha|bats|vitest|jest)$/;
const STARTS = /^(?:npx|bunx|uvx|uv|poetry|pipenv|pnpm|yarn|npm)$/;
/** These look for tests with the given words in their path. So a folder there is no file that they run. */
const FILTERS = /^(?:vitest|jest|bun)$/;
const LOADS = /^(?:-r|--(?:require|import|loader))$/, CONFIG = /^(?:-c|--config)$/;
/** Options whose next word is no file that runs: a setting, or a place that the program writes to. */
const TAKES_A_WORD = /^(?:-[oIWXP]|--(?:[\w-]*(?:[Oo]ut|xml|html|log|report|[Dd]ir|temp|cov|cache)[\w-]*|env-file|project|conditions|tsconfig))$/;
const FILE = /^[\w@+./-]*[./][\w@+./-]*$/;
const OUTSIDE = /^[/~]|^\.\.?(?:\/|$)|[$`\x00-\x1f]/;

/** The file that a shell runs. A line (`-c`) names none, and with `-n` the shell only looks at the file. */
function shellFile(words: readonly string[]): readonly string[] {
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!;
    if (/^-[a-zA-Z]*[cn]/.test(word)) return [];
    if (/^(?:[-+][a-zA-Z]*o|--(?:rcfile|init-file))$/.test(word)) at++;
    else if (!/^[-+]/.test(word)) return [word];
  }
  return [];
}

/** The files that a language runs: the first one, and what it loads before. A runner of tests runs every file and folder that it is given. */
function programFiles(program: string, words: readonly string[]): readonly string[] {
  const found: string[] = [];
  let every = RUNNER.test(program), filters = FILTERS.test(program), bare = every && !filters;
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!, before = words[at - 1] ?? "", cut = word.indexOf("=");
    if (word.startsWith("-")) {
      const option = cut < 0 ? word : word.slice(0, cut), value = cut < 0 ? words[at + 1] ?? "" : word.slice(cut + 1);
      // `bats -r` goes into folders.
      const loads = program !== "bats" && LOADS.test(option), config = every && CONFIG.test(option), module = !every && option === "-m";
      // Code in the line itself, or a look at the text.
      if (!every && /^(?:-\w*[celp]|--(?:check|eval|print))$/.test(option) || module && !RUNNER.test(value)) return found;
      if (loads && /^\.\.?\//.test(value) || config && FILE.test(value)) found.push(value);
      if (module) { every = bare = true; filters = false; }
      if (option === "--test") every = true;
      if (cut < 0 && (loads || config || module || TAKES_A_WORD.test(option))) at++;
      continue;
    }
    const name = word.replace(/::.*$/, "");
    if (FILE.test(name) || /[./]/.test(name) && name.includes(" ")) { if (!every) return [...found, name]; if (!filters || /\.\w+$/.test(name)) found.push(name); }
    // A word behind an option can belong to it.
    else if (every) { if (bare && (!before.startsWith("-") || before.includes("=") || /^-[qxvlsr]\w*$/.test(before))) found.push(name); }
    else if (word === "test") every = true;
    else if (word !== "run" && word !== "watch") return found;
  }
  return found;
}

/** The files and folders of the workspace that a check runs, such as `check.sh` in `sh check.sh` and in `./check.sh`. A file that a check only looks at is not one of them. Empty: AMC cannot tell. */
export function filesRun(command: string): readonly string[] {
  // A file that a shell reads in runs too.
  const line = command.replace(/\s\d?>{1,2}\s*(?:&\d|[^\s;|&]+)/g, "").replace(/(^|[;&|\n]\s*)(?:source|\.)(?=\s)/g, "$1sh");
  const { commands, denyOnly = [] } = readShellCommand(line), base = (word = ""): string => posix.basename(word);
  const runs = (word: string): boolean => [SHELL, LANGUAGE, RUNNER].some(kind => kind.test(base(word)));
  let folder = "";
  const names = [...commands, ...denyOnly].flatMap(({ words: all }) => {
    const words = all.slice(Math.max(all.findIndex(word => !/^\w+=/.test(word)), 0));
    if (words[0] === "cd") { folder = posix.join(folder, words[1] ?? ""); return []; }
    const [program = "", ...rest] = words.slice(Math.max(STARTS.test(base(words[0])) ? words.findIndex(runs) : 0, 0));
    if (/^(?:npm|pnpm|yarn|bun)$/.test(base(program)) && /^(?:test|run|run-script|start|build)$/.test(rest[0] ?? "")) return [posix.join(folder, "package.json")];
    const files = SHELL.test(base(program)) ? shellFile(rest) : runs(program) ? programFiles(base(program), rest) : [];
    return [...(program.includes("/") ? [program] : []), ...files].map(name => (name.startsWith("/") ? name : posix.join(folder, name)).replace(/\/+$/, ""));
  });
  return [...new Set(names)].filter(name => name !== "" && !OUTSIDE.test(name) && !name.split("/").some(part => SKIPPED_DIRS.has(part)) && pathGlobProblem(name) === null);
}

/** What AMC compares when an owner switched it on: the names of the signed list, and what its checks run. Such a name can be a file or a folder. */
export function watchOf({ checks, watch }: { readonly checks: readonly { readonly command: string }[]; readonly watch?: WatchConfig | undefined }): WatchConfig | undefined {
  return watch && { ...watch, commands: checks.map(check => check.command), tests: [...new Set([...watch.tests ?? [], ...checks.flatMap(({ command }) => filesRun(command)).flatMap(name => [name, `${name}/**`])])] };
}

/** Follow only explicit check inputs inside the project. Never run a script to discover what it starts. */
function checkTargets(root: string, commands: readonly string[]): Set<string> {
  const targets = new Set<string>(), seen = new Set<string>(), queue = [...commands];
  const enqueue = (line: unknown): void => {
    if (typeof line === "string" && line.length <= 4096 && queue.length < 128) queue.push(line);
  };
  for (const command of queue) {
    if (seen.has(command)) continue;
    seen.add(command);
    for (const path of filesRun(command)) {
      if (targets.size >= 128) return targets;
      try {
        const { full, rel } = insideWorkspace(root, path);
        if (!rel || rel.split("/").some(part => SKIPPED_DIRS.has(part))) continue;
        targets.add(foldName(rel));
        const pkg = posix.basename(path) === "package.json";
        if (!pkg && !/\.(?:ba|z|k)?sh$/i.test(path) && !/^(?:ba|z|k)?sh\s/.test(command)) continue;
        const bytes = readRegularFile(full, 65537);
        if (bytes.length > 65536) continue;
        const text = bytes.toString("utf8");
        if (pkg) {
          const { scripts } = JSON.parse(text) as { scripts?: Record<string, unknown> };
          const name = /(?:^|\s)(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?([\w:.-]+)/.exec(command)?.[1];
          if (name && scripts) for (const prefix of ["pre", "", "post"]) enqueue(scripts[prefix + name]);
        } else for (const line of text.split("\n")) enqueue(line.trim());
      } catch { /* Missing, protected or outside the project. The original name stays on the watch list. */ }
    }
  }
  return targets;
}

const count = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;

/** The matching regular files under the workspace. The walk skips symlinks. Explicit inputs include their in-project targets. Never throws. */
export function takeWatchSnapshot(workspace: string, watch: WatchConfig, limits: { readonly files?: number } = {}): WatchSnapshot {
  const cap = limits.files ?? LIMITS.files;
  // The file reader refuses a path whose real path differs, so walk from the workspace's real path.
  let root: string;
  try { root = realpathSync(workspace); } catch { return { files: new Map(), complete: false, capped: false, matched: 0, tooLarge: 0, unread: 1 }; }
  const patterns = (names: readonly string[] = []): PathMatcher[] => names.map(name => compilePathGlob(foldName(name)));
  const watched = patterns(watch.paths), tests = patterns(watch.tests), targets = checkTargets(root, watch.commands ?? []);
  const files = new Map<string, FileFacts>();
  let complete = true, capped = false, matched = 0, tooLarge = 0, unread = 0;
  const dirs = [""];
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    let entries;
    try { entries = readdirSync(join(root, dir), { withFileTypes: true }); } catch { complete = false; unread++; continue; }
    for (const entry of entries) {
      const rel = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (!SKIPPED_DIRS.has(entry.name)) dirs.push(rel); continue; }
      if (!entry.isFile()) continue; // a symlink, socket or device is never read
      const folded = foldName(rel), isWatched = watched.some(glob => matchPathGlob(glob, folded));
      const isTest = targets.has(folded) || tests.some(glob => matchPathGlob(glob, folded));
      if (!isWatched && !isTest) continue;
      // Past the cap a match is counted, not read.
      if (++matched > cap) { complete = false; capped = true; continue; }
      try {
        const size = regularFileStat(join(root, rel))?.size ?? 0;
        if (size > LIMITS.fileBytes) { complete = false; tooLarge++; files.set(rel, { size, sha256: null, watched: isWatched, test: isTest, skip: 0, only: 0 }); continue; }
        const bytes = readRegularFile(join(root, rel));
        const text = isTest ? bytes.toString("utf8") : "";
        files.set(rel, { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), watched: isWatched, test: isTest,
          skip: count(text, SKIP_MARKERS), only: count(text, ONLY_MARKERS) });
      } catch { complete = false; unread++; }
    }
  }
  return { files, complete, capped, matched, tooLarge, unread };
}

/** The differences between two snapshots, or null when no compared file differs. Past the cap, only files both hold are compared. */
export function compareWatch(before: WatchSnapshot, after: WatchSnapshot): { readonly counts: WatchCounts; readonly paths: readonly string[] } | null {
  let watchedEdited = 0, testsDeleted = 0, testsEdited = 0, testsAdded = 0, skipAdded = 0, onlyAdded = 0;
  const paths: string[] = [];
  const compared = before.capped || after.capped ? [...before.files.keys()].filter(path => after.files.has(path))
    : [...new Set([...before.files.keys(), ...after.files.keys()])];
  for (const path of compared.sort()) {
    const was = before.files.get(path), now = after.files.get(path);
    if (was !== undefined && now !== undefined && was.size === now.size && was.sha256 === now.sha256) continue;
    paths.push(path);
    if (was?.watched === true || now?.watched === true) watchedEdited++;
    if (was?.test === true && now === undefined) testsDeleted++;
    else if (was === undefined && now?.test === true) testsAdded++;
    else if (was?.test === true || now?.test === true) testsEdited++;
    if (now?.test === true) {
      skipAdded += Math.max(0, now.skip - (was?.skip ?? 0));
      onlyAdded += Math.max(0, now.only - (was?.only ?? 0));
    }
  }
  const complete = before.complete && after.complete;
  if (paths.length === 0) return null;
  return { counts: { watchedEdited, testsDeleted, testsEdited, testsAdded, skipAdded, onlyAdded, complete }, paths };
}

/** One signed row: counts in meta, at most 50 escaped paths (and how many more) in the payload. */
export function recordWatchChange(session: Pick<SessionService, "recordProjectedEvidence">, turn: number, before: WatchSnapshot, after: WatchSnapshot,
  change: { readonly counts: WatchCounts; readonly paths: readonly string[] }): void {
  const listed = change.paths.slice(0, LIMITS.listed).map(path => escapeTerminalControls(path));
  const incomplete = change.counts.complete ? {} : { matched: after.matched, tooLarge: Math.max(before.tooLarge, after.tooLarge),
    unread: before.unread + after.unread };
  session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify({ paths: listed, more: change.paths.length - listed.length }),
    meta: { kind: VERIFICATION_CHANGED_KIND, version: 1, turn, ...change.counts, ...incomplete } });
}
