/** On a Mac a command reads nothing in the home folder except its workspace, and nothing there that the signed rules close. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { buildSeatbeltShellProfile } from "../../src/sandbox/seatbeltNativeShell.js";

let home = "", workspace = "", privateTmp = "";
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-home-")));
  [workspace, privateTmp] = [join(home, "project"), join(home, "t")];
  for (const folder of [workspace, privateTmp, join(workspace, ".amc"), join(workspace, "secrets")]) mkdirSync(folder);
  for (const [file, text] of [["notes.txt", "outside"], ["project/.env", "closed"], ["project/secrets/a.txt", "closed"], ["project/.amc/tools.yaml", "closed"], ["project/README.md", "open"]] as const) {
    writeFileSync(join(home, file), text);
  }
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const profile = (): string => buildSeatbeltShellProfile({ workspace, writableRoots: [workspace], privateTmp, denied: [join(workspace, ".env"), join(workspace, "secrets")], proxyPort: null,
  homeReading: { closed: [home], open: [workspace] } });

test("the fence of a Mac holds no rule that opens a file for reading again", () => {
  // For reading a file, a rule for file-read-data counts before each one for file-read*, wherever it stands.
  expect(profile().split("\n").filter(line => /^\(allow (default|file-read-(data|xattr)|file-read\*)/.test(line)))
    .toEqual(["(allow default)", expect.stringContaining("com.apple.sandbox.pty")]);
});

test.skipIf(process.platform !== "darwin")("a command on a Mac reads its folder, and neither the closed files in it nor the rest of the home folder", () => {
  const file = join(home, "profile.sb");
  writeFileSync(file, profile());
  const read = (path: string): string => spawnSync("/usr/bin/sandbox-exec", ["-f", file, "/bin/cat", path], { cwd: workspace, encoding: "utf8" }).stdout;
  expect(read("README.md")).toBe("open");
  for (const path of [".env", "secrets/a.txt", ".amc/tools.yaml", "../notes.txt"]) expect(read(path), path).toBe("");
});
