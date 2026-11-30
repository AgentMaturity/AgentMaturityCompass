import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanGlob } from "../src/tools/builtin/grepWorker.js";
import { forMatching, globToRegExp, listDirectory, modifiedAt, readWorkspaceFile, refusedNotice, walkWorkspace } from "../src/tools/builtin/workspaceWalk.js";

/**
 * The bounded walk in-process (the search tools run it in a worker or the pinned child, which coverage does not see):
 * byte bounds before reading, links never followed, git-style ignore rules, and every refusal with its message.
 */
const asRoot = process.getuid?.() === 0;
let workspace: string;

function write(relative: string, content: string | Buffer): void {
  const full = join(workspace, relative);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

const walk = (limits: Partial<Parameters<typeof walkWorkspace>[1]> = {}): ReturnType<typeof walkWorkspace> =>
  walkWorkspace(workspace, { maxFiles: 1_000, maxFileBytes: 1_000_000, ...limits });

beforeEach(() => { workspace = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-walk-src-"))); });
afterEach(() => { rmSync(workspace, { recursive: true, force: true }); });

describe("readWorkspaceFile", () => {
  it("reads a whole regular file and says it is complete", () => {
    write("a.txt", "hello");
    const file = readWorkspaceFile(workspace, "a.txt", 100);
    expect(file?.bytes.toString()).toBe("hello");
    expect(file).toMatchObject({ size: 5, complete: true, links: 1 });
  });

  it("reads only the byte budget and never calls a capped prefix complete", () => {
    write("a.txt", "0123456789");
    const file = readWorkspaceFile(workspace, "a.txt", 4, 100);
    expect(file?.bytes.toString()).toBe("0123");
    expect(file).toMatchObject({ size: 10, complete: false });
  });

  it("reads nothing of a file over the per-file bound", () => {
    write("a.txt", "0123456789");
    expect(readWorkspaceFile(workspace, "a.txt", 100, 5)).toEqual({ bytes: Buffer.alloc(0), size: 10, complete: false, links: 1 });
  });

  it("refuses a path outside the workspace, a link, a folder and a missing file", () => {
    write("a.txt", "x");
    symlinkSync(join(workspace, "a.txt"), join(workspace, "link.txt"));
    mkdirSync(join(workspace, "dir"));
    for (const path of ["../outside.txt", "link.txt", "dir", "missing.txt"]) expect(readWorkspaceFile(workspace, path, 100), path).toBeNull();
  });
});

describe("walkWorkspace", () => {
  it("refuses a start outside the workspace and a start that is not a real folder", () => {
    write("file.ts", "x");
    expect(() => walk({ path: "../" })).toThrow("search path escapes the workspace: ../");
    expect(() => walk({ path: "file.ts" })).toThrow("search path must be a workspace directory: file.ts");
  });

  it("returns nothing for a start inside a pruned or ignored folder", () => {
    write("node_modules/pkg/index.ts", "x");
    write(".gitignore", "build/\n");
    write("build/out.ts", "x");
    expect(walk({ path: "node_modules/pkg" })).toEqual({ files: [], truncated: false });
    expect(walk({ path: "build" })).toEqual({ files: [], truncated: false });
    expect(walk({ path: "build", includeIgnored: true }).files).toEqual(["build/out.ts"]);
  });

  it("stops at the file cap and says it was truncated", () => {
    for (const name of ["a", "b", "c"]) write(`${name}.ts`, "x");
    const result = walk({ maxFiles: 2 });
    expect(result.files).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it("leaves out files over the per-file bound and links", () => {
    write("small.ts", "x");
    write("big.ts", "x".repeat(50));
    symlinkSync(join(workspace, "small.ts"), join(workspace, "link.ts"));
    expect(walk({ maxFileBytes: 10 }).files).toEqual(["small.ts"]);
  });

  it.skipIf(asRoot)("skips a folder it cannot list in the ordinary walk", () => {
    write("open/a.ts", "x");
    write("locked/b.ts", "x");
    chmodSync(join(workspace, "locked"), 0o000);
    try { expect(walk()).toEqual({ files: ["open/a.ts"], truncated: false }); }
    finally { chmodSync(join(workspace, "locked"), 0o700); }
  });

  it("refuses an ignore file over its byte bound", () => {
    write(".gitignore", "#".repeat(64_001));
    write("a.ts", "x");
    expect(() => walk()).toThrow("ignore file .gitignore exceeded 64000 bytes or changed during reading");
  });

  it("applies negation, anchoring, directory-only rules, escapes and trailing spaces", () => {
    write(".gitignore", [
      "# a comment", "", "*.log", "!keep.log", "/rooted.ts", "dir-only/", "\\#hash.ts", "spaced.ts   ", "escaped\\ ", "/",
      "nested/**/deep.ts", "**/any.ts", "q?.ts", "a\\"
    ].join("\n"));
    for (const path of ["x.log", "keep.log", "rooted.ts", "sub/rooted.ts", "dir-only/f.ts", "file-named/dir-only", "#hash.ts", "spaced.ts",
      "escaped ", "nested/a/b/deep.ts", "deep/any.ts", "qa.ts", "qab.ts", "plain.ts"]) write(path, "x");
    expect(walk().files.sort()).toEqual([".gitignore", "file-named/dir-only", "keep.log", "plain.ts", "qab.ts", "sub/rooted.ts"]);
  });

  it("matches bracket classes, negated classes, a leading bracket and an unterminated bracket literally", () => {
    write(".gitignore", ["[ab].ts", "[!x]y.ts", "[]]z.ts", "[c", "w[^0-9].ts", "e[\\]].ts"].join("\n"));
    for (const path of ["a.ts", "c.ts", "ky.ts", "xy.ts", "]z.ts", "[c", "wq.ts", "w1.ts", "e].ts"]) write(path, "x");
    expect(walk().files.sort()).toEqual([".gitignore", "c.ts", "w1.ts", "xy.ts"]);
  });

  it("refuses POSIX named character classes in an ignore rule", () => {
    write(".gitignore", "[[:alpha:]].ts\n");
    expect(() => walk()).toThrow("unsupported POSIX named character classes in ignore rules");
  });

  it("applies a nested ignore file only below its folder", () => {
    write("sub/.ignore", "local.ts\n");
    write("sub/local.ts", "x");
    write("local.ts", "x");
    expect(walk().files.sort()).toEqual(["local.ts", "sub/.ignore"]);
  });
});

describe("globToRegExp and forMatching", () => {
  it("matches * within a segment, ** across segments, ? as one character, and metacharacters literally", () => {
    expect(globToRegExp("**/*.ts").test("a/b/c.ts")).toBe(true);
    expect(globToRegExp("**/*.ts").test("c.ts")).toBe(true);
    expect(globToRegExp("*.ts").test("a/c.ts")).toBe(false);
    expect(globToRegExp("src/**").test("src/a/b")).toBe(true);
    expect(globToRegExp("a?.ts").test("ab.ts")).toBe(true);
    expect(globToRegExp("a?.ts").test("a/.ts")).toBe(false);
    expect(globToRegExp("a+(b).ts").test("a+(b).ts")).toBe(true);
    expect(globToRegExp("a+(b).ts").test("aab.ts")).toBe(false);
  });

  it("keeps a POSIX path as it is", () => {
    expect(forMatching("a/b/c.ts")).toBe("a/b/c.ts");
  });
});

describe("modifiedAt and refusedNotice", () => {
  it("reports a file's time and sorts a vanished file last", () => {
    write("a.ts", "x");
    utimesSync(join(workspace, "a.ts"), new Date(5_000), new Date(5_000));
    expect([...modifiedAt(workspace, ["a.ts", "gone.ts"])]).toEqual([["a.ts", 5_000], ["gone.ts", -1]]);
  });

  it("adds a line only when folders were refused", () => {
    expect(refusedNotice(undefined)).toEqual([]);
    expect(refusedNotice({ count: 2, code: "EACCES" })).toEqual(["[amc: incomplete: 2 folder(s) could not be entered or verified (EACCES); results incomplete]"]);
  });
});

describe("listDirectory", () => {
  it("lists kinds and sizes sorted by name, leaves out protected names and caps the entries", () => {
    write("b.txt", "12345");
    write("a/inner.txt", "x");
    write(".git", "gitdir: elsewhere");
    symlinkSync(join(workspace, "b.txt"), join(workspace, "c-link"));
    const listing = listDirectory(workspace, workspace, { maxEntries: 2 });
    expect(listing.entries).toEqual([{ name: "a", kind: "directory", size: null }, { name: "b.txt", kind: "file", size: 5 }]);
    expect(listing).toMatchObject({ dropped: 1, ignored: 0, directoryIgnored: false });
  });

  it("hides ignored entries, counts them, and lists nothing inside an ignored folder", () => {
    write(".gitignore", "*.log\nbuild/\n");
    write("x.log", "x");
    write("build/out.js", "x");
    write("kept.ts", "x");
    const listing = listDirectory(workspace, workspace, { maxEntries: 10 });
    expect(listing.entries.map((entry) => entry.name)).toEqual([".gitignore", "kept.ts"]);
    expect(listing.ignored).toBe(2);
    expect(listDirectory(workspace, join(workspace, "build"), { maxEntries: 10 })).toEqual({ entries: [], dropped: 0, ignored: 0, directoryIgnored: true });
    expect(listDirectory(workspace, join(workspace, "build"), { maxEntries: 10, includeIgnored: true }).entries).toEqual([{ name: "out.js", kind: "file", size: 1 }]);
  });
});

describe("scanGlob over the ordinary view", () => {
  it("lists matches, says how many it did not show, and sorts newest first on request", () => {
    for (const [name, time] of [["a.ts", 1_000], ["b.ts", 3_000], ["c.ts", 2_000]] as const) {
      write(name, "x");
      utimesSync(join(workspace, name), new Date(time), new Date(time));
    }
    const args = { pattern: "*.ts", includeIgnored: false, sortBy: "name" as const, timeoutMs: 1_000, maxResults: 2 };
    expect(scanGlob({ kind: "glob", workspace, args }).output.split("\n")).toEqual(["a.ts", "b.ts", "[amc: 1 more matches not shown; narrow the pattern]"]);
    expect(scanGlob({ kind: "glob", workspace, args: { ...args, sortBy: "mtime", maxResults: 5 } }).output.split("\n")).toEqual(["b.ts", "c.ts", "a.ts"]);
  });
});
