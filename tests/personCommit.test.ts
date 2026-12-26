import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxBackend } from "../src/sandbox/sandboxTypes.js";
import { COMMIT_PROBLEMS, claimsACheck, commitCommand, commitList, commitWords, makeCommit, NO_CLAIM, ownGitSettings } from "../src/toolhub/personCommit.js";

/**
 * A person commits chosen files. The made-up fence here holds nothing back, so these cases also run on a computer without
 * one, and hooks stay off by the call itself. The last case uses the real fence where there is one.
 */
let root: string, home: string;
const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: root, encoding: "utf8" });
const put = (name: string, text: string): void => writeFileSync(join(root, name), text);
const asked: { command: readonly string[]; writable: readonly string[] }[] = [];
const open: SandboxBackend = { kind: "seatbelt", available: () => ({ ok: true }), async run(command, cwd, policy) {
  asked.push({ command, writable: policy.writableRoots });
  const done = spawnSync(command[0]!, command.slice(1), { cwd, encoding: "utf8", env: { ...process.env, HOME: join(home, "fence") } });
  return { confined: true, backend: "seatbelt", failure: null, exitCode: done.status, timedOut: false, stdout: done.stdout, stderr: done.stderr, writableRoots: policy.writableRoots };
} };
const list = (wanted = {}) => commitList(root, { backend: open, ...wanted });
async function commit(paths: readonly string[], words = commitWords("Change things\n\nMore of it.")): Promise<string | null> {
  const now = await list();
  return makeCommit(root, now, { files: paths.map((path) => ({ path, mark: now.files.find((file) => file.path === path)?.mark ?? "" })), words }, { backend: open });
}
const person = (text: string): void => writeFileSync(join(home, ".gitconfig"), text);

beforeEach(() => {
  [root, home] = ["work", "home"].map((name) => realpathSync(mkdtempSync(join(tmpdir(), `amc-commit-${name}-`)))) as [string, string];
  vi.stubEnv("HOME", home); vi.stubEnv("XDG_CONFIG_HOME", undefined);
  person("[user]\n\tname = Meera Shah\n\temail = meera@example.test\n");
  git("init", "-q", ".");
  put("a.txt", "a\n"); put("b.txt", "b\n"); put("gone.txt", "x\n");
  git("add", "."); git("commit", "-qm", "first");
});
afterEach(() => { vi.unstubAllEnvs(); asked.length = 0; for (const dir of [root, home]) rmSync(dir, { recursive: true, force: true }); });

describe("a commit of chosen files", () => {
  it("holds a changed, a removed and a new file and nothing else, and what was added before stays added", async () => {
    put("a.txt", "A\n"); put("b.txt", "B\n"); rmSync(join(root, "gone.txt")); put("new one.txt", "n\n"); put("later.txt", "l\n"); git("add", "later.txt");
    const number = await commit(["a.txt", "gone.txt", "new one.txt"]);
    expect(number).toBe(git("rev-parse", "HEAD").trim());
    expect(git("show", "--name-status", "--format=%an <%ae>|%cn|%B", "HEAD").trim().split("\n").filter(Boolean)).toEqual(["Meera Shah <meera@example.test>|Meera Shah|Change things", "More of it.", "M\ta.txt", "D\tgone.txt", "A\tnew one.txt"]);
    expect(git("status", "--porcelain").trim().split("\n")).toEqual(["M b.txt", "A  later.txt"].map((line) => line === "M b.txt" ? "M b.txt" : line));
    expect(asked.every(({ writable }) => writable.length === 0 || writable.join() === root)).toBe(true);
  });

  it("works in a folder without a commit, and takes the name of the folder before the person's own", async () => {
    rmSync(join(root, ".git"), { recursive: true }); execFileSync("git", ["init", "-q", "."], { cwd: root });
    git("config", "user.name", "Clinic"); git("config", "user.email", "clinic@example.test");
    expect((await list()).who).toEqual({ name: "Clinic", address: "clinic@example.test" });
    await commit(["a.txt"]);
    expect(git("log", "--format=%an %s").trim()).toBe("Clinic Change things");
  });

  it("starts no check of the project, and says that there is one", async () => {
    expect((await list()).hooks).toBe(false);
    for (const [place, setting] of [[".git/hooks", null], [".own/hooks", ".own/hooks"]] as const) {
      mkdirSync(join(root, place), { recursive: true });
      put(`${place}/pre-commit`, `#!/bin/sh\ntouch ${join(home, "ran")}\nexit 1\n`); chmodSync(join(root, place, "pre-commit"), 0o755);
      if (setting) git("config", "core.hooksPath", setting);
      put("a.txt", `${place}\n`);
      expect((await list()).hooks).toBe(true);
      await commit(["a.txt"]);
      rmSync(join(root, place, "pre-commit"));
    }
    expect(existsSync(join(home, "ran"))).toBe(false);
  });

  it("refuses a file that changed since, one that usually holds keys, and one that is not open", async () => {
    put("a.txt", "A\n"); put(".env", "KEY=1\n");
    const old = await list();
    expect(old.files.find(({ path }) => path === ".env")).toMatchObject({ closed: true });
    const words = commitWords("x"), with_ = (path: string, mark = old.files.find((file) => file.path === path)?.mark ?? "") => ({ files: [{ path, mark }], words });
    await expect(makeCommit(root, old, with_(".env"), { backend: open })).rejects.toThrow(".env: This file usually holds keys. Take it out of the list. No commit was made.");
    put("a.txt", "other\n");
    await expect(makeCommit(root, await list(), with_("a.txt"), { backend: open })).rejects.toThrow("a.txt changed while you were reading.");
    await expect(makeCommit(root, old, with_("b.txt"), { backend: open })).rejects.toThrow("b.txt changed while you were reading.");
    await expect(makeCommit(root, old, { files: [], words }, { backend: open })).rejects.toThrow("Choose at least one file.");
    expect(git("rev-list", "--count", "HEAD").trim()).toBe("1");
  });

  it("leaves everything as it was when Git refuses, and passes on none of Git's words", async () => {
    put("new.txt", "n\n");
    writeFileSync(join(root, ".git", "HEAD.lock"), "");
    const before = git("status", "--porcelain");
    const error = await commit(["new.txt"]).catch((one: Error) => one.message);
    expect(error).toBe("Git did not make the commit. Copy the command and run it in your terminal to see why. No commit was made.");
    expect(git("status", "--porcelain")).toBe(before);
  });
});

describe("what stands in the way", () => {
  it("no name, a key of the person, a merge and a folder below the Git folder are said before anything happens", async () => {
    const problem = async () => (await list()).problem;
    expect(await problem()).toBeNull();
    person("[user]\n\tname = Meera Shah\n\temail = m@example.test\n[commit]\n\tgpgsign\n");
    expect(await problem(), "only in the person's own settings").toBe("SIGNS");
    git("config", "commit.gpgsign", "false");
    expect(await problem(), "the folder decides otherwise").toBeNull();
    git("config", "commit.gpgsign", "yes"); person("[user]\n\tname = Meera Shah\n\temail = m@example.test\n");
    expect(await problem(), "only in the folder").toBe("SIGNS");
    git("config", "--unset", "commit.gpgsign"); person("");
    expect(await problem()).toBe("NO_NAME");
    put(".git/MERGE_HEAD", "x"); expect(await problem()).toBe("BUSY"); rmSync(join(root, ".git", "MERGE_HEAD"));
    mkdirSync(join(root, "below")); put("below/c.txt", "c\n");
    const below = await commitList(join(root, "below"), { backend: open });
    expect(below.problem).toBe("ABOVE");
    await expect(makeCommit(join(root, "below"), below, { files: below.files, words: ["x"] }, { backend: open })).rejects.toThrow(COMMIT_PROBLEMS.ABOVE);
  });

  it("the call outside the fence reads an included file, and no program or setting that lies in the folder", async () => {
    writeFileSync(join(home, "more"), "[user]\n\temail = more@example.test\n"); person("[user]\n\tname = Meera\n[include]\n\tpath = more\n");
    mkdirSync(join(root, "bin")); put("bin/git", `#!/bin/sh\ntouch ${join(home, "ran")}\n`); chmodSync(join(root, "bin/git"), 0o755);
    const values = await ownGitSettings(root, { ...process.env, PATH: `${join(root, "bin")}:.:${process.env.PATH}`, GIT_CONFIG_GLOBAL: join(root, "a.txt"), GIT_DIR: root });
    expect([...values]).toEqual([["user.name", "Meera"], ["user.email", "more@example.test"]]);
    expect(existsSync(join(home, "ran"))).toBe(false);
  });
});

describe("the words", () => {
  it("end with the line of the person and the number of the chat, in one paragraph", () => {
    expect(commitWords(" First \r\n\r\nrest\u0007\n", { line: "Co-authored-by: Claude", record: "s-1" })).toEqual(["First", "rest", "Co-authored-by: Claude\nAMC-Record: s-1"]);
    expect(commitWords("First")).toEqual(["First"]);
    expect(() => commitWords(" \n")).toThrow("Write what you changed.");
  });

  it("the standing line may not claim that a person checked the change", () => {
    for (const line of ["Reviewed-by: Sam", "checked by Sam", "APPROVED BY me", "Tested-By: x", "Signed-off-by: Sam", "signed off by Sam", "Re\u200bviewed-by: Sam"]) {
      expect(claimsACheck(line), line).toBe(true);
      expect(() => commitWords("First", { line })).toThrow(NO_CLAIM);
    }
    expect(claimsACheck("An AI helped with this change.")).toBe(false);
  });

  it("the command to copy says the same, with every word quoted", () => {
    expect(commitCommand({ files: [{ path: "it's new.txt", kind: "new" }, { path: "-a.txt", kind: "changed" }], words: ["Don't $(run)", "x"] }))
      .toBe("git --literal-pathspecs add --intent-to-add -- 'it'\\''s new.txt' && git --literal-pathspecs commit -m 'Don'\\''t $(run)' -m x -- 'it'\\''s new.txt' '-a.txt'");
  });
});

it.runIf(process.platform === "darwin")("works inside the real fence", async () => {
  put("a.txt", "A\n"); put("n.txt", "n\n");
  const now = await commitList(root), files = now.files.filter(({ path }) => ["a.txt", "n.txt"].includes(path));
  expect(files).toHaveLength(2);
  const number = await makeCommit(root, now, { files, words: ["In the fence"] });
  expect(git("log", "-1", "--format=%H %an %s").trim()).toBe(`${number} Meera Shah In the fence`);
}, 60_000);
