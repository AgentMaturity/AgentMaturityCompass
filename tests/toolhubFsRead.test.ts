import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkFsTarget, executeFsRead } from "../src/toolhub/toolhubExecutors/fs.js";
import { readBinding, readInPinnedDirectory, type PinnedRead } from "../src/toolhub/toolhubExecutors/pinnedReadBinding.js";
import * as pinned from "../src/toolhub/toolhubExecutors/pinnedReadBinding.js";
import * as safety from "../src/utils/pathSafety.js";
import { runPinnedRead } from "../src/toolhub/toolhubExecutors/pinnedRead.js";
import { readRegularFile } from "../src/tools/builtin/fsRegularFile.js";

vi.mock("node:child_process", async importOriginal => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return { ...real, spawnSync: vi.fn(real.spawnSync) };
});
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, openSync: vi.fn(fs.openSync), lstatSync: vi.fn(fs.lstatSync), fstatSync: vi.fn(fs.fstatSync), statSync: vi.fn(fs.statSync),
    readFileSync: vi.fn(fs.readFileSync), readSync: vi.fn(fs.readSync), closeSync: vi.fn(fs.closeSync), writeFileSync: vi.fn(fs.writeFileSync) };
});
vi.mock("../src/toolhub/toolhubExecutors/pinnedRead.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/toolhub/toolhubExecutors/pinnedRead.js")>();
  return { ...real, runPinnedRead: vi.fn((job: PinnedRead) => {
    const here = process.cwd();
    try { return readInPinnedDirectory(job); } finally { process.chdir(here); }
  }) };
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
  vi.mocked(statSync).mockReset();
  vi.mocked(fstatSync).mockReset();
  rmSync(dir, { recursive: true, force: true });
});

const read = (maxBytes = 5, checkedPath = path, simulate = false, checkedIdentity: string | null = identity) =>
  executeFsRead({ path, checkedPath, maxBytes, simulate, identity: checkedIdentity, root: root(), folders: [] });

function root() {
  const status = statSync(dir, { bigint: true });
  return { path: dir, dev: String(status.dev), ino: String(status.ino) };
}

describe("ToolHub filesystem read", () => {
  it.skipIf(process.platform === "win32")("refuses a directory identity that differs from admission", () => {
    mkdirSync(join(dir, "nested"));
    path = join(dir, "nested", "note"); writeFileSync(path, "first");
    const actual = statSync(path, { bigint: true });
    expect(() => executeFsRead({ path, checkedPath: path, root: root(), folders: ["0:0"],
      identity: `${actual.dev}:${actual.ino}`, maxBytes: 4, simulate: false })).toThrow(/changed location/);
  });

  it.skipIf(process.platform === "win32")("opens every directory without following links and confirms the directory entered", async () => {
    const nested = join(dir, "a", "b"); mkdirSync(nested, { recursive: true });
    const file = join(nested, "note"); writeFileSync(file, "inside");
    const job = { root: root(), path: file, ...readBinding(root(), file), end: "4" };
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(statSync).mockImplementation((name, opts) => {
      const status = actual.statSync(name, opts);
      if (name === "." && process.cwd() === nested && status && typeof status.ino === "bigint") {
        return Object.assign(Object.create(status), { ino: status.ino + 1n });
      }
      return status;
    });
    expect(() => runPinnedRead(job)).toThrow(/changed location/);
    for (const name of ["./a", "./b"]) expect(openSync).toHaveBeenCalledWith(name, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    expect(readSync).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")("reads a bounded UTF-8 prefix from a nested file through a real child", async () => {
    const real = await vi.importActual<typeof import("../src/toolhub/toolhubExecutors/pinnedRead.js")>("../src/toolhub/toolhubExecutors/pinnedRead.js");
    mkdirSync(join(dir, "inner"));
    const file = join(dir, "inner", "test");
    writeFileSync(file, "é€!");
    vi.mocked(runPinnedRead).mockImplementationOnce(real.runPinnedRead);
    expect(executeFsRead({ root: root(), path: file, checkedPath: file, ...readBinding(root(), file), maxBytes: 5, simulate: false }))
      .toEqual({ output: "é€", bytes: 5 });
  });

  it.skipIf(process.platform === "win32")("returns the exact requested 4096 bytes alongside the child completion record", async () => {
    const { runPinnedRead: realRead } = await vi.importActual<typeof import("../src/toolhub/toolhubExecutors/pinnedRead.js")>("../src/toolhub/toolhubExecutors/pinnedRead.js");
    writeFileSync(path, Buffer.alloc(4096, "a"));
    const job = { root: root(), path, ...readBinding(root(), path), end: "4096" };
    expect(realRead(job)).toEqual(Buffer.alloc(4096, "a"));
  });

  it.skipIf(process.platform === "win32")("checks the admitted parent even when the leaf and its bytes agree", async () => {
    const { runPinnedRead: realRead } = await vi.importActual<typeof import("../src/toolhub/toolhubExecutors/pinnedRead.js")>("../src/toolhub/toolhubExecutors/pinnedRead.js");
    mkdirSync(join(dir, "inner"));
    const file = join(dir, "inner", "notes");
    writeFileSync(file, "hello");
    const job = { root: root(), path: file, ...readBinding(root(), file), folders: ["0:0"], end: "5" };
    expect(() => realRead(job)).toThrow(expect.objectContaining({ code: "ESTALE" }));
  });

  it.skipIf(process.platform === "win32")("reports ESTALE for a checked leaf whose identity changed", async () => {
    const { runPinnedRead: realRead } = await vi.importActual<typeof import("../src/toolhub/toolhubExecutors/pinnedRead.js")>("../src/toolhub/toolhubExecutors/pinnedRead.js");
    const job = { root: root(), path, ...readBinding(root(), path), identity: "0:0", end: "5" };
    expect(() => realRead(job)).toThrow(expect.objectContaining({ code: "ESTALE" }));
  });

  it("refuses a different physical name reported after recording admission identities", () => {
    const original = pinned.readBinding;
    const physical = vi.spyOn(safety, "physicalPathWithMissingSuffix");
    const bind = vi.spyOn(pinned, "readBinding").mockImplementationOnce((base, accepted) => {
      const binding = original(base, accepted);
      physical.mockReturnValueOnce(join(dir, "different"));
      return binding;
    });
    try {
      expect(checkFsTarget(dir, path, { name: "fs.read", actionClass: "READ_ONLY" })).toEqual({
        ok: false, reason: "File changed location during ToolHub path validation."
      });
    } finally { bind.mockRestore(); physical.mockRestore(); }
  });

  it("retains a helper launch errno without including its executable path", async () => {
    const { runPinnedRead: realRead } = await vi.importActual<typeof import("../src/toolhub/toolhubExecutors/pinnedRead.js")>("../src/toolhub/toolhubExecutors/pinnedRead.js");
    const error = Object.assign(new Error("untrusted executable path"), { code: "EACCES" });
    vi.mocked(spawnSync).mockReturnValueOnce({ error, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), pid: 0, status: null, signal: null, output: [] });
    const job = { root: root(), path, ...readBinding(root(), path), end: "5" };
    expect(() => realRead(job)).toThrow(expect.objectContaining({ code: "EACCES", message: expect.not.stringContaining("untrusted") }));
  });

  it.each(["extra data", "bad record", "wrong request", "signal"] as const)("withholds returned bytes with %s from the helper", async fault => {
    const { runPinnedRead: realRead } = await vi.importActual<typeof import("../src/toolhub/toolhubExecutors/pinnedRead.js")>("../src/toolhub/toolhubExecutors/pinnedRead.js");
    vi.mocked(spawnSync).mockImplementationOnce((_command, _args, options) => {
      const { id } = JSON.parse(String(options!.input)) as { id: string };
      const stdout = Buffer.from(fault === "extra data" ? "too long" : "valid");
      const record = fault === "bad record" ? "X".repeat(129) : `${fault === "wrong request" ? "another" : id} ${stdout.length}`;
      return { stdout, stderr: Buffer.from(record), pid: 1, status: 0, signal: fault === "signal" ? "SIGTERM" : null, output: [] };
    });
    expect(() => realRead({ root: root(), path, ...readBinding(root(), path), end: "5" })).toThrow(expect.objectContaining({ code: "EIO" }));
  });

  it("records a missing leaf, and a leaf that is currently a link, without following either", () => {
    expect(readBinding(root(), join(dir, "missing", "file"))).toEqual({ folders: [null], identity: null });
    const alias = join(dir, "alias");
    symlinkSync(path, alias);
    expect(readBinding(root(), alias)).toEqual({ folders: [], identity: null });
  });

  it("reads a pnpm-style hard-linked dependency through its permitted package path", async () => {
    const store = join(dir, ".pnpm-store", "files", "ab");
    const dependency = join(dir, "node_modules", ".pnpm", "fixture@1.0.0", "node_modules", "fixture");
    mkdirSync(store, { recursive: true }); mkdirSync(dependency, { recursive: true });
    const stored = join(store, "fixture-content"), installed = join(dependency, "index.js");
    const content = "export default 42;\n";
    writeFileSync(stored, content);
    linkSync(stored, installed);
    expect(statSync(installed, { bigint: true })).toMatchObject({ ino: statSync(stored, { bigint: true }).ino, nlink: 2n });
    const checked = checkFsTarget(dir, installed, { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./node_modules/**"] } });
    if (!checked.ok) throw new Error(checked.reason);
    const real = await vi.importActual<typeof import("../src/toolhub/toolhubExecutors/pinnedRead.js")>("../src/toolhub/toolhubExecutors/pinnedRead.js");
    if (process.platform !== "win32") vi.mocked(runPinnedRead).mockImplementationOnce(real.runPinnedRead);
    expect(executeFsRead({ root: checked.file.root, folders: checked.file.folders, identity: checked.file.identity,
      path: installed, checkedPath: checked.file.path, maxBytes: 200, simulate: false }))
      .toEqual({ output: content, bytes: Buffer.byteLength(content) });
    expect(readRegularFile(stored).toString()).toBe(content);
  });

  it("withholds bytes when a multiply linked inode's change time moves during the read", () => {
    linkSync(path, join(dir, "second-name"));
    const before = statSync(path, { bigint: true });
    vi.mocked(fstatSync).mockReturnValueOnce(before).mockReturnValueOnce(Object.assign(Object.create(before), { ctimeNs: before.ctimeNs + 1n }));
    expect(() => read()).toThrow(/changed while being read/);
    expect(readSync).toHaveBeenCalledOnce();
  });

  it("reports EISDIR for the workspace itself", () => {
    path = dir;
    expect(() => read()).toThrow(expect.objectContaining({ code: "EISDIR" }));
  });

  it("checks the named physical path again before returning an in-process Windows read", () => {
    const original = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...original, value: "win32" });
    const physical = vi.spyOn(realpathSync, "native").mockReturnValueOnce(path).mockReturnValueOnce(join(dir, "other"));
    try {
      expect(() => read()).toThrow(/changed location/);
      expect(runPinnedRead).not.toHaveBeenCalled();
      expect(readSync).toHaveBeenCalledOnce();
    } finally {
      physical.mockRestore();
      Object.defineProperty(process, "platform", original);
    }
  });
  it("returns the requested prefix and reads only that many bytes from the checked descriptor", () => {
    expect(read(2)).toEqual({ output: "he", bytes: 2 });
    expect(openSync).toHaveBeenCalledWith(process.platform === "win32" ? path : "./notes.txt", constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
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

  it.each(["root", "folders"] as const)("refuses a missing %s binding before opening the file", key => {
    const checked = { root: root(), folders: [], identity, path, checkedPath: path, maxBytes: 5, simulate: false };
    expect(() => executeFsRead({ ...checked, [key]: undefined })).toThrow("Missing checked ToolHub read directories.");
    expect(runPinnedRead).not.toHaveBeenCalled();
    expect(openSync).not.toHaveBeenCalled();
  });

  it.each([0, -2, -0.5, 2.5, Number.NaN, Infinity])("preserves the previous byte slice at maxBytes=%s", maxBytes => {
    const original = Buffer.from("hello").subarray(0, maxBytes);
    expect(read(maxBytes)).toEqual({ output: original.toString("utf8"), bytes: original.length });
  });

  it("reports a safe code and no data when the helper receives a truncated request", async () => {
    const argv = process.argv, exitCode = process.exitCode;
    const entry = fileURLToPath(new URL("../src/toolhub/toolhubExecutors/pinnedRead.ts", import.meta.url));
    try {
      vi.resetModules();
      process.argv = [process.execPath, entry, "--amc-toolhub-pinned-read"];
      process.exitCode = undefined;
      vi.mocked(readFileSync).mockReturnValueOnce("{");
      vi.mocked(writeFileSync).mockClear().mockImplementation(() => undefined);
      await vi.importActual("../src/toolhub/toolhubExecutors/pinnedRead.js");
      expect(readFileSync).toHaveBeenCalledWith(0, "utf8");
      expect(vi.mocked(writeFileSync).mock.calls).toEqual([[2, "EIO"]]);
      expect(process.exitCode).toBe(1);
    } finally {
      process.argv = argv;
      process.exitCode = exitCode;
      vi.mocked(readFileSync).mockReset();
      vi.mocked(writeFileSync).mockReset();
    }
  });
});
