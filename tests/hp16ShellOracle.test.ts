import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readShellCommand } from "../src/enforce/shellCommandJudge.js";

/**
 * HP-16: the reader and the shell agree. Every line of the differential corpus that AMC reads is run through the real
 * `/bin/sh -c` (bash on macOS, dash on Linux CI), and through `/bin/dash` too where it exists, in a throwaway folder
 * whose PATH holds only stub programs; each stub logs its name and arguments and exits 0. Every program the shell
 * starts, with its exact words, must be one of the commands AMC reported for that line: nothing runs that AMC did not
 * judge. This checks one direction (what ran is among what was reported); a reported command the shell does not reach
 * (after `||`, inside a stubbed wrapper) is not an error. A line whose program is a path (`/bin/rm`)
 * would start a real program, so it is not run; those lines are listed and counted below so none is dropped silently.
 */

interface Fixture { readonly cases: readonly { readonly command: string }[] }
const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/hp16-bash-guard/base-verdicts.json"), "utf8")) as Fixture;
const EXTRA = [
  "git status && npm test", "git status || git push", "npm test | tee out", "git status; git push\ngit log", "FOO=1 git status",
  "env FOO=1 git status", "env -i git push", "sudo -u root git push", "timeout -s KILL 5 git push", "nice -n 5 make", "nice -5 make",
  "xargs -0 git push", "find . -exec git push '{}' ';'", "find . -execdir git push '{}' +", "command -p git push", "command -v git",
  "exec git push", "nohup git push", "time -p git push", "doas git push", "eval git status", "eval 'git status; git push'",
  "bash -c 'git status'", "sh -lc 'git push && git log'", "if git status; then git push; fi", "! git push", "echo 'rm -rf build' a#b",
  "git log --format='%h %s'", "git commit -m \"drop sudo\"", "grep -n 'curl ' a.txt", "r\"m\" -rf x", "'rm' -rf x",
  // The comment trick with nothing else unreadable in it: unread today; if the reader ever read it, the shell would run git push.
  "git status #'\ngit push\n#'", "git status #\\\ngit push", "git status a#b\ngit push",
];

/** Not run: their program is a path, so the shell would start a real program instead of a stub. */
const PATH_PROGRAM_LINES: string[] = ["/bin/rm -rf x", "/usr/bin/git push", "../../bin/rm -rf x", "./rm -rf x", "ln -s /bin/rm ./zz && ./zz -rf x",
  "/bin/rm x", "/usr/bin/curl x"];

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const root = mkdtempSync(join(tmpdir(), "amc-hp16-oracle-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const accepted = [...new Set([...fixture.cases.map(c => c.command), ...EXTRA])]
  .map(command => ({ command, reading: readShellCommand(command) }))
  .filter(({ reading }) => reading.unread === null);
/** The words a program receives: the shell passes leading NAME=value words as its environment, not as arguments. */
const argv = (words: readonly string[]): string[] => words.slice(Math.max(0, words.findIndex(word => !ASSIGNMENT.test(word))));
const runsPath = (words: readonly string[]): boolean => argv(words)[0]?.includes("/") === true;
const runnable = accepted.filter(({ reading }) => !reading.commands.some(found => runsPath(found.words)));

function stubbed(): string {
  const bin = join(root, "bin");
  spawnSync("mkdir", ["-p", bin]);
  const names = new Set(runnable.flatMap(({ reading }) => reading.commands.map(found => argv(found.words)[0]).filter((name): name is string => name !== undefined)));
  for (const name of names) {
    if (!/^[A-Za-z0-9._+-]+$/.test(name) || name === "." || name === "..") continue;
    const file = join(bin, name);
    // One append per run: pipe members run at once, and a record written in two parts could interleave with another.
    writeFileSync(file, "#!/bin/sh\nrecord=$(printf '%s\\037' \"${0##*/}\" \"$@\")\nprintf '%s\\036' \"$record\" >> \"$AMC_ORACLE_LOG\"\nexit 0\n");
    chmodSync(file, 0o755);
  }
  return bin;
}

describe("the shell runs only what the reader reported", () => {
  const bin = stubbed();

  it("covers the corpus: every accepted line is run, except these lines whose program is a path", () => {
    // A bare Node operand could name a subcommand. Its frozen row now requires review before reaching this oracle.
    expect(readShellCommand("/usr/local/bin/node x").commands[0]?.review?.kind).toBe("code");
    expect(accepted.filter(entry => !runnable.includes(entry)).map(entry => entry.command)).toEqual(PATH_PROGRAM_LINES);
    expect(runnable.length).toBe(accepted.length - PATH_PROGRAM_LINES.length);
    expect(runnable.length).toBeGreaterThan(140);
  });

  const shells = ["/bin/sh", ...(existsSync("/bin/dash") ? ["/bin/dash"] : [])];
  it.each(shells)("each program %s starts, with its words, is a command the reader reported", (shell) => {
    const mismatches: string[] = [];
    let started = 0;
    for (const [index, { command, reading }] of runnable.entries()) {
      const folder = join(root, `run-${shell.replaceAll("/", "_")}-${index}`);
      spawnSync("mkdir", ["-p", folder]);
      const log = join(folder, ".log");
      writeFileSync(log, "");
      spawnSync(shell, ["-c", command], { cwd: folder, env: { PATH: bin, AMC_ORACLE_LOG: log }, timeout: 5_000, stdio: "ignore" });
      const ran = readFileSync(log, "utf8").split("\u001e").filter(Boolean).map(entry => entry.split("\u001f").slice(0, -1));
      started += ran.length;
      const reported = reading.commands.map(found => JSON.stringify(argv(found.words)));
      for (const words of ran) if (!reported.includes(JSON.stringify(words))) mismatches.push(`${JSON.stringify(command)} ran ${JSON.stringify(words)}; reported ${reported.join(" | ")}`);
    }
    expect(mismatches).toEqual([]);
    expect(started).toBeGreaterThan(100);
  });

  it("the reviewer's lines, which the old reader misread, are not read at all", () => {
    for (const command of ["git status #\\\nr\\m -rf zz", "git status #'\necho $HOME > leaked.txt\n#'", "bash -c 'r\\m -rf x'", "eval 'r\\m -rf x'",
      "alias zz='r\\m -rf x'\nzz", "find . -exec ./{} ';'", "find . -exec sh -c '{}' ';'", "find . -exec '{}/x' ';'", "find . -exec env '{}' ';'"]) {
      expect({ command, read: readShellCommand(command).unread === null }).toEqual({ command, read: false });
    }
  });
});
