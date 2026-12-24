import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { CODE_SETTINGS } from "../src/settings/register/code.js";
import { openInEditor, start, type OpensIn } from "../src/toolhub/openInEditor.js";

/** The programs here are stand-ins that write down their arguments. No editor and no Finder of this computer opens. */
let root: string, bin: string, home: string;
const SAID = "said.txt";
function standIn(folder: string, name: string, then = ""): string {
  const place = join(folder, name);
  writeFileSync(place, `#!/bin/sh\nfor one in "$@"; do printf '%s\\n' "$one" >> '${join(home, SAID)}'; done\n/usr/bin/env > '${join(home, "env.txt")}'\n${then}`);
  chmodSync(place, 0o755);
  return place;
}
const said = (): string[] => { const place = join(home, SAID); if (!existsSync(place)) return []; const text = readFileSync(place, "utf8"); rmSync(place); return text.split("\n").slice(0, -1); };
/** `linux` looks in PATH alone, so no program that this computer has is found. */
const open = (path: string, opensIn: OpensIn, line?: number, more: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; run?: typeof start } = {}) =>
  openInEditor(root, { path, opensIn, line }, { env: { PATH: bin, HOME: home, ANTHROPIC_API_KEY: "secret" }, platform: "linux", ...more });

beforeEach(() => {
  [root, bin, home] = ["work", "bin", "home"].map((name) => realpathSync(mkdtempSync(join(tmpdir(), `amc-open-${name}-`)))) as [string, string, string];
  writeFileSync(join(root, "a.txt"), "a\n");
});
afterEach(() => { for (const dir of [root, bin, home]) rmSync(dir, { recursive: true, force: true }); });

test.skipIf(process.platform === "win32")("each editor gets the file and the line in its own way, and nothing of the secrets of AMC", async () => {
  const names = { code: "code", cursor: "cursor", zed: "zed", sublime: "subl", xcode: "xed", jetbrains: "webstorm" } as const, file = join(root, "a.txt");
  for (const name of Object.values(names)) standIn(bin, name, "exit 0\n");
  const goes = { code: ["-g", `${file}:7`], cursor: ["-g", `${file}:7`], zed: [`${file}:7`], sublime: [`${file}:7`], xcode: ["--line", "7", file], jetbrains: ["--line", "7", file] };
  for (const [editor, args] of Object.entries(goes)) {
    await open("a.txt", editor as OpensIn, 7);
    expect(said(), editor).toEqual(args);
  }
  expect(readFileSync(join(home, "env.txt"), "utf8")).not.toContain("secret");
  expect(Object.keys(CODE_SETTINGS["code.editor"].control.values)).toEqual(["folder", ...Object.keys(goes)]);
});

test.skipIf(process.platform === "win32")("a space, a quote, a leading dash and a command in a name stay one argument", async () => {
  standIn(bin, "code");
  for (const name of ["my notes.md", "it's.md", "-rf.md", "$(touch x);`id`.md"]) {
    writeFileSync(join(root, name), "x");
    await open(name, "code");
    expect(said()).toEqual(["-g", `${join(root, name)}:1`]);
  }
});

test("the folder is shown by the file manager, which never gets the file to open", async () => {
  const calls: (readonly [string, ...(readonly string[])])[] = [], run: typeof start = async (program, args) => { calls.push([program, ...args]); return !program.endsWith("explorer.exe"); };
  await open("a.txt", "folder", 1, { platform: "darwin", run });
  await open("a.txt", "folder", 1, { platform: "win32", run, env: { SystemRoot: "C:\\Windows" } });
  if (process.platform !== "win32") { standIn(bin, "xdg-open"); await open("a.txt", "folder", 1, { run }); }
  expect(calls[0]).toEqual(["/usr/bin/open", "-R", join(root, "a.txt")]);
  expect(calls[1]!.slice(1)).toEqual([`/select,${join(root, "a.txt")}`]);
  if (process.platform !== "win32") expect(calls[2]).toEqual([join(bin, "xdg-open"), root]);
});

test("a place outside, a link, a folder and AMC's own files are refused", async () => {
  writeFileSync(join(home, "out.txt"), "x"); symlinkSync(join(home, "out.txt"), join(root, "link.txt")); symlinkSync(home, join(root, "away")); mkdirSync(join(root, ".amc")); writeFileSync(join(root, ".amc", "vault"), "x");
  const run: typeof start = async () => { throw new Error("started"); };
  for (const path of ["../x", join(home, "out.txt"), "link.txt", "away/out.txt", ".amc/vault"]) await expect(open(path, "folder", 1, { run, platform: "darwin" }), path).rejects.toMatchObject({ code: "OUTSIDE", message: "This file is not in the folder of this chat." });
  for (const path of [".", "gone.txt"]) await expect(open(path, "folder", 1, { run, platform: "darwin" }), path).rejects.toMatchObject({ code: "OUTSIDE" });
});

test.skipIf(process.platform === "win32")("no program, a program that lies in the folder, a failure and another computer have their words", async () => {
  const none = "AMC did not find this program. Choose another one in Settings.";
  await expect(open("a.txt", "code")).rejects.toThrow(none);
  mkdirSync(join(root, "bin")); standIn(join(root, "bin"), "code"); symlinkSync(join(root, "bin", "code"), join(bin, "code"));
  await expect(open("a.txt", "code", 1, { env: { PATH: `${join(root, "bin")}:bin:${bin}`, HOME: home } })).rejects.toThrow(none);
  expect(said()).toEqual([]);
  standIn(bin, "zed", "exit 3\n");
  await expect(open("a.txt", "zed")).rejects.toMatchObject({ code: "FAILED" });
  await expect(open("a.txt", "zed", 1, { env: { PATH: bin, SSH_CONNECTION: "1" } })).rejects.toThrow("Your editor runs on the other computer. Copy the path.");
  await expect(open("a.txt", "folder")).rejects.toMatchObject({ code: "NO_PROGRAM" });
  expect(await start(join(bin, "nothing"), [], {})).toBe(false);
});

test.skipIf(process.platform === "win32")("an editor that stays open counts as opened", async () => {
  standIn(bin, "subl", "exec /bin/sleep 5\n");
  await expect(open("a.txt", "sublime")).resolves.toBeUndefined();
}, 20_000);
