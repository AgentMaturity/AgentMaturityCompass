import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkFsTarget, executeFsWrite } from "../src/toolhub/toolhubExecutors/fs.js";
import { pathAllowedByPatterns } from "../src/toolhub/toolhubValidators.js";
import { toolhubFailureOutcome } from "../src/toolhub/toolhubJournal.js";
import { runPinnedHelper } from "../src/tools/builtin/pinnedWriteHelper.js";
import { DefiniteFailureError } from "../src/tools/toolTypes.js";
import { sha256Hex } from "../src/utils/hash.js";

vi.mock("../src/tools/builtin/pinnedWriteHelper.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/tools/builtin/pinnedWriteHelper.js")>();
  return { ...real, runPinnedHelper: vi.fn(real.runPinnedHelper) };
});

vi.mock("node:child_process", { spy: true });
vi.mock("node:fs", { spy: true });

const { linkSync: actualLink, renameSync: actualRename } = await vi.importActual<typeof fs>("node:fs");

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

describe.skipIf(process.platform !== "win32")("native Windows ToolHub write", () => {
  const icacls = (...args: string[]) => childProcess.execFileSync("icacls.exe", args, { encoding: "utf8" });
  const accessRules = () => icacls(path).replace(path, "").trim().split(/\r?\n/).map(line => line.trim()).sort();

  it("publishes complete staged bytes with a create-only hard link", () => {
    const checkedPublish = vi.fn<typeof fs.linkSync>((stage, target) => {
      expect(target).toBe(path);
      expect(existsSync(path)).toBe(false);
      expect(readFileSync(stage, "utf8")).toBe("new é");
      actualLink(stage, target);
    });
    vi.spyOn(fs, "linkSync").mockImplementationOnce(checkedPublish);
    expect(write("new é")).toEqual({ output: `WROTE ${path}`, bytes: 6 });
    expect(checkedPublish).toHaveBeenCalledOnce();
    expect(readFileSync(path, "utf8")).toBe("new é");
    expect(fs.readdirSync(join(workspace, "out"))).toEqual(["note"]);
  });

  it.each(["inherited", "protected"])("atomically replaces a file with %s access rules", inheritance => {
    writeFileSync(path, "old");
    if (inheritance === "protected") icacls(path, "/inheritance:d");
    icacls(path, "/grant", "*S-1-5-32-545:(R)");
    const before = accessRules();
    const checkedPublish = vi.fn<typeof fs.renameSync>((stage, target) => {
      expect(target).toBe(path);
      expect(readFileSync(path, "utf8")).toBe("old");
      expect(readFileSync(stage, "utf8")).toBe("new é");
      actualRename(stage, target);
    });
    vi.spyOn(fs, "renameSync").mockImplementationOnce(checkedPublish);
    expect(write("new é")).toEqual({ output: `WROTE ${path}`, bytes: 6 });
    expect(checkedPublish).toHaveBeenCalledOnce();
    expect(readFileSync(path, "utf8")).toBe("new é");
    expect(accessRules()).toEqual(before);
    expect(fs.readdirSync(join(workspace, "out"))).toEqual(["note"]);
  });
});

describe.skipIf(process.platform !== "linux")("simulated Windows ToolHub write (Linux filesystem)", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const entries = () => fs.readdirSync(join(workspace, "out"));
  const restricted = "D:P(A;;FA;;;OW)";
  const definite = (error: unknown) => {
    expect(error).toBeInstanceOf(DefiniteFailureError);
    expect(toolhubFailureOutcome("fs.write", error))
      .toMatchObject({ state: "completed", effect: "not_applied", reasonCode: "definite_failure" });
    throw error;
  };

  function mockAcl(options: { denyStage?: boolean; changedAcl?: boolean; changeFile?: boolean } = {}) {
    const acls = new Map<string, string>();
    const acl = vi.spyOn(childProcess, "spawnSync").mockImplementation((_program, _args, spawnOptions) => {
      const env = spawnOptions?.env!;
      const stage = env.AMC_TOOLHUB_ACL_TEMP;
      if (stage) {
        expect(readFileSync(path, "utf8")).toBe("old");
        if (options.denyStage) return { status: 1, stdout: "" } as never;
        acls.set(stage, restricted);
        writeFileSync(stage, spawnOptions?.input as Buffer, { flag: "wx" });
        if (options.changeFile) writeFileSync(path, "concurrent writer");
      }
      return { status: 0, stdout: options.changedAcl && !stage ? "D:P(A;;FA;;;SY)" : restricted } as never;
    });
    return { acls, acl };
  }

  beforeEach(() => {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    vi.clearAllMocks();
  });
  afterEach(() => {
    Object.defineProperty(process, "platform", platform);
  });

  it("publishes a complete create without replacing a late arrival", () => {
    const publish = vi.spyOn(fs, "linkSync");
    const checkedPublish = vi.fn<typeof fs.linkSync>((stage, target) => {
      expect(target).toBe(path);
      expect(existsSync(path)).toBe(false);
      expect(readFileSync(stage, "utf8")).toBe("ok");
      actualLink(stage, target);
    });
    publish.mockImplementationOnce(checkedPublish);
    expect(write("ok")).toEqual({ output: `WROTE ${path}`, bytes: 2 });
    expect(readFileSync(path, "utf8")).toBe("ok");
    expect(checkedPublish).toHaveBeenCalledOnce();
    fs.unlinkSync(path);
    publish.mockImplementationOnce((stage, target) => {
      writeFileSync(path, "late");
      actualLink(stage, target);
    });
    expect(() => { try { write("no"); } catch (error) { definite(error); } }).toThrow(expect.objectContaining({ code: "EEXIST" }));
    expect(readFileSync(path, "utf8")).toBe("late");
    expect(entries()).toEqual(["note"]);
    expect(runPinnedHelper).not.toHaveBeenCalled();
  });

  it.each(["hard links unavailable", "flush failed"])("journals a create refusal (%s) definitely", failure => {
    if (failure === "hard links unavailable") {
      vi.spyOn(fs, "linkSync").mockImplementationOnce(() => { throw Object.assign(new Error(failure), { code: "ENOTSUP" }); });
    } else {
      vi.spyOn(fs, "fsyncSync").mockImplementationOnce(() => { throw new Error(failure); });
    }
    expect(() => { try { write("no"); } catch (error) { definite(error); } }).toThrow(failure);
    expect(entries()).toEqual([]);
  });

  it("publishes a replacement only after staging the destination DACL and rechecking it", () => {
    writeFileSync(path, "old");
    const { acls, acl } = mockAcl();
    const checkedPublish = vi.fn<typeof fs.renameSync>((stage, target) => {
      expect(acl).toHaveBeenCalledTimes(2);
      expect(acls.get(String(stage))).toBe(restricted);
      expect(readFileSync(stage, "utf8")).toBe("new");
      expect(readFileSync(path, "utf8")).toBe("old");
      actualRename(stage, target);
    });
    vi.spyOn(fs, "renameSync").mockImplementationOnce(checkedPublish);
    expect(write("new")).toEqual({ output: `WROTE ${path}`, bytes: 3 });
    expect(readFileSync(path, "utf8")).toBe("new");
    expect(checkedPublish).toHaveBeenCalledOnce();
    expect(entries()).toEqual(["note"]);
  });

  it.each(["denyStage", "changedAcl", "changeFile"] as const)("journals %s as a definite refusal before replacing", failure => {
    writeFileSync(path, "old");
    mockAcl({ [failure]: true });
    const publish = vi.spyOn(fs, "renameSync");
    expect(() => { try { write("new"); } catch (error) { definite(error); } }).toThrow(DefiniteFailureError);
    expect(publish).not.toHaveBeenCalled();
    expect(readFileSync(path, "utf8")).toBe(failure === "changeFile" ? "concurrent writer" : "old");
    expect(entries()).toEqual(["note"]);
  });

  it("leaves a failure from an issued replacement rename unknown", () => {
    writeFileSync(path, "old");
    mockAcl();
    const refused = new Error("rename failed");
    vi.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw refused; });
    expect(() => write("new")).toThrow(refused);
    expect(toolhubFailureOutcome("fs.write", refused)).toMatchObject({ state: "outcome_unknown", effect: null });
    expect(entries()).toEqual(["note"]);
  });
});
