import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { findFiles, folderFile, folderList, HOLDS_KEYS } from "../src/studio/folderFiles.js";
import { filesFolder, inOut, type FilesFolder } from "./helpers/chatWithFiles.js";

// The search runs in a worker, which is there only in the built program. tests/changesRouter.test.ts goes that way.
vi.mock("../src/tools/builtin/searchTools.js", async (original) => {
  const { scanGlob } = await import("../src/tools/builtin/grepWorker.js");
  return { ...await original<object>(), searchInWorker: async (input: Parameters<typeof scanGlob>[0]) => scanGlob(input) };
});

/** The files of a folder beside its chat: what the list holds, what stays closed, and that nothing leads out of the folder. */
let f: FilesFolder;
const none = new Set<string>(), put = (path: string, text: string | Buffer) => writeFileSync(join(f.workspace, path), text);
const names = (list: { entries: readonly { path: string }[] }) => list.entries.map(({ path }) => path);
beforeAll(() => {
  f = filesFolder();
  mkdirSync(join(f.workspace, "workspace", "build"));
  put(".gitignore", "workspace/build/\n");
  put("workspace/build/made.js", "x");
  put("workspace/output/Menu.md", `soup\ntoken = ${["ghp", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_")}\n`);
  put("workspace/output/my notes.md", "n");
  put("workspace/output/.env", "KEY=1");
  put("workspace/output/picture.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]));
  put("workspace/output/large.txt", "x".repeat(256 * 1024 + 1));
  put("root.txt", "r");
  symlinkSync(tmpdir(), join(f.workspace, "workspace", "away"));
  symlinkSync("/etc/hosts", join(f.workspace, "workspace", "output", "hosts.txt"));
}, 60_000);
afterAll(() => { f.close(); });

test("the list shows one folder, folders first, with a mark on what this chat changed", () => {
  const changed = new Set([inOut("Menu.md")]), top = folderList(f.workspace, "", false, changed);
  expect(top.entries.find(({ path }) => path === "workspace")).toMatchObject({ kind: "folder", changed: true });
  expect(names(top)).not.toContain(".amc");
  expect(top.left).toBeGreaterThan(0);
  const out = folderList(f.workspace, "workspace/output", false, changed);
  expect(out.in).toBe("workspace/output");
  expect(names(out)).toEqual([inOut("hosts.txt"), inOut("large.txt"), inOut("Menu.md"), inOut("my notes.md"), inOut("picture.png")]);
  expect(out.entries.map(({ kind, changed: mine }) => [kind, mine])).toEqual([["other", false], ["file", false], ["file", true], ["file", false], ["file", false]]);
  expect(names(folderList(f.workspace, "workspace", false, none))).not.toContain("workspace/build");
  const all = folderList(f.workspace, "workspace", true, none);
  expect(names(all).slice(0, 2)).toEqual(["workspace/build", "workspace/output"]);
  expect(names(folderList(f.workspace, "workspace/output", true, none))).toContain(inOut(".env"));
  expect(names(folderList(f.workspace, "", true, none)), "AMC's own folder is never in the list").not.toContain(".amc");
});

test("the search finds a file by words of its name, in any case, and leaves hidden files out until they are wanted", async () => {
  expect(names(await findFiles(f.workspace, "output MENU", false, none))).toEqual([inOut("Menu.md")]);
  expect(names(await findFiles(f.workspace, "made.js", false, none))).toEqual([]);
  expect(names(await findFiles(f.workspace, "made.js", true, none))).toEqual(["workspace/build/made.js"]);
  expect(names(await findFiles(f.workspace, ".env", false, none))).toEqual([]);
  const all = names(await findFiles(f.workspace, "", true, none));
  expect(all.filter((path) => !path.startsWith("workspace/") && !["root.txt", ".gitignore"].includes(path)), "no folder that only AMC uses, and no notice of the walk").toEqual([]);
  expect(names(await findFiles(f.workspace, "hosts", true, none)), "a link is no file of this folder").toEqual([]);
}, 30_000);

test("the text of a file, with keys hidden; without text it says why", () => {
  const menu = folderFile(f.workspace, inOut("Menu.md"));
  expect(menu.text).toMatch(/^soup\n/);
  expect(menu.text).not.toContain("ghp_");
  const why = (path: string) => { const { text, why: words } = folderFile(f.workspace, path); expect(text).toBeNull(); return words; };
  expect(why(inOut(".env"))).toBe(HOLDS_KEYS);
  expect(why(inOut("picture.png"))).toContain("holds no text");
  expect(why(inOut("large.txt"))).toBe("This file is too large to show here.");
  expect(why(".gitignore"), "the signed list of this folder lets the AI read only below workspace").toBe("The rules of this folder close this file.");
});

test("nothing leads out of the folder", () => {
  for (const path of ["..", "../x", "/etc/hosts", "workspace/away/x", inOut("hosts.txt"), ".amc/tools.yaml"]) expect(() => folderFile(f.workspace, path), path).toThrow("AMC does not follow links.");
  for (const folder of ["..", "/", "workspace/away", ".amc"]) expect(() => folderList(f.workspace, folder, true, none), folder).toThrow("AMC does not follow links.");
  expect(() => folderFile(f.workspace, "gone.txt")).toThrow("not there any more");
  expect(() => folderList(f.workspace, "root.txt", false, none)).toThrow("not there any more");
});
