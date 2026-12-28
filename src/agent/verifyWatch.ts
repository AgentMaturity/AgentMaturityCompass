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
import { escapeTerminalControls } from "../utils/terminalEscape.js";

export interface WatchConfig { readonly paths?: readonly string[]; readonly tests?: readonly string[] }
const VERIFICATION_CHANGED_KIND = "native-verification-changed";
/** Matching files per snapshot, bytes per file, and paths listed in a row. */
const LIMITS = Object.freeze({ files: 5_000, fileBytes: 1024 * 1024, listed: 50 });
/** Directories never walked. ponytail: a glob into these matches nothing; walk them only if a check list needs it. */
const SKIPPED_DIRS: ReadonlySet<string> = new Set([".git", "node_modules"]);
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

/** Programs that run a file which the command names, and programs that start one of them. */
const RUNS = /^(?:(?:ba|z|da|k|fi)?sh|node(?:js)?|deno|bun|tsx|ts-node|python[\d.]*|ruby|perl|php|lua|Rscript|pytest|vitest|jest|mocha|bats)$/;
const STARTS = /^(?:npx|bunx|uvx|uv|poetry|pipenv|pnpm|yarn|npm)$/;
const OUTSIDE = /^[/~]|^\.\.?(?:\/|$)|[$`\x00-\x1f]/;

/** The files of the folder that a check runs, such as `check.sh` in `sh check.sh` and in `./check.sh`. A file that a check only looks at is not one of them. */
export function filesRun(command: string): readonly string[] {
  const { commands, denyOnly = [] } = readShellCommand(command.replace(/\s\d?>{1,2}\s*(?:&\d|[^\s;|&]+)/g, "")), base = (word = ""): string => posix.basename(word);
  let folder = "";
  const names = [...commands, ...denyOnly].flatMap(({ words: all }) => {
    const words = all.slice(Math.max(all.findIndex(word => !/^\w+=/.test(word)), 0));
    if (words[0] === "cd") { folder = posix.join(folder, words[1] ?? ""); return []; }
    const [program = "", ...rest] = words.slice(Math.max(STARTS.test(base(words[0])) ? words.findIndex(word => RUNS.test(base(word))) : 0, 0));
    const shell = base(program).endsWith("sh"), first = rest.findIndex(word => !word.startsWith("-")), options = first < 0 ? rest : rest.slice(0, first);
    // ponytail: the first file only. Whoever names more adds them by hand.
    const file = !RUNS.test(base(program)) || shell && options.some(word => /^-[a-z]*c/.test(word)) ? undefined
      : rest.find((word, at) => !word.startsWith("-") && (shell ? !/^[-+]o$/.test(rest[at - 1] ?? "") : /^[\w@+./-]*[./][\w@+./-]*$/.test(word)));
    return [...(program.includes("/") ? [program] : []), ...(file === undefined ? [] : [file])].map(name => name.startsWith("/") ? name : posix.join(folder, name));
  });
  return [...new Set(names.map(name => name.replace(/\/$/, "/**")))].filter(name => !OUTSIDE.test(name) && pathGlobProblem(name) === null);
}

/** What AMC compares when an owner switched it on: the names of the signed list, and the files that its checks run. */
export function watchOf({ checks, watch }: { readonly checks: readonly { readonly command: string }[]; readonly watch?: WatchConfig | undefined }): WatchConfig | undefined {
  return watch && { ...watch, tests: [...new Set([...watch.tests ?? [], ...checks.flatMap(({ command }) => filesRun(command))])] };
}

const count = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;

/** The matching regular files under the workspace. Symlinks are neither followed nor read. Never throws. */
export function takeWatchSnapshot(workspace: string, watch: WatchConfig, limits: { readonly files?: number } = {}): WatchSnapshot {
  const cap = limits.files ?? LIMITS.files;
  // The file reader refuses a path whose real path differs, so walk from the workspace's real path.
  let root: string;
  try { root = realpathSync(workspace); } catch { return { files: new Map(), complete: false, capped: false, matched: 0, tooLarge: 0, unread: 1 }; }
  const watched: PathMatcher[] = (watch.paths ?? []).map(compilePathGlob), tests: PathMatcher[] = (watch.tests ?? []).map(compilePathGlob);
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
      const isWatched = watched.some(glob => matchPathGlob(glob, rel)), isTest = tests.some(glob => matchPathGlob(glob, rel));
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
export function recordWatchChange(session: SessionService, turn: number, before: WatchSnapshot, after: WatchSnapshot,
  change: { readonly counts: WatchCounts; readonly paths: readonly string[] }): void {
  const listed = change.paths.slice(0, LIMITS.listed).map(path => escapeTerminalControls(path));
  const incomplete = change.counts.complete ? {} : { matched: after.matched, tooLarge: Math.max(before.tooLarge, after.tooLarge),
    unread: before.unread + after.unread };
  session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify({ paths: listed, more: change.paths.length - listed.length }),
    meta: { kind: VERIFICATION_CHANGED_KIND, version: 1, turn, ...change.counts, ...incomplete } });
}
