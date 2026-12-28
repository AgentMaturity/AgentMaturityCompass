import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { SandboxBackend } from "../src/sandbox/sandboxTypes.js";
import { rewindActor } from "../src/session/sessionRewindApply.js";
import { starterToolsText } from "../src/setup/startingRules.js";
import { copyTop } from "../src/toolhub/copyPlaces.js";
import { onlyInCopy, removeCopy, takeOver, workInCopy } from "../src/toolhub/copyResult.js";
import { makeCopy } from "../src/toolhub/folderCopy.js";
import { signToolsConfig, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import { copyRefusal, inCopy } from "../src/tools/chatCopy.js";
import { filesFolder, type FilesFolder } from "./helpers/chatWithFiles.js";

let folder: FilesFolder;
const name = "reports";
const top = (): string => copyTop(folder.workspace, name);
const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=t@example.test", ...args], { cwd, encoding: "utf8" });
/** A temporary Git project with the same backend interface as fencedGit.test.ts. */
const place = (before?: (args: readonly string[]) => void) => {
  const backend: SandboxBackend = { kind: "seatbelt", available: () => ({ ok: true }), async run(command, cwd, policy) {
    before?.(command);
    const done = spawnSync(command[0]!, command.slice(1), { cwd, encoding: "utf8" });
    return { confined: true, backend: "seatbelt", failure: null, exitCode: done.status, timedOut: false, stdout: done.stdout, stderr: done.stderr, writableRoots: policy.writableRoots };
  } };
  return { workspace: folder.workspace, name, backend };
};
const make = () => makeCopy(folder.workspace, rewindActor(), name, place());
beforeEach(() => {
  folder = filesFolder();
  const { workspace } = folder;
  writeFileSync(toolsConfigPath(workspace), starterToolsText({ hide: true }));
  signToolsConfig(workspace);
  git(workspace, "init", "-q");
  writeFileSync(join(workspace, "report"), "first\n");
  writeFileSync(join(workspace, ".gitignore"), "draft\n");
  git(workspace, "add", "report", ".gitignore");
  git(workspace, "commit", "-qm", "Report");
});
afterEach(() => folder.close());

test("a copy keeps the person's staged version while taking over the reviewed working file", async () => {
  await make();
  writeFileSync(join(top(), "report"), "staged\n");
  git(top(), "add", "report");
  writeFileSync(join(top(), "report"), "reviewed\n");
  const { mark } = await workInCopy(place());
  await expect(takeOver(place(), mark, undefined, async () => true)).resolves.toMatchObject({ files: 1 });
  expect(readFileSync(join(folder.workspace, "report"), "utf8")).toBe("reviewed\n");
  expect(git(top(), "show", ":report")).toBe("staged\n");
  expect((await workInCopy(place())).files).toEqual([]);
});

test("an editor saving during takeover needs another review", async () => {
  await make();
  writeFileSync(join(top(), "report"), "reviewed\n");
  const { mark } = await workInCopy(place());
  const saving = place(args => { if (args.includes("add")) writeFileSync(join(top(), "report"), "later\n"); });
  await expect(takeOver(saving, mark, undefined, async () => true)).rejects.toThrow("copy changed");
  expect(readFileSync(join(folder.workspace, "report"), "utf8")).toBe("first\n");
});

test("a link stays in the list of changes, and the taking over names it", async () => {
  await make();
  symlinkSync("report", join(top(), "shortcut"));
  const { files, mark } = await workInCopy(place());
  expect(files).toEqual([{ path: "shortcut", kind: "new" }]);
  await expect(takeOver(place(), mark, undefined, async () => true)).rejects.toThrow("shortcut: This is a link");
});

test("regulated work stays in the folder", async () => {
  mkdirSync(join(folder.workspace, "amc-control-plans", "regulated-starter"), { recursive: true });
  await expect(make()).rejects.toThrow("strict rules");
  expect(existsSync(top())).toBe(false);
});

test("a chat uses files in its copy and keeps uncommitted drafts there", async () => {
  await make();
  const args = inCopy(name, "fs.read", { path: "report" })!.arguments;
  expect(copyRefusal(folder.workspace, name, "fs.read", args)).toBeNull();
  for (const tool of ["bash", "delegate", "tool_search"]) expect(copyRefusal(folder.workspace, name, tool, {})).toContain("not one of its tools");
  writeFileSync(join(top(), "draft"), "later");
  expect((await onlyInCopy(place())).leftOut).toEqual(["draft"]);
  await expect(removeCopy(place(), undefined, async () => true)).rejects.toThrow("Git leaves them out");
  expect(existsSync(top())).toBe(true);
});

test("a new working file can be taken over again after another edit", async () => {
  await make();
  for (const words of ["first", "second"]) {
    writeFileSync(join(top(), "notes"), words);
    const { mark, files } = await workInCopy(place());
    expect(files).toEqual([{ path: "notes", kind: words === "first" ? "new" : "changed" }]);
    await expect(takeOver(place(), mark, undefined, async () => true)).resolves.toMatchObject({ files: 1 });
    expect(readFileSync(join(folder.workspace, "notes"), "utf8")).toBe(words);
    expect((await workInCopy(place())).files).toEqual([]);
  }
});

test("a cancelled transfer leaves the folder alone and the next review reflects later edits", async () => {
  await make();
  const file = join(top(), "report");
  writeFileSync(file, "second\n");
  const { mark } = await workInCopy(place());
  await expect(takeOver(place(), mark, undefined, async () => false)).resolves.toBeNull();
  await expect(takeOver(place(), mark, undefined, async () => {
    writeFileSync(file, "third\n");
    return true;
  })).rejects.toThrow("copy changed");
  expect(readFileSync(join(folder.workspace, "report"), "utf8")).toBe("first\n");
  expect(readFileSync(file, "utf8")).toBe("third\n");
});

test("removal keeps a separately staged draft in the copy", async () => {
  await make();
  writeFileSync(join(top(), "report"), "staged\n");
  git(top(), "add", "report");
  writeFileSync(join(top(), "report"), "reviewed\n");
  const { mark } = await workInCopy(place());
  await takeOver(place(), mark, undefined, async () => true);
  expect((await onlyInCopy(place())).open).toContain("report");
  await expect(removeCopy(place(), undefined, async () => true)).rejects.toThrow("report");
  expect(git(top(), "show", ":report")).toBe("staged\n");
});

test("removal names a folder that Git leaves out once", async () => {
  await make();
  mkdirSync(join(top(), "draft"));
  writeFileSync(join(top(), "draft", "one"), "1");
  writeFileSync(join(top(), "draft", "two"), "2");
  expect((await onlyInCopy(place())).leftOut).toEqual(["draft/"]);
});

test("removal checks the folder again after confirmation", async () => {
  await make();
  writeFileSync(join(top(), "report"), "reviewed\n");
  const { mark } = await workInCopy(place());
  await takeOver(place(), mark, undefined, async () => true);
  await expect(removeCopy(place(), undefined, async () => {
    writeFileSync(join(folder.workspace, "report"), "other\n");
    return true;
  })).rejects.toThrow("changed");
  expect(readFileSync(join(top(), "report"), "utf8")).toBe("reviewed\n");
});

test("removal counts the executable bit when listing later changes", async () => {
  await make();
  writeFileSync(join(top(), "run"), "run\n", { mode: 0o755 });
  await takeOver(place(), (await workInCopy(place())).mark, undefined, async () => true);
  chmodSync(join(folder.workspace, "run"), 0o644);
  expect((await onlyInCopy(place())).since).toEqual(["run"]);
});
