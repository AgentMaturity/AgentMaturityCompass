import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, type PathLike, type StatOptions } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { executeFsWrite } from "../src/toolhub/toolhubExecutors/fs.js";
import { pinnedWorkspaceRoot } from "../src/tools/builtin/fsWritePrimitives.js";
import { runPinnedHelper, runPinnedJob, type PinnedLine } from "../src/tools/builtin/pinnedWriteHelper.js";

const observation = vi.hoisted(() => ({ path: "", hits: 0 }));
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, lstatSync(path: PathLike, options?: StatOptions) {
    const status = fs.lstatSync(path, options);
    if (path !== observation.path || !status || typeof status.ino !== "bigint") return status;
    observation.hits++;
    const changed = status.isDirectory() ? { ino: status.ino + 1n } : { isFile: () => false, isSymbolicLink: () => true };
    return Object.assign(Object.create(status), changed);
  } };
});
vi.mock("../src/tools/builtin/pinnedWriteHelper.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/tools/builtin/pinnedWriteHelper.js")>();
  return { ...real, runPinnedHelper: vi.fn(real.runPinnedHelper) };
});

it.skipIf(process.platform === "win32").each([
  ["parent identity", "moved", /changed location/],
  ["leaf file type", "not-regular", /not a regular file/]
] as const)("refuses the ToolHub write when the final check observes a different %s", (kind, code, message) => {
  const workspace = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-toolhub-pin-check-")));
  const folder = join(workspace, "out"), path = join(folder, "note");
  const cwd = process.cwd(), lines: PinnedLine[] = [];
  try {
    mkdirSync(folder);
    writeFileSync(path, "original");
    vi.mocked(runPinnedHelper).mockImplementationOnce(job => {
      process.chdir(job.root.path);
      try {
        runPinnedJob(job, line => lines.push(line), point => {
          if (point === "0:check") observation.path = kind === "parent identity" ? folder : "./note";
        });
      } finally { observation.path = ""; process.chdir(cwd); }
      const last = lines.at(-1);
      if (!last || !("ok" in last) || last.ok) throw new Error("expected the pinned helper to refuse");
      return { landed: 0, failure: { code: last.code } };
    });
    expect(() => executeFsWrite({ root: pinnedWorkspaceRoot(workspace), path, checkedPath: path, content: "edited", simulate: false })).toThrow(message);
    expect(observation.hits).toBe(1);
    expect(lines).toEqual([{ ok: false, at: 0, code, id: expect.any(String) }]);
    expect(readdirSync(folder)).toEqual(["note"]);
    expect(readFileSync(path, "utf8")).toBe("original");
  } finally {
    observation.hits = 0;
    vi.mocked(runPinnedHelper).mockReset();
    rmSync(workspace, { recursive: true, force: true });
  }
});
