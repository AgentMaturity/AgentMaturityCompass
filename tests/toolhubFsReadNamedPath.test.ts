import { mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ToolHub fs.read checks the named path again before it reads: a path that can no longer be resolved is refused with
 * the file system's code, or ESTALE when the failure carries no usable code, and never read from somewhere else.
 */
const fail = vi.hoisted(() => ({ native: undefined as unknown }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const realpathSync = Object.assign((...args: Parameters<typeof fs.realpathSync>) => fs.realpathSync(...args), {
    native: (...args: Parameters<typeof fs.realpathSync.native>) => {
      if (fail.native !== undefined) throw fail.native;
      return fs.realpathSync.native(...args);
    }
  });
  return { ...fs, realpathSync };
});
const { executeFsRead } = await import("../src/toolhub/toolhubExecutors/fs.js");
const { readBinding } = await import("../src/toolhub/toolhubExecutors/pinnedReadBinding.js");

let dir: string;
let root: { path: string; dev: string; ino: string };
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-toolhub-named-")));
  root = { path: dir, dev: "0", ino: "0" };
});
afterEach(() => { fail.native = undefined; rmSync(dir, { recursive: true, force: true }); });

const read = (path: string, checkedPath = path) =>
  executeFsRead({ path, checkedPath, root, ...readBinding(root, checkedPath), maxBytes: 10, simulate: false });

describe("executeFsRead named-path check", () => {
  it("refuses a file removed after validation with the file system's code", () => {
    const path = join(dir, "notes.txt");
    writeFileSync(path, "hello");
    const binding = readBinding(root, path);
    unlinkSync(path);
    expect(() => executeFsRead({ path, checkedPath: path, root, ...binding, maxBytes: 10, simulate: false }))
      .toThrow(expect.objectContaining({ code: "ENOENT", message: "ToolHub could not read \"notes.txt\" (ENOENT)." }));
  });

  it("names the workspace root as . and falls back to ESTALE when the failure has no usable code", () => {
    fail.native = new Error("no code here");
    expect(() => read(dir)).toThrow(expect.objectContaining({ code: "ESTALE", message: "ToolHub could not read \".\" (ESTALE)." }));
    fail.native = Object.assign(new Error("odd code"), { code: "not-an-errno" });
    expect(() => read(dir)).toThrow(expect.objectContaining({ code: "ESTALE" }));
  });

  it("refuses to read without the checked directories", () => {
    expect(() => executeFsRead({ path: dir, checkedPath: dir, root: undefined, folders: [], identity: null, maxBytes: 10, simulate: false }))
      .toThrow("Missing checked ToolHub read directories.");
  });
});
