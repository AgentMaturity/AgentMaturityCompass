/** The editor of the person, file names with Tab, and pictures in the terminal chat. The editor is a small program of this test. */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { editWords } from "../src/setup/nativeChatEditor.js";
import { completeFileName, droppedPicture, picturesRefusal } from "../src/setup/nativeChatFiles.js";
import { attachMentionedFiles } from "../src/setup/nativeChatInput.js";
import { nativeInteractiveCompleter } from "../src/setup/nativeInteractiveCommands.js";
import { IMAGE_PNG_BASE64 } from "./fixtures/nativeAcpImageRuntime.js";

let root = "";
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-edit-"))); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** An editor that runs these lines; `file` is what it opens, and `seen` keeps what it was given. */
function editor(lines: string): NodeJS.ProcessEnv {
  const program = join(root, "ed.mjs");
  writeFileSync(program, `#!${process.execPath}\nimport fs from "node:fs";\nconst file = process.argv.at(-1);\nfs.writeFileSync(${JSON.stringify(join(root, "seen.json"))}, JSON.stringify({ argv: process.argv.slice(2), text: fs.readFileSync(file, "utf8"), mode: fs.statSync(file).mode & 0o777, folder: fs.statSync(file.replace(/[^/\\\\]+$/, "")).mode & 0o777, env: process.env }));\n${lines}\n`);
  chmodSync(program, 0o755);
  return { ...process.env, VISUAL: "", EDITOR: `${program} --wait`, AMC_VAULT_PASSPHRASE: "never-for-an-editor", OPENAI_API_KEY: "never-for-an-editor" };
}
const seen = (): { argv: string[]; text: string; mode: number; folder: number; env: Record<string, string> } => JSON.parse(readFileSync(join(root, "seen.json"), "utf8"));

test("the words go into the editor and come back as they were saved; the file is private and gone afterwards", async () => {
  const edited = await editWords("first", editor(`fs.appendFileSync(file, "second\\r\\nthird\\n\\n");`)), { argv, text, mode, folder, env } = seen();
  expect(edited).toEqual({ text: "first\nsecond\nthird" });
  expect({ first: argv[0], text }).toEqual({ first: "--wait", text: "first\n" });
  if (process.platform !== "win32") expect([mode, folder]).toEqual([0o600, 0o700]);
  expect(existsSync(argv[1]!)).toBe(false);
  expect(env.AMC_VAULT_PASSPHRASE).toBeUndefined();
  expect(env.OPENAI_API_KEY).toBeUndefined();
  expect(env.PATH).toBe(process.env.PATH);
});

test("a fault gives what was saved last, a missing editor and one that did not wait leave the words as they were, and all say so", async () => {
  expect(await editWords("mine", editor(`fs.writeFileSync(file, "half"); process.exit(3);`))).toEqual({ text: "half", problem: "The editor ended with a fault. These are the words that it saved last." });
  expect(await editWords("mine", editor(`process.exit(3);`))).toEqual({ text: null, problem: "The editor ended with a fault. Your words are still here." });
  expect(existsSync(seen().argv[1]!)).toBe(false);
  expect((await editWords("mine", { ...process.env, VISUAL: "no-such-editor-here", EDITOR: "" })).problem).toContain("could not start the editor no-such-editor-here. Your words are still here.");
  expect(await editWords("mine", editor(""))).toEqual({ text: null, problem: expect.stringContaining("EDITOR=\"code --wait\"") });
  expect(readdirSync(tmpdir()).filter(name => name.startsWith("amc-words-"))).toEqual([]);
});

test("Tab behind an @ offers one level of the folder, without closed files and without links that lead out", () => {
  mkdirSync(join(root, "src/deep"), { recursive: true }); mkdirSync(join(root, "node_modules")); mkdirSync(join(root, "outside")); mkdirSync(join(root, "work/.git"), { recursive: true });
  for (const name of ["src/app.ts", "src/api.ts", "src/deep/x.ts", "src/.env", "src/my notes.md", "README.md", "token.json", "outside/secret.txt", "src/bad\u0007name.md"]) writeFileSync(join(root, name), "x");
  symlinkSync(join(root, "outside"), join(root, "work/out"));
  const offered = (line: string, at = root) => completeFileName(at, line)[0];
  expect(completeFileName(root, "look at @src/ap")).toEqual([["@src/api.ts", "@src/app.ts"], "@src/ap"]);
  expect(offered("@src/")).toEqual(["@src/api.ts", "@src/app.ts", "@src/deep/", "@\"src/my notes.md\""]);
  expect(offered("@\"src/my")).toEqual(["@\"src/my notes.md\""]);
  expect(offered("@re")).toEqual(["@README.md"]);
  expect(offered("@")).toEqual(["@README.md", "@outside/", "@src/", "@work/"]);
  expect(offered("@", join(root, "work"))).toEqual([]);
  for (const closed of ["@src/.e", "@tok", "@node", "@../", "@/etc/", "@work/.g", "@none/", "a@b", "plain"]) expect(offered(closed), closed).toEqual([]);
  for (let at = 0; at < 60; at += 1) writeFileSync(join(root, `many-${String(at).padStart(2, "0")}`), "");
  expect(offered("@many")).toHaveLength(50);
  expect(nativeInteractiveCompleter("/compact @READ", [], root)).toEqual([["@README.md"], "@READ"]);
});

test("a name with blanks attaches, a folder gives its names, and a picture goes along as a picture", () => {
  mkdirSync(join(root, "src")); mkdirSync(join(root, "outside")); mkdirSync(join(root, "work"));
  writeFileSync(join(root, "src/my notes.md"), "of mine\n"); writeFileSync(join(root, "src/.env"), "A=1"); writeFileSync(join(root, "work/a.png"), Buffer.from(IMAGE_PNG_BASE64, "base64"));
  symlinkSync(join(root, "outside"), join(root, "work/out"));
  const notes = attachMentionedFiles(root, "read @\"src/my notes.md\" now");
  expect(notes.prompt).toContain("Attached file src/my notes.md:\n```\nof mine\n```");
  const folder = attachMentionedFiles(root, "what is in @src/ and @src");
  expect(folder.prompt).toContain("Attached file names in src/:\n```\nmy notes.md\n```");
  expect(folder.prompt).not.toContain("of mine");
  expect(folder.notes).toEqual(["Attached 1 name in @src/, not the words of the files.", "Not attached: @src is a folder. @src/ gives the AI the names in it."]);
  expect(attachMentionedFiles(join(root, "work"), "@out/ @../src/").notes).toEqual(["Not attached: @out/: AMC does not look into this folder.", "Not attached: @../src/: AMC does not look into this folder."]);
  expect(attachMentionedFiles(root, "see @work/a.png")).toEqual({ prompt: "see @work/a.png", notes: ["Attached the picture @work/a.png."], refused: [], pictures: [join(root, "work/a.png")], files: [join(root, "work/a.png")] });
  expect(attachMentionedFiles(join(root, "src"), "see @../work/a.png").pictures).toEqual([]);
});

test("a dropped picture is known by its path, also with blanks, and any other path stays a text", () => {
  const path = join(root, "my photo.png"); writeFileSync(path, Buffer.from(IMAGE_PNG_BASE64, "base64")); writeFileSync(join(root, "a.txt"), "x");
  for (const text of [`${path.replaceAll(" ", "\\ ")} `, `'${path}'`, `"${path}"`]) if (process.platform !== "win32") expect(droppedPicture(text), text).toEqual({ path, name: "my photo.png" });
  for (const text of ["my photo.png", join(root, "a.txt"), join(root, "gone.png"), `${path}\n${path}`, "see /tmp/a.png"]) expect(droppedPicture(text), text).toBeNull();
  symlinkSync(path, join(root, "link.png"));
  expect(droppedPicture(join(root, "link.png"))).toBeNull();
});

test("AMC says before anything is sent when a picture cannot go along", () => {
  const good = join(root, "good.png"), bad = join(root, "bad.png");
  writeFileSync(good, Buffer.from(IMAGE_PNG_BASE64, "base64")); writeFileSync(bad, "no picture");
  expect(picturesRefusal([], false, "anthropic")).toBeNull();
  expect(picturesRefusal([good], true, "anthropic")).toBeNull();
  expect(picturesRefusal([good], false, "anthropic")).toContain("This AI cannot look at pictures. Nothing was sent.");
  expect(picturesRefusal([good, bad], true, "anthropic")).toContain("AMC cannot use one of these pictures. It takes PNG, JPEG, GIF and WebP up to");
  expect(picturesRefusal(Array.from({ length: 20 }, () => good), true, "anthropic")).toBeNull();
  expect(picturesRefusal(Array.from({ length: 21 }, () => good), true, "anthropic")).toContain("Up to 20 pictures");
  expect(statSync(good).isFile()).toBe(true);
});
