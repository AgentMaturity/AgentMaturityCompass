import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxBackend, SandboxOutcome } from "../src/sandbox/sandboxTypes.js";
import { gitIn, NO_FENCE, NO_GIT } from "../src/toolhub/fencedGit.js";
import { openGitChanges } from "../src/toolhub/gitChanges.js";
import { diff } from "../src/setup/chat-commands/diff.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";

/**
 * AMC reads the open changes of a Git folder. The folder may hold what an agent left in it, so every call stands inside the
 * fence, and hooks and the file monitor stay off. A made-up fence that holds nothing back shows that they stay off by the
 * call itself. It also lets these cases run on a computer without a fence.
 */
let root: string;
const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: root, encoding: "utf8" });
const put = (name: string, text: string): void => writeFileSync(join(root, name), text);
const asked: { command: readonly string[]; writable: readonly string[]; network: unknown }[] = [];
const open = (over: Partial<SandboxOutcome> = {}): SandboxBackend => ({ kind: "seatbelt", available: () => ({ ok: true }),
  async run(command, cwd, policy) {
    asked.push({ command, writable: policy.writableRoots, network: policy.network });
    const done = spawnSync(command[0]!, command.slice(1), { cwd, encoding: "utf8" });
    return { confined: true, backend: "seatbelt", failure: null, exitCode: done.status, timedOut: false, stdout: done.stdout, stderr: done.stderr, writableRoots: policy.writableRoots, ...over };
  } });
const none: SandboxBackend = { ...open(), available: () => ({ ok: false, reason: "none here" }) };
const list = (wanted = {}) => openGitChanges(root, { backend: open(), ...wanted });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-git-")));
  git("init", "-q", ".");
  put("a.txt", "a\nb\n"); put("gone.txt", "x\n"); put("app.env", "KEY=one\n");
  git("add", "."); git("commit", "-qm", "first");
});
afterEach(() => { asked.length = 0; rmSync(root, { recursive: true, force: true }); });

describe("the open changes of a Git folder", () => {
  it("finds changed, removed and new files, and names a closed file without its text", async () => {
    put("a.txt", "a\nc\n"); rmSync(join(root, "gone.txt")); put("app.env", "KEY=two\n"); put("new one.txt", `token ghp_${"a1B2".repeat(9)}\n`);
    symlinkSync("a.txt", join(root, "link")); mkdirSync(join(root, ".amc")); put(".amc/own", "x\n");
    const { files, more } = await list();
    expect(more).toBe(false);
    expect(files).toEqual([
      expect.objectContaining({ path: "a.txt", kind: "changed", added: 1, removed: 1, text: "@@ -1,2 +1,2 @@\n a\n-b\n+c" }),
      expect.objectContaining({ path: "app.env", text: null, why: expect.stringContaining("only the name") }),
      expect.objectContaining({ path: "gone.txt", kind: "removed", removed: 1 }),
      expect.objectContaining({ path: "link", kind: "new", text: null, why: expect.stringContaining("a link") }),
      expect.objectContaining({ path: "new one.txt", kind: "new", added: 1, text: expect.stringContaining("+token [AMC_REDACTED:") })
    ]);
    expect(JSON.stringify(files)).not.toContain("KEY=");
    expect((await list({ path: "a.txt" })).files.map((file) => file.path)).toEqual(["a.txt"]);
    // A name is a name: `*` finds nothing here.
    expect((await list({ path: "*" })).files).toEqual([]);
  });

  it("works before the first commit, and says when there is nothing", async () => {
    expect((await list()).files).toEqual([]);
    rmSync(join(root, ".git"), { recursive: true });
    git("init", "-q", "."); git("add", "a.txt");
    expect((await list()).files.map((file) => [file.path, file.kind])).toEqual([["a.txt", "new"], ["app.env", "new"], ["gone.txt", "new"]]);
  });

  it("shows part of a long change and asks for each file alone when the whole is too long", async () => {
    put("a.txt", `${"line\n".repeat(20)}`); put("gone.txt", "y\n");
    const cut: SandboxBackend = { ...open(), async run(command, cwd, policy) {
      const whole = await open().run(command, cwd, policy);
      return command.includes("--raw") || command.at(-2) === "--" || !command.includes("--relative") ? whole : { ...whole, stdout: whole.stdout.slice(0, 80), droppedBytes: 9 };
    } };
    const { files } = await openGitChanges(root, { backend: cut, lines: 5 });
    expect(files[0]).toMatchObject({ path: "a.txt", added: 20, removed: 2, cut: true });
    expect(files[0]!.text!.split("\n")).toHaveLength(5);
    expect(files[1]).toMatchObject({ path: "gone.txt", text: "@@ -1 +1 @@\n-x\n+y" });
  });

  it("starts no hook and no file monitor that somebody left in the folder", async () => {
    const mark = join(root, "ran"), script = join(root, ".git", "planted");
    writeFileSync(script, `#!/bin/sh\necho x >> '${mark}'\n`); chmodSync(script, 0o755);
    mkdirSync(join(root, ".git", "hooks"), { recursive: true });
    writeFileSync(join(root, ".git", "hooks", "post-index-change"), `#!/bin/sh\necho x >> '${mark}'\n`); chmodSync(join(root, ".git", "hooks", "post-index-change"), 0o755);
    git("config", "core.fsmonitor", script); git("config", "diff.external", script);
    put("a.txt", "a\nc\n");
    // The plant works: without the switches Git starts it.
    execFileSync("git", ["status"], { cwd: root }); expect(existsSync(mark)).toBe(true); rmSync(mark);
    expect((await list()).files.map((file) => file.path)).toEqual(["a.txt"]);
    expect(existsSync(mark)).toBe(false);
    expect(asked.every((one) => one.writable.length === 0 && one.network === "deny")).toBe(true);
    await (await gitIn(root, { write: true, backend: open() }))("rev-parse", "HEAD");
    expect(asked.at(-1)!.writable).toEqual([root]);
  });

  it("says in plain words why there is nothing to show, and never what Git printed", async () => {
    await expect(openGitChanges(root, { backend: none })).rejects.toThrow(NO_FENCE);
    await expect(openGitChanges(root, { backend: open({ failure: { kind: "runner-failure", reason: "private words" } }) })).rejects.toThrow("AMC could not start Git inside its fence. Nothing was changed.");
    await expect(openGitChanges(root, { backend: open({ timedOut: true }) })).rejects.toThrow("Git took too long");
    rmSync(join(root, ".git"), { recursive: true });
    await expect(list()).rejects.toThrow(NO_GIT);
  });

  it("answers /diff git inside the real fence of this computer, or says that there is none", async () => {
    put("a.txt", "a\nc\n");
    const said: string[] = [], view = { workspace: root, sessionId: null, say: (line: string) => { said.push(line); }, log: (line: string) => { said.push(line); } } as unknown as ChatCommandView;
    const fence = await gitIn(root).then((run) => run("rev-parse", "HEAD")).then(() => true, () => false);
    if (!fence) { await expect(diff.run("git", view)).rejects.toThrow(NO_FENCE); return; }
    await diff.run("git", view);
    expect(said.join("\n")).toMatch(/Open changes of this Git folder.*1 file\n\na\.txt/);
    git("checkout", "-q", "a.txt"); said.length = 0;
    await diff.run("git", view);
    expect(said).toEqual(["Nothing is open in this Git folder. Every change is in a commit."]);
  }, 60_000);
});
vi.setConfig({ testTimeout: 60_000 });

it("lists public project changes and omits AMC state and sealed project files", async () => {
  for (const dir of [".amc", "a4-projects/agent/private"]) mkdirSync(join(root, dir), { recursive: true });
  for (const file of [".amc/state", "a4-projects/agent/private/key", "a4-projects/agent/private/job", "a4-projects/agent/brief", ".amc-notes"]) put(file, "changed");
  expect((await list()).files.map(file => file.path).sort()).toEqual([".amc-notes", "a4-projects/agent/brief"]);
});

it("shows changes with every configured Git filter switched off", async () => {
  git("config", "filter.docs.clean", "cat");
  git("config", "filter.docs.smudge", "cat");
  git("config", "filter.media.required", "true");
  put("a.txt", "revised\n");
  const changes = await list();
  expect(changes.files.map(item => item.path)).toEqual(["a.txt"]);
  const calls = asked.slice(1);
  expect(calls.length).toBeGreaterThan(0);
  for (const { command } of calls) {
    for (const name of ["docs", "media"]) {
      for (const setting of ["clean=", "smudge=", "process=", "required=false"]) {
        const option = `filter.${name}.${setting}`;
        expect(command.filter(value => value === option)).toEqual([option]);
        expect(command[command.indexOf(option) - 1]).toBe("-c");
      }
    }
  }
});
