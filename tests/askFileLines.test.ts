import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachMentionedFiles } from "../src/setup/nativeChatInput.js";
import { askFolder } from "./helpers/askFolder.js";

describe("some lines of a file go along with a question", () => {
  let folder = "";
  beforeEach(() => {
    folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-lines-")));
    mkdirSync(join(folder, "src"));
    writeFileSync(join(folder, "src", "app.ts"), "one\ntwo\nthree\nfour\n");
    writeFileSync(join(folder, ".env"), "SECRET=1\nTOKEN=2\n");
    writeFileSync(join(folder, "blob.bin"), Buffer.from("a\n\0\nb"));
  });
  afterEach(() => { rmSync(folder, { recursive: true, force: true }); });
  const file = (...names: string[]) => attachMentionedFiles(folder, "why?", names);

  it("takes only these lines and says which", () => {
    expect(file("src/app.ts:2-3")).toEqual({ prompt: "why?\n\nAttached file src/app.ts, lines 2 to 3:\n```\ntwo\nthree\n```", notes: ["Attached src/app.ts:2-3 (2 lines)."], refused: [], pictures: [], files: [join(folder, "src", "app.ts")] });
    expect(file("src/app.ts:4").prompt).toContain("Attached file src/app.ts, line 4:\n```\nfour\n```");
    expect(file("src/app.ts:3-900").prompt).toContain("lines 3 to 4:\n```\nthree\nfour\n```");
    expect(file("src/app.ts:1", "src/app.ts:3").prompt).toMatch(/one[^]*three/);
    expect(attachMentionedFiles(folder, "why @src/app.ts:2-3?").prompt).toContain("lines 2 to 3");
  });

  it("refuses lines that are not there, and says how many there are", () => {
    expect(file("src/app.ts:9-12").refused).toEqual(["Not attached: src/app.ts:9-12 (the file has only 4 lines)."]);
    for (const wrong of ["src/app.ts:3-2", "src/app.ts:0-2"]) expect(file(wrong).refused).toEqual([`Not attached: ${wrong} (write the first line before the last, for example src/app.ts:10-24).`]);
  });

  it("a file whose own name ends like that is never taken for lines of another one", () => {
    writeFileSync(join(folder, "notes"), "one\ntwo\nthree\n"); writeFileSync(join(folder, "notes:2-3"), "another\n");
    // Names with a colon never go along, because some disks open another file for them.
    expect(file("notes:2-3")).toMatchObject({ prompt: "why?", refused: [expect.stringContaining("may alias another name")] });
  });

  it("keeps every rule of a whole file", () => {
    expect(file(".env:1-1").refused).toEqual(["Not attached: .env:1-1: the file names an environment or credential file."]);
    expect(file("../outside.txt:1-2").refused).toEqual(["Not attached: ../outside.txt:1-2 (no such file in this folder)."]);
    writeFileSync(`${folder}-outside.txt`, "out\n");
    try { expect(file(`${folder}-outside.txt:1`).refused[0]).toContain("lies outside this folder"); } finally { rmSync(`${folder}-outside.txt`); }
    // The words of a refused file are never opened, so its length does not come out either.
    expect(file(".env:99").refused[0]).toContain("environment or credential file");
    symlinkSync("/etc/hosts", join(folder, "link.txt"));
    expect(file("link.txt:9999").refused[0]).toContain("lies outside this folder");
    expect(file("src:1").refused).toEqual(["Not attached: src:1 is a folder; name a file."]);
    expect(file("blob.bin:1").refused).toEqual(["Not attached: blob.bin:1 (it is not a text file)."]);
  });

  it("counts the size of the lines and not of the file", () => {
    writeFileSync(join(folder, "long.log"), `${"x".repeat(99)}\n`.repeat(5_000));
    expect(file("long.log").refused[0]).toContain("is too large (489 KB");
    expect(file("long.log:4000-4002").notes).toEqual(["Attached long.log:4000-4002 (3 lines)."]);
    expect(file("long.log:1-4000").refused[0]).toContain("is too large (391 KB");
  });
});

describe("amc ask --file with lines", () => {
  const here = askFolder();
  it("sends the question and these lines", async () => {
    writeFileSync(join(here.folder, "app.ts"), "one\ntwo\nthree\n");
    expect((await here.ask("What is this?", { file: ["app.ts:2"] })).code).toBe(0);
    expect(here.ai.sent[0]!.messages.map(message => message.content)).toContain("What is this?\n\nAttached file app.ts, line 2:\n```\ntwo\n```");
  }, 60_000);
});
