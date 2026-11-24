import { closeSync, constants, lstatSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeFsRead } from "../src/toolhub/toolhubExecutors/fs.js";

vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, openSync: vi.fn(fs.openSync), lstatSync: vi.fn(fs.lstatSync), readSync: vi.fn(fs.readSync), closeSync: vi.fn(fs.closeSync) };
});

let dir: string, path: string, identity: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-toolhub-read-")));
  path = join(dir, "notes.txt");
  writeFileSync(path, "hello");
  const before = statSync(path, { bigint: true });
  identity = `${before.dev}:${before.ino}`;
});
afterEach(() => {
  vi.clearAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const read = (maxBytes = 5, checkedPath = path, simulate = false, checkedIdentity: string | null = identity) =>
  executeFsRead({ path, checkedPath, maxBytes, simulate, identity: checkedIdentity });

describe("ToolHub filesystem read", () => {
  it("returns the requested prefix and reads only that many bytes from the checked descriptor", () => {
    expect(read(2)).toEqual({ output: "he", bytes: 2 });
    expect(openSync).toHaveBeenCalledWith(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    expect(readSync).toHaveBeenCalledOnce();
    expect(vi.mocked(readSync).mock.calls[0]).toEqual([expect.any(Number), expect.any(Buffer), 0, 2, 0]);
  });

  it.each(["dev", "ino"] as const)("refuses an opened descriptor whose %s differs, before reading any bytes", field => {
    const status = statSync(path, { bigint: true });
    vi.mocked(lstatSync).mockReturnValueOnce(Object.assign(status, { [field]: status[field] + 1n }));
    expect(() => read()).toThrow(/changed location/);
    expect(readSync).not.toHaveBeenCalled();
    expect(closeSync).toHaveBeenCalledOnce();
  });

  it("refuses when the named file resolves to a different policy-checked path", () => {
    const checkedPath = join(dir, "other.txt");
    writeFileSync(checkedPath, "other");
    const approved = statSync(checkedPath, { bigint: true });
    expect(() => read(5, checkedPath, false, `${approved.dev}:${approved.ino}`)).toThrow(/changed location/);
    expect(readSync).not.toHaveBeenCalled();
  });

  it.each(["99999:123456789012345678", null])("refuses bytes when the validated identity was %s", previous => {
    expect(() => read(5, path, false, previous)).toThrow(/changed location/);
    expect(readSync).not.toHaveBeenCalled();
    expect(closeSync).toHaveBeenCalledOnce();
  });

  it("preserves ENOENT for a file absent at validation and execution", () => {
    rmSync(path);
    expect(() => read(5, path, false, null)).toThrow(expect.objectContaining({ code: "ENOENT" }));
    expect(readSync).not.toHaveBeenCalled();
  });

  it("simulates without opening or looking up the requested file", () => {
    rmSync(path);
    expect(read(3, path, true)).toEqual({ output: `SIMULATE fs.read ${path} (maxBytes=3)`, bytes: 0 });
    expect(openSync).not.toHaveBeenCalled();
  });

  it.each([0, -2, -0.5, 2.5, Number.NaN, Infinity])("preserves the previous byte slice at maxBytes=%s", maxBytes => {
    const original = Buffer.from("hello").subarray(0, maxBytes);
    expect(read(maxBytes)).toEqual({ output: original.toString("utf8"), bytes: original.length });
  });
});
