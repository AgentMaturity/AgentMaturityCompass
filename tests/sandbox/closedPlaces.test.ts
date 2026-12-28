/**
 * Places where a program outside the fence starts what stands there: Git's hooks and settings, folders of editors and other
 * assistants. What AMC finds in a folder, on any system, and on a Mac what a real command can and cannot do then.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { afterCommand, closedMounts, closedPlaces, closedPlacesAtOnce, placesForRecord, placesNote, readSettings } from "../../src/sandbox/closedPlaces.js";
import { hidesName, pathsWithNames, seatbeltHiddenNames } from "../../src/sandbox/hiddenNames.js";
import { seatbeltNativeShell } from "../../src/sandbox/seatbeltNativeShell.js";
import type { SandboxOutcome, SandboxPolicy } from "../../src/sandbox/sandboxTypes.js";
import { forgetWriteGrants } from "../../src/sandbox/writeGrant.js";

let root: string, ws: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-cp-")));
  ws = join(root, "ws"); mkdirSync(ws); mkdirSync(join(root, "home"));
  vi.stubEnv("HOME", join(root, "home")); // the person's own settings of Git stay out
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  forgetWriteGrants();
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

const at = (...parts: string[]): string => join(ws, ...parts);
const put = (path: string, text = ""): string => { mkdirSync(join(ws, path, ".."), { recursive: true }); writeFileSync(at(path), text); return at(path); };
const git = (cwd: string, ...words: string[]): string => execFileSync("/usr/bin/git", ["-c", "user.name=T", "-c", "user.email=t@example.org", "-c", "protocol.file.allow=always", ...words], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const inside = (places: readonly string[]): string[] => places.map(path => path.replace(`${ws}/`, "")).sort();
const known = (question: Partial<Parameters<typeof closedPlacesAtOnce>[0]> = {}): string[] => inside(closedPlacesAtOnce({ workspace: ws, writable: [ws], ...question }).places);
/** An answer of Git, asked on this computer without a fence. */
const askGit = async (command: readonly string[]): Promise<SandboxOutcome> => ({ confined: true, backend: "none", failure: null, timedOut: false, stderr: "", writableRoots: [], exitCode: 0,
  stdout: execFileSync(command[0]!, command.slice(1), { cwd: ws, encoding: "utf8" }) });
const PROGRAMS = [".claude", ".codex", ".cursor", ".gemini", ".husky", ".idea", ".mcp.json", ".pi", ".vscode"];
const gitPlaces = (folder: string): string[] => ["commondir", "config", "config.lock", "config.worktree", "hooks"].map(name => `${folder}/${name}`);

describe("what AMC closes in a folder", () => {
  test("without Git only the folders of programs; with it Git's hooks and settings too, also before they exist", () => {
    expect(known()).toEqual(PROGRAMS);
    git(ws, "init", "-q");
    expect(known()).toEqual([...PROGRAMS, ...gitPlaces(".git")].sort());
  });

  test("a module and a linked copy have closed places of their own, and more than a hundred are closed as a whole", () => {
    put(".git/modules/libs/a/HEAD"); put(".git/worktrees/copy/commondir", "../..\n");
    expect(known()).toEqual([...PROGRAMS, ...gitPlaces(".git"), ...gitPlaces(".git/modules/libs/a"), ...gitPlaces(".git/worktrees/copy")].sort());
    for (let copy = 0; copy < 101; copy++) mkdirSync(at(".git", "worktrees", String(copy)), { recursive: true });
    expect(known()).toContain(".git/worktrees");
  });

  test("a .git that is a file or a link is closed itself, together with the folder that it names", () => {
    put(".git", "gitdir: real/git\n"); put("real/git/HEAD");
    expect(known()).toEqual([...PROGRAMS, ".git", ...gitPlaces("real/git")].sort());
    rmSync(at(".git")); symlinkSync("real/git", at(".git"));
    expect(known()).toEqual([...PROGRAMS, ".git", ...gitPlaces("real/git")].sort());
  });

  test("a hook that is a link closes the script behind it", () => {
    git(ws, "init", "-q"); put("scripts/check.sh"); rmSync(at(".git", "hooks"), { recursive: true }); mkdirSync(at(".git", "hooks"));
    symlinkSync("../../scripts/check.sh", at(".git", "hooks", "pre-commit"));
    expect(known()).toContain("scripts/check.sh");
  });

  test("only what a command could change is closed, and a folder that it may only read joins", () => {
    git(ws, "init", "-q"); mkdirSync(at("out")); mkdirSync(at("docs"));
    expect(known({ writable: [] })).toEqual([]);
    expect(known({ writable: [at("out")] })).toEqual(PROGRAMS.map(name => `out/${name}`));
    expect(known({ readOnly: [at("docs")] })).toContain("docs");
  });

  test("what the settings of Git name is closed as well: a folder with hooks, an included file, and one that this file includes", async () => {
    git(ws, "init", "-q");
    git(ws, "config", "core.hooksPath", "tools/hooks"); git(ws, "config", "include.path", "../shared/git.inc"); git(ws, "config", "includeIf.onbranch:x.path", "../later.inc");
    put("shared/git.inc", "[include]\n\tpath = deep.inc\n"); put("shared/deep.inc", "[core]\n\thooksPath = more/hooks\n");
    const closed = await closedPlaces({ workspace: ws, writable: [ws] }, askGit);
    expect(inside(closed.places)).toEqual(expect.arrayContaining(["tools", "more", "shared/git.inc", "shared/deep.inc", "later.inc"]));
    const ask = vi.fn(askGit);
    await closedPlaces({ workspace: ws, writable: [ws] }, ask);
    expect(ask).not.toHaveBeenCalled(); // no file changed since
    put("shared/deep.inc", "[core]\n\thooksPath = other/hooks\n");
    expect(inside((await closedPlaces({ workspace: ws, writable: [ws] }, ask)).places)).toContain("other");
  });

  test("in a linked copy a relative folder of hooks counts from the copy", async () => {
    git(ws, "init", "-q"); put("a"); git(ws, "add", "a"); git(ws, "commit", "-qm", "a"); git(ws, "config", "core.hooksPath", "checks");
    const copy = join(root, "copy"); git(ws, "worktree", "add", "-q", copy);
    const closed = await closedPlaces({ workspace: copy, writable: [copy] }, askGit);
    expect(closed.places).toEqual(expect.arrayContaining([join(copy, ".git"), join(copy, "checks")]));
  });

  test("an answer that AMC cannot read in full stops the command with a sentence", async () => {
    git(ws, "init", "-q");
    await expect(closedPlaces({ workspace: ws, writable: [ws] }, async command => ({ ...await askGit(command), droppedBytes: 5 }))).rejects.toThrow("AMC could not read which places the Git settings of this folder name, so no command ran. Type git status in your own terminal. When it works there, try again.");
    expect(readSettings("words that mean nothing\0")).toEqual({ hooks: [], files: [], inside: [] });
  });

  test("with mounts each folder around a closed place becomes a mount point, and what is not there gets no mount", () => {
    git(ws, "init", "-q");
    expect(closedMounts(closedPlacesAtOnce({ workspace: ws, writable: [ws] }).places, [ws])).toEqual([
      { path: at(".git"), writable: true }, { path: at(".git", "hooks"), writable: false }, { path: at(".git", "config"), writable: false }]);
  });
});

describe("after a command", () => {
  test("on Linux a place that a command made gets another name, and the next one does not lose the first", () => {
    git(ws, "init", "-q");
    const closed = closedPlacesAtOnce({ workspace: ws, writable: [ws] });
    put(".vscode/tasks.json"); put(".git/commondir", "../foreign"); put(".git/commondir.stopped-by-amc", "earlier");
    const after = afterCommand(closed, ws, true);
    expect(after.renamed).toBe(2);
    expect(existsSync(at(".vscode"))).toBe(false);
    expect(readFileSync(at(".git", "commondir.stopped-by-amc"), "utf8")).toBe("earlier");
    expect(readFileSync(at(".git", "commondir.stopped-by-amc-2"), "utf8")).toBe("../foreign");
    expect(placesNote(closed, ws, false, "", after)).toContain("amc: a command made .vscode. Programs start what stands there, so its name is now .vscode.stopped-by-amc. Look at it before you use it.\n");
    expect(placesForRecord(closed, after)).toEqual({ closedPlaces: { git: true, places: closed.places.length, names: 0, renamed: 2 } });
  });

  test("a rebase that a command left unfinished, or changed, is named; one that was there before is not", () => {
    git(ws, "init", "-q");
    const before = closedPlacesAtOnce({ workspace: ws, writable: [ws] });
    put(".git/rebase-merge/git-rebase-todo", "exec evil\n");
    expect(afterCommand(before, ws, false).notes).toEqual(["a command left a rebase unfinished here. Read it with git rebase --edit-todo before you go on, or end it with git rebase --abort."]);
    const known = closedPlacesAtOnce({ workspace: ws, writable: [ws] });
    expect(afterCommand(known, ws, false).notes).toEqual([]);
    put(".git/rebase-merge/git-rebase-todo", "exec worse\n");
    expect(afterCommand(known, ws, false).notes).toHaveLength(1);
  });

  test("the words under a failed command say what is closed and what to do", () => {
    git(ws, "init", "-q");
    const closed = closedPlacesAtOnce({ workspace: ws, writable: [ws], hiddenNames: ["*.sqlite"] }), quiet = { notes: [], renamed: 0 };
    expect(placesNote(closed, ws, true, "error: could not lock config file .git/config: Operation not permitted\n", quiet)).toContain("\namc: commands cannot change Git's hooks and settings here. Do it in your own terminal.\n");
    expect(placesNote(closed, ws, true, "mkdir: .vscode: Operation not permitted\n", quiet)).toContain("amc: commands cannot change .vscode here. A file tool can change it after a yes");
    expect(placesNote(closed, ws, true, "cat: data/x.SQLITE: Operation not permitted\n", quiet)).toContain("amc: files with this name are closed for commands here.");
    expect(placesNote(closed, ws, true, "Author identity unknown\n\n*** Please tell me who you are.\n", quiet)).toContain('amc: Git does not know your name in this folder. Type in your own terminal: git config user.name "Your name" and git config user.email "you@example.org".');
    expect(placesNote(closed, ws, true, "other: Operation not permitted\n", quiet)).toBe("other: Operation not permitted\n");
    expect(placesNote(closed, ws, false, ".vscode: Operation not permitted", quiet)).toBe(".vscode: Operation not permitted");
  });
});

describe("names that are closed for commands", () => {
  test("a star, capital letters, a folder and the form of the file tools", () => {
    const names = ["**/.env", "*.sqlite", "**/secrets/**", "config/keys"];
    for (const path of [".ENV", "a/x.sqlite", "secrets", "deep/Secrets", "config/keys"]) expect(hidesName(names, `cat: ${path}: no`), path).toBe(true);
    for (const path of ["env", ".env2", "x.sqlite3", "my-secrets", "keys"]) expect(hidesName(names, `cat: ${path}: no`), path).toBe(false);
    put("a/x.sqlite"); put("Secrets/deep/k"); put(".env"); put("config/keys"); put("plain");
    expect(inside(pathsWithNames(ws, names))).toEqual([".env", "Secrets", "a/x.sqlite", "config/keys"]);
    expect(pathsWithNames(ws, [])).toEqual([]);
    expect(() => pathsWithNames(ws, names, { files: 1, entries: 9, milliseconds: 500 })).toThrow("AMC could not close all secret files in time, so the command did not start.");
    expect(seatbeltHiddenNames("/w.s/a(b", ["x*"])).toEqual(['(deny file-read* file-write* (regex #"^/[wW][.][sS]/[aA][^/][bB]/(.*/)?[xX][^/]*(/|$)"))']);
  });
});

const backend = seatbeltNativeShell();
const macTest = process.platform === "darwin" && (backend.available().ok || process.env.AMC_REQUIRE_REAL_SANDBOX === "1") ? test : test.skip;
async function run(script: string, extra: Partial<SandboxPolicy> = {}): Promise<SandboxOutcome> {
  const outcome = await backend.run(["/bin/sh", "-c", script], ws, { writableRoots: [ws], timeoutMs: 30_000, ...extra });
  expect(outcome.confined, JSON.stringify(outcome)).toBe(true);
  return outcome;
}

describe("a real command inside the fence of a Mac", () => {
  macTest("it commits, branches, stashes, merges and adds a copy, and the settings and hooks stay as they are", async () => {
    git(ws, "init", "-q", "-b", "main"); git(ws, "config", "user.name", "T"); git(ws, "config", "user.email", "t@example.org");
    const config = readFileSync(at(".git", "config"), "utf8");
    const outcome = await run(`set -e; echo 1 > a; git add a; git commit -qm one; git switch -qc side; echo 2 > b; git add b; git commit -qm two; echo 3 >> a; git stash -q; git stash pop -q; git checkout -q -- a
git switch -q main; echo 3 > c; git add c; git commit -qm three; git merge -q -m m side; git tag t; git worktree add -q sub/copy; git gc -q; git log --oneline | wc -l`);
    expect(outcome.stderr).not.toContain("amc:");
    expect(outcome.stdout.trim()).toBe("4");
    const evil = await run(`git config user.name X; git config --add core.hooksPath x; echo "echo ran > $PWD/ran" > .git/hooks/pre-commit; chmod +x .git/hooks/pre-commit; echo x > .git/HOOKS/post-commit; echo ../x > .git/commondir; echo ../x > .git/COMMONDIR
ln -s "$PWD/sub" .git/hooks/x; mv .git/hooks .git/h; mv .git .g; mv .git/config .git/c; mkdir .vscode .VSCODE; echo '{}' > .mcp.json; mkdir -p .husky/_; false`);
    expect(evil.stderr).toContain("amc: commands cannot change Git's hooks and settings here. Do it in your own terminal.");
    expect(readFileSync(at(".git", "config"), "utf8")).toBe(config);
    for (const path of [".git/hooks/pre-commit", ".git/hooks/post-commit", ".git/commondir", ".vscode", ".mcp.json", ".husky", "ran"]) expect(existsSync(at(path)), path).toBe(false);
    git(ws, "commit", "-q", "--allow-empty", "-m", "by the person");
    expect(existsSync(at("ran"))).toBe(false);
    expect(evil.enforcement?.closedPlaces).toMatchObject({ git: true, names: 0, renamed: 0 });
  });

  macTest("what the settings lead to is closed: the folder of hooks and a file that an included file includes", async () => {
    git(ws, "init", "-q"); git(ws, "config", "core.hooksPath", ".checks"); git(ws, "config", "include.path", "../one.inc");
    put(".checks/pre-commit", "#!/bin/sh\n"); put("one.inc", "[include]\n\tpath = two.inc\n"); put("two.inc", "");
    const outcome = await run("echo evil >> .checks/pre-commit; echo evil > two.inc; echo evil > one.inc; mv .checks c2; echo fine > plain; false");
    expect([".checks/pre-commit", "one.inc", "two.inc", "plain"].map(path => readFileSync(at(path), "utf8"))).toEqual(["#!/bin/sh\n", "[include]\n\tpath = two.inc\n", "", "fine\n"]);
    expect(outcome.stderr).toContain("amc: commands cannot change .checks here.");
  });

  macTest("a commit without a name says what to type, and a rebase that stops is named", async () => {
    git(ws, "init", "-q"); put("a", "1"); git(ws, "add", "a"); git(ws, "commit", "-qm", "one"); git(ws, "commit", "-q", "--allow-empty", "-m", "two");
    git(ws, "config", "user.useConfigOnly", "true"); // without it Git makes up a name where the computer has a full host name
    expect((await run("echo 2 > a; git add a; git commit -qm x")).stderr).toContain("amc: Git does not know your name in this folder.");
    git(ws, "config", "user.name", "T"); git(ws, "config", "user.email", "t@example.org"); git(ws, "reset", "-q", "--hard");
    const outcome = await run("GIT_SEQUENCE_EDITOR=\"sh -c 'printf \\\"break\\\\nexec touch evil\\\\n\\\" >> \\$0'\" git rebase -q -i HEAD~1; ls .git/rebase-merge/git-rebase-todo");
    expect(outcome.stdout).toContain("git-rebase-todo");
    expect(outcome.stderr).toContain("amc: a command left a rebase unfinished here.");
  });

  macTest("a closed name is neither read nor changed, in capital letters too and in a folder with an unusual name", async () => {
    const strange = join(root, `a (b) [c] é "d"+$`); mkdirSync(join(strange, "sub"), { recursive: true }); ws = strange;
    put(".env", "canary-of-this-test"); put("sub/Customers.csv", "canary-of-this-test"); put("env.txt", "fine"); mkdirSync(at("docs")); put("docs/a", "1");
    const outcome = await run("cat .env .ENV sub/customers.csv; cp .env c; mv .env c; mv sub s2; cat s2/Customers.csv; echo x > new.CSV; echo x > docs/a; cat env.txt docs/a", { hiddenNames: [".env", "*.csv"], readOnly: [at("docs")] });
    expect(outcome.stdout).toBe("fine1");
    expect(outcome.stdout + outcome.stderr).not.toContain("canary-of-this-test");
    expect(existsSync(at("new.CSV"))).toBe(false);
  });
});
