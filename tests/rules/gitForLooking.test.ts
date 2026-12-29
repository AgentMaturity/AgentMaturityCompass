/** A Git line that runs without a question only looks: with AMC's settings Git starts no program that a Git folder names. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";
import { LOOKING, LOOKS, gitForLooking } from "../../src/rules/keptNames.js";
import { LOOKING_LINES } from "../../src/rules/onlyLooks.js";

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

test("a Git line that only looks reads no settings from the home folder of the commands", () => {
  const { folder, started } = twoGitFolders(), home = join(folder, "home"), { GIT_CONFIG_GLOBAL: _none, ...env } = ENV;
  mkdirSync(join(home, ".config", "git"), { recursive: true });
  writeFileSync(join(home, ".gitconfig"), `[filter "x"]\n\tclean = '${join(folder, "program")}'\n`);
  writeFileSync(join(home, ".config", "git", "ignore"), "/home/\n");
  writeFileSync(join(folder, ".gitattributes"), "note.txt filter=x\n");
  const lookAtHome = (line: string, more: Readonly<Record<string, string>>): string => {
    writeFileSync(join(folder, "note.txt"), "two\n"); // as long as before, so that Git has to read it
    utimesSync(join(folder, "note.txt"), 2, 2);
    return execFileSync("/bin/sh", ["-c", line], { cwd: folder, env: { ...env, HOME: home, ...more }, encoding: "utf8", stdio: "pipe" });
  };
  for (const line of [...LOOKING, ...LOOKING_LINES].filter((words) => words.startsWith("git "))) {
    lookAtHome(line, gitForLooking(LOOKS));
    expect(existsSync(started), line).toBe(false);
  }
  // What Git leaves out of its lists stays left out: AMC writes that file into the same home.
  expect(lookAtHome("git status --short", gitForLooking(LOOKS))).not.toContain("home/");
  lookAtHome("git status --short", { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "false", GIT_CONFIG_KEY_1: "core.hooksPath", GIT_CONFIG_VALUE_1: "/dev/null" });
  expect(existsSync(started)).toBe(true);
});

test("only a line that ran by such a rule gets these settings", () => {
  for (const rule of ["git status --short", "git status, git branch"]) expect(gitForLooking(rule)).toEqual(gitForLooking(LOOKS));
  for (const rule of [undefined, "npm test", "git diff", "git status, npm test"]) expect(gitForLooking(rule)).toEqual({});
});

test("only a rule for looking turns off every Git transport", () => {
  expect(gitForLooking(LOOKS).GIT_ALLOW_PROTOCOL).toBe("none");
  expect(gitForLooking("git status, git branch").GIT_ALLOW_PROTOCOL).toBe("none");
  expect(gitForLooking("git diff")).not.toHaveProperty("GIT_ALLOW_PROTOCOL");
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "amc-local-remote-")));
  folders.push(repo);
  execFileSync("git", ["init", "--bare", "-q"], { cwd: repo, env: ENV });
  const list = (settings: Readonly<Record<string, string>>) => execFileSync("git", ["ls-remote", pathToFileURL(repo).href],
    { cwd: repo, env: { ...ENV, ...settings }, encoding: "utf8", stdio: "pipe" });
  expect(() => list(gitForLooking(LOOKS))).toThrow("transport 'file' not allowed");
  expect(list({})).toBe("");
});
