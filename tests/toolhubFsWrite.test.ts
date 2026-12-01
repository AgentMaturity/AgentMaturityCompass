import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkFsTarget, executeFsWrite } from "../src/toolhub/toolhubExecutors/fs.js";
import { pathAllowedByPatterns } from "../src/toolhub/toolhubValidators.js";
import { runPinnedHelper } from "../src/tools/builtin/pinnedWriteHelper.js";
import { DefiniteFailureError } from "../src/tools/toolTypes.js";
import { sha256Hex } from "../src/utils/hash.js";

vi.mock("node:fs", async importOriginal => ({ ...(await importOriginal<typeof import("node:fs")>()) }));

vi.mock("../src/tools/builtin/pinnedWriteHelper.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/tools/builtin/pinnedWriteHelper.js")>();
  return { ...real, runPinnedHelper: vi.fn(real.runPinnedHelper) };
});

let workspace: string, path: string;
let root: { path: string; dev: string; ino: string };
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-toolhub-write-")));
  const id = statSync(workspace, { bigint: true });
  root = { path: workspace, dev: String(id.dev), ino: String(id.ino) };
  mkdirSync(join(workspace, "out"));
  path = join(workspace, "out", "note");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(runPinnedHelper).mockClear();
  rmSync(workspace, { recursive: true, force: true });
});

const write = (content: string, checkedPath = path, simulate = false) =>
  executeFsWrite({ root, path, checkedPath, content, simulate });

it("simulated win32 branch publishes a complete new file and replaces it without truncating it in place", () => {
  const link = fs.linkSync;
  const publish = vi.spyOn(fs, "linkSync").mockImplementation((from, to) => {
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(from, "utf8")).toBe("first");
    link(from, to);
  });
  const rename = fs.renameSync;
  const replace = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    expect(readFileSync(path, "utf8")).toBe("first");
    expect(readFileSync(from, "utf8")).toBe("é");
    rename(from, to);
  });
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { value: "win32" });
    expect(write("first")).toEqual({ output: `WROTE ${path}`, bytes: 5 });
    expect(write("é")).toEqual({ output: `WROTE ${path}`, bytes: 2 });
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
  expect(publish).toHaveBeenCalledOnce();
  expect(replace).toHaveBeenCalledOnce();
  expect(runPinnedHelper).not.toHaveBeenCalled();
  expect(readFileSync(path, "utf8")).toBe("é");
});

describe.skipIf(process.platform === "win32")("ToolHub pinned write", () => {
  it.each(["moved", "not-regular"] as const)("stops on a helper refusal (%s) and leaves the file intact", code => {
    writeFileSync(path, "first");
    vi.mocked(runPinnedHelper).mockReturnValueOnce({ landed: 0, failure: { code } });
    expect(() => write("later")).toThrow();
    expect(runPinnedHelper).toHaveBeenCalledOnce();
    const job = vi.mocked(runPinnedHelper).mock.calls[0]![0];
    expect(job.root.path).toBe(workspace);
    expect(job.ops).toEqual([expect.objectContaining({
      kind: "write", folders: ["out"], name: "note", folder: join(workspace, "out"),
      expect: sha256Hex("first"), data: Buffer.from("later"), makeFolders: false
    })]);
    expect(readFileSync(path, "utf8")).toBe("first");
  });

  it("uses the root identity captured at validation", () => {
    root = { ...root, ino: String(BigInt(root.ino) + 1n) };
    expect(() => write("no")).toThrow(DefiniteFailureError);
    expect(existsSync(path)).toBe(false);
  });

  it("requires matching bytes after the helper reports success", () => {
    writeFileSync(path, "first");
    vi.mocked(runPinnedHelper).mockReturnValueOnce({ landed: 1, failure: null });
    expect(() => write("later")).toThrow(/reading it back/);
    expect(readFileSync(path, "utf8")).toBe("first");
  });

  it("refuses to confirm a write if the requested name no longer resolves to its checked path", () => {
    writeFileSync(path, "same");
    vi.mocked(runPinnedHelper).mockImplementationOnce(() => {
      vi.spyOn(realpathSync, "native").mockReturnValueOnce(join(workspace, "other"));
      return { landed: 1, failure: null };
    });
    expect(() => write("same")).toThrow(/after the ToolHub write/);
  });

  it("rejects a directory before sending a write to the helper", () => {
    mkdirSync(path);
    expect(() => write("new")).toThrow(DefiniteFailureError);
    expect(() => write("new")).toThrow(expect.objectContaining({ code: "EISDIR", reasonCode: "not-regular", message: expect.stringContaining("not a regular file") }));
    expect(runPinnedHelper).not.toHaveBeenCalled();
  });

  it.each(["EACCES", "ENOENT"])("preserves the helper's %s without losing its typed refusal", code => {
    vi.mocked(runPinnedHelper).mockReturnValueOnce({ landed: 0, failure: { code: "system", errno: code } });
    expect(() => write("new")).toThrow(expect.objectContaining({ name: "DefiniteFailureError", code, reasonCode: "system" }));
    expect(existsSync(path)).toBe(false);
  });

  it("keeps an unstarted helper as a definite write refusal", () => {
    vi.mocked(runPinnedHelper).mockReturnValueOnce({ landed: 0, failure: { notStarted: "ENOENT" } });
    expect(() => write("new")).toThrow(DefiniteFailureError);
    expect(existsSync(path)).toBe(false);
  });

  it.skipIf(process.getuid?.() === 0)("keeps a non-writable file intact in a writable directory", () => {
    writeFileSync(path, "first", { mode: 0o444 });
    expect(() => write("new")).toThrow(expect.objectContaining({ code: "EACCES", reasonCode: "system" }));
    expect(readFileSync(path, "utf8")).toBe("first");
  });

  it("creates and replaces with the real helper, retaining output, UTF-8 counts and mode", () => {
    expect(write("é")).toEqual({ output: `WROTE ${path}`, bytes: 2 });
    expect(vi.mocked(runPinnedHelper).mock.calls[0]?.[0].ops[0]?.expect).toBeNull();
    chmodSync(path, 0o640);
    expect(write("")).toEqual({ output: `WROTE ${path}`, bytes: 0 });
    expect(readFileSync(path)).toEqual(Buffer.alloc(0));
    expect(statSync(path).mode & 0o777).toBe(0o640);
  });

  it("keeps a stable authorized alias and binds both spellings to the signed path policy", () => {
    const physical = path;
    writeFileSync(physical, "first");
    path = join(workspace, "alias");
    symlinkSync(physical, path);
    const checked = pathAllowedByPatterns(workspace, path, ["./alias", "./out/**"]);
    expect(checked).toMatchObject({ ok: true, checkedPath: physical });
    expect(pathAllowedByPatterns(workspace, path, ["./alias"]).ok).toBe(false);
    expect(write("new", checked.checkedPath!)).toEqual({ output: `WROTE ${path}`, bytes: 3 });
    expect(readFileSync(physical, "utf8")).toBe("new");
  });
});

it("refuses a mismatch with the authorized destination before starting a writer", () => {
  const checked = join(workspace, "other");
  expect(() => write("bytes", checked)).toThrow(/changed location/);
  expect(runPinnedHelper).not.toHaveBeenCalled();
  expect(existsSync(path)).toBe(false);
  expect(existsSync(checked)).toBe(false);
});

it("refuses a file outside the signed path patterns and a write without a captured root", () => {
  expect(checkFsTarget(workspace, path, { name: "fs.write", actionClass: "WRITE_LOW", allow: { paths: ["./elsewhere/**"] } }))
    .toMatchObject({ ok: false, reason: expect.stringContaining("not in allowlist") });
  expect(() => executeFsWrite({ path, root: undefined, checkedPath: path, content: "x", simulate: false })).toThrow(DefiniteFailureError);
  expect(existsSync(path)).toBe(false);
});

it("classifies a preflight failure without an errno as definite", () => {
  vi.spyOn(realpathSync, "native").mockImplementationOnce(() => { throw "lookup unavailable"; });
  expect(() => write("bytes")).toThrow(expect.objectContaining({
    name: "DefiniteFailureError", message: "lookup unavailable", code: undefined, reasonCode: "preflight"
  }));
  expect(runPinnedHelper).not.toHaveBeenCalled();
  expect(existsSync(path)).toBe(false);
});

it("simulates without starting a helper or making missing directories", () => {
  path = join(workspace, "missing", "note");
  expect(write("é", path, true)).toEqual({ output: `SIMULATE fs.write ${path} (2 bytes)`, bytes: 0 });
  expect(runPinnedHelper).not.toHaveBeenCalled();
  expect(() => write("é")).toThrow(expect.objectContaining({ code: "ENOENT", reasonCode: "preflight" }));
  expect(existsSync(join(workspace, "missing"))).toBe(false);
});

it("uses the in-process write on the Windows branch", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    expect(write("ok")).toEqual({ output: `WROTE ${path}`, bytes: 2 });
    expect(readFileSync(path, "utf8")).toBe("ok");
    expect(runPinnedHelper).not.toHaveBeenCalled();
  } finally { Object.defineProperty(process, "platform", platform); }
});
