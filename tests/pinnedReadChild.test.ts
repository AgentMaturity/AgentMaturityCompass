import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readPinnedFile, readPinnedPresentation, runPinnedSearch } from "../src/toolhub/toolhubExecutors/pinnedRead.js";

/** HP-36: the parent side of the ToolHub pinned child, each call through a real child process (run from source). */
let root: { path: string; dev: string; ino: string };

beforeEach(() => {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-pinned-child-")));
  const stat = lstatSync(path, { bigint: true });
  root = { path, dev: String(stat.dev), ino: String(stat.ino) };
});
afterEach(() => { rmSync(root.path, { recursive: true, force: true }); });

describe.skipIf(process.platform === "win32")("the pinned child, from the parent", () => {
  it("reads a file up to its bound, returns null for a missing file, and refuses a larger file without reading it", () => {
    writeFileSync(join(root.path, "a.txt"), "hello");
    expect(readPinnedFile(root, join(root.path, "a.txt"), 5)?.toString()).toBe("hello");
    expect(readPinnedFile(root, join(root.path, "missing.txt"), 5)).toBeNull();
    expect(() => readPinnedFile(root, join(root.path, "a.txt"), 4)).toThrow(expect.objectContaining({
      code: "ERR_AMC_FILE_TOO_LARGE", message: "the file is larger than 4 bytes; a confined write or edit does not read it (ERR_AMC_FILE_TOO_LARGE)"
    }));
  });

  it("presents a file as fs.read does, and passes the presentation's refusals back typed", () => {
    mkdirSync(join(root.path, "sub"));
    writeFileSync(join(root.path, "sub", "a.txt"), "one\ntwo\n");
    const shown = readPinnedPresentation(root, join(root.path, "sub", "a.txt"), { path: "sub/a.txt", maxBytes: 100, range: { offset: 2, limit: 1 } });
    expect(shown.output).toContain("     2\ttwo");
    expect(shown.bytes).toBe(8);
    expect(() => readPinnedPresentation(root, join(root.path, "sub", "a.txt"), { path: "sub/a.txt", maxBytes: 100, range: { offset: 50, limit: 1 } }))
      .toThrow(expect.objectContaining({ code: "ERR_AMC_READ_PAST_END", message: "offset 50 is past the end of the file (2 lines)" }));
    writeFileSync(join(root.path, "bin.dat"), Buffer.from([0x61, 0, 0x62]));
    expect(() => readPinnedPresentation(root, join(root.path, "bin.dat"), { path: "bin.dat", maxBytes: 100, range: { offset: 1, limit: 1 } }))
      .toThrow(expect.objectContaining({ code: "ERR_AMC_READ_NOT_TEXT" }));
    expect(() => readPinnedPresentation(root, join(root.path, "gone.txt"), { path: "gone.txt", maxBytes: 100, range: null }))
      .toThrow(expect.objectContaining({ code: "ENOENT", message: "\"gone.txt\" does not exist" }));
  });

  it("runs a confined search inside the held folder and answers with its JSON result", () => {
    const workspace = root.path;
    mkdirSync(join(workspace, "attempt"));
    writeFileSync(join(workspace, "attempt", "a.ts"), "NEEDLE\n");
    const stat = lstatSync(join(workspace, "attempt"), { bigint: true });
    const held = { path: join(workspace, "attempt"), dev: String(stat.dev), ino: String(stat.ino) };
    const job = { kind: "glob", root: held, workspace, args: { pattern: "**/*.ts", path: "attempt", includeIgnored: false, sortBy: "name", timeoutMs: 5_000, maxResults: 10 } };
    expect(JSON.parse(runPinnedSearch(held, job, 1_000, 20_000).toString("utf8"))).toEqual({ ok: true, output: "attempt/a.ts" });
  });
});
