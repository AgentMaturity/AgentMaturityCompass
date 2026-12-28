/** A Git line that runs without a question only looks: with AMC's settings Git starts no program that a Git folder names. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { LOOKING, LOOKS, gitForLooking } from "../../src/rules/keptNames.js";

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const ENV = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@b.c", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@b.c" };

/** A Git folder with a second one inside. Both name a program for Git to start. */
function twoGitFolders(): { readonly folder: string; readonly started: string } {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-git-looks-"))), inner = join(folder, "inner"), started = join(folder, "started");
  folders.push(folder);
  mkdirSync(inner);
  const program = join(folder, "program");
  writeFileSync(program, `#!/bin/sh\necho x >> '${started}'\n`, { mode: 0o755 });
  const git = (cwd: string, ...words: string[]): string => execFileSync("git", words, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" });
  for (const cwd of [inner, folder]) {
    git(cwd, "init", "-q");
    writeFileSync(join(cwd, "note.txt"), "one\n");
    git(cwd, "add", ...(cwd === folder ? ["note.txt", "inner"] : ["note.txt"]));
    git(cwd, "commit", "-qm", "first");
    git(cwd, "config", "core.fsmonitor", program);
    writeFileSync(join(cwd, ".git", "hooks", "post-index-change"), `#!/bin/sh\necho x >> '${started}'\n`, { mode: 0o755 });
    utimesSync(join(cwd, "note.txt"), 1, 1);
  }
  return { folder, started };
}
const look = (folder: string, line: string, more: Readonly<Record<string, string>>): string => execFileSync("/bin/sh", ["-c", line], { cwd: folder, env: { ...ENV, ...more }, encoding: "utf8", stdio: "pipe" });

test("a Git line that only looks starts no program that a Git folder names", () => {
  const { folder, started } = twoGitFolders();
  for (const line of LOOKING.filter((words) => words.startsWith("git "))) {
    look(folder, line, gitForLooking(LOOKS));
    expect(existsSync(started), line).toBe(false);
  }
  expect(look(folder, "git status --short", gitForLooking(LOOKS))).toContain("?? program");
  // The same folder without AMC's settings: here the programs do start.
  look(folder, "git status --short", {});
  expect(existsSync(started)).toBe(true);
});

test("only a line that ran by such a rule gets these settings", () => {
  for (const rule of ["git status --short", "git status, git branch"]) expect(gitForLooking(rule)).toEqual(gitForLooking(LOOKS));
  for (const rule of [undefined, "npm test", "git diff", "git status, npm test"]) expect(gitForLooking(rule)).toEqual({});
});
