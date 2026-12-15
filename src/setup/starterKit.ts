/**
 * HL-35: `amc init --coding --kit`, five fixed starter files next to `.amc`: an AGENTS.md with headings, a progress
 * file, a decision-record template with a folder for declined decisions, and a clean-state checklist.
 *
 * Each file is written only where nothing is: an existing one is reported `kept` after an `lstat` and never opened. A
 * symbolic link at a target or on its folder path, or a directory where a file goes, refuses the whole kit before
 * anything is written. Writes are exclusive-create without following links. The files are not signed.
 *
 * The templates hold no project facts, no code span and no rule word (ruleSegments.ts RULE_WORD), so HL-01 coverage
 * reads no sentence from AGENTS.md and `amc rules propose` proposes nothing from it (tests/starterKit.test.ts).
 */
import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync, writeFileSync, type Stats } from "node:fs";
import { join, sep } from "node:path";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { codingMoveInterrupted } from "./codingMove.js";
import { hasCodingSetup } from "./codingAdoption.js";

const AGENTS = `# Agent instructions

This file was written by amc init --coding --kit as a starting point. AMC does not sign it.
Replace the text under each heading with facts about this project.

## Project

Write here what this project is and where its main parts live.

## Verify

AMC reads the checks it runs after a turn that changes files from .amc/tools.yaml (afterEdits).
To have AMC propose checks from the files at this folder's root, run amc tools checks suggest.

## Escalate

Write here who to contact, and how, when a task is blocked or a decision is outside the agent's remit.

## Records

The state of the work is kept in PROGRESS.md. Decisions are recorded in docs/decisions.
docs/CLEAN_STATE.md is a checklist for ending a session.
`;

const PROGRESS = `# Progress

Where the work stands, kept by the people and agents working here. AMC does not sign this file.

## Current state

Nothing recorded yet.

## Next step

Nothing recorded yet.

## Open questions

Nothing recorded yet.
`;

const DECISION = `# 0000: Title of the decision

Copy this file to the next free number to record a decision.

## Status

Proposed, accepted, or replaced (name the record that replaces it).

## Context

What made a decision necessary.

## Decision

What was decided.

## Consequences

What follows from it, including what becomes harder.

A decision that was considered and declined is recorded in docs/decisions/declined.
`;

const CLEAN_STATE = `# Clean state

A checklist for ending a session so that the next one can start from here. Tick each line, or write down why it is open.

- [ ] The project's checks were run, and their results are written in PROGRESS.md.
- [ ] PROGRESS.md says what is done, what is in progress, and the next step.
- [ ] Each decision made in this session has a record in docs/decisions.
- [ ] No temporary files or debugging changes are left behind.
- [ ] Open questions are written in PROGRESS.md.
`;

/** The kit, in the order it is written and reported; `dirs` are the folders on the path, outermost first. */
const KIT: ReadonlyArray<{ readonly path: string; readonly dirs: readonly string[]; readonly text: string }> = [
  { path: "AGENTS.md", dirs: [], text: AGENTS },
  { path: "PROGRESS.md", dirs: [], text: PROGRESS },
  { path: "docs/decisions/0000-template.md", dirs: ["docs", "docs/decisions"], text: DECISION },
  { path: "docs/decisions/declined/.gitkeep", dirs: ["docs", "docs/decisions", "docs/decisions/declined"], text: "" },
  { path: "docs/CLEAN_STATE.md", dirs: ["docs"], text: CLEAN_STATE }
];

export interface StarterKitFile { readonly path: string; readonly outcome: "wrote" | "kept" }

const refuse = (message: string): never => { throw new Error(`${escapeTerminalControls(message)} The starter kit files were not written.`); };
const fail = (message: string): never => { throw new Error(escapeTerminalControls(message)); };
const PLAIN: Readonly<Record<string, string>> = { EACCES: "permission denied", EPERM: "not permitted", ENOSPC: "the disk is full", EROFS: "the file system is read-only",
  EEXIST: "something appeared at that path", ELOOP: "a symbolic link appeared at that path" };
const plain = (error: unknown): string => { const code = (error as NodeJS.ErrnoException).code; return code === undefined ? "it could not be written" : PLAIN[code] ?? `it could not be written (${code})`; };
const lstatOrNull = (path: string): Stats | null => {
  try { return lstatSync(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
};

/** Refuses a link or a wrong kind at any folder or file of the kit; returns which files exist (to keep). */
function preflight(root: string): ReadonlySet<string> {
  const existing = new Set<string>();
  for (const file of KIT) {
    for (const dir of file.dirs) {
      const stat = lstatOrNull(join(root, dir));
      if (stat?.isSymbolicLink()) refuse(`${dir} is a symbolic link; the starter kit is written inside this folder.`);
      if (stat !== null && !stat.isDirectory()) refuse(`${dir} is not a directory.`);
    }
    const stat = lstatOrNull(join(root, file.path));
    if (stat?.isSymbolicLink()) refuse(`${file.path} is a symbolic link; the starter kit is written inside this folder.`);
    if (stat?.isDirectory()) refuse(`${file.path} is a directory, not a file.`);
    if (stat !== null) existing.add(file.path);
  }
  return existing;
}

/** One folder level at a time, never through a link, and still inside the workspace. */
function ensureDirs(root: string, dirs: readonly string[]): void {
  for (const dir of dirs) {
    try { mkdirSync(join(root, dir)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const stat = lstatSync(join(root, dir));
    if (stat.isSymbolicLink() || !stat.isDirectory()) fail(`${dir} changed while the starter kit was written.`);
  }
  const last = dirs.at(-1);
  if (last !== undefined && !realpathSync(join(root, last)).startsWith(`${root}${sep}`)) fail(`${last} leads outside this folder.`);
}

/** Exclusive create, no link followed; a file that appeared since the preflight is kept. */
function writeNew(root: string, path: string, text: string): StarterKitFile["outcome"] {
  let fd: number;
  try { fd = openSync(join(root, path), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST" && lstatSync(join(root, path)).isFile()) return "kept";
    throw error;
  }
  try { writeFileSync(fd, text); } finally { closeSync(fd); }
  return "wrote";
}

/** Writes the kit in a folder that has the coding setup; `log` gets one line per file, the unsigned line and the next command. */
export function runStarterKit(workspace: string, log: (line: string) => void): StarterKitFile[] {
  if (codingMoveInterrupted(workspace)) throw new Error("Finish the interrupted coding setup before writing starter files.");
  if (!hasCodingSetup(workspace)) throw new Error("This folder does not have the coding setup, so the starter kit was not written.");
  const root = realpathSync(workspace);
  const existing = preflight(root);
  // ponytail: a folder swapped for a link between the preflight and the write is caught by the lstat after each mkdir
  // and by O_NOFOLLOW on the file, not for a parent swapped higher up mid-run; an openat-style walk is the upgrade.
  const files: StarterKitFile[] = [];
  for (const [index, file] of KIT.entries()) {
    try {
      if (existing.has(file.path)) { files.push({ path: file.path, outcome: "kept" }); continue; }
      ensureDirs(root, file.dirs);
      files.push({ path: file.path, outcome: writeNew(root, file.path, file.text) });
    } catch (error) {
      // Stop at the first failure and say what is on disk: what was written or kept, what failed, what was not tried.
      for (const done of files) log(`${done.outcome} ${done.path}`);
      log(`failed ${file.path}: ${error instanceof Error && (error as NodeJS.ErrnoException).code === undefined ? error.message : plain(error)}`);
      for (const rest of KIT.slice(index + 1)) log(`not attempted ${rest.path}`);
      throw new Error(`The starter kit stopped at ${file.path}.`);
    }
  }
  for (const file of files) log(`${file.outcome} ${file.path}`);
  log("These files are not signed; edit them as you like.");
  log("Next: amc tools checks suggest");
  return files;
}
