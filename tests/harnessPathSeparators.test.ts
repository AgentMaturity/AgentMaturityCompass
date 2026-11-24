import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readWorkspaceHarness } from "../src/harness/harnessWorkspace.js";
import { initWorkspace } from "../src/workspace.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

// A Windows load names files with backslashes; the record must hold the same bytes on every platform.
vi.mock("../src/prompt/context/instructionFiles.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/prompt/context/instructionFiles.js")>(),
  loadInstructionFiles: () => ({ omitted: [], duplicates: [], included: [{ candidate: { displayPath: "docs\\AGENTS.md" }, content: "x", bytes: 1, sha256: "1".repeat(64),
    imports: [{ displayPath: "docs\\rules\\a.md", importedBy: "docs\\AGENTS.md", content: "y", bytes: 1, sha256: "2".repeat(64) }] }] })
}));

const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("harness record path separators (HP-35)", () => {
  it("records instruction file paths with forward slashes whatever the platform's separator", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-harness-sep-")));
    const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-harness-sep-home-")));
    dirs.push(dir, home);
    vi.stubEnv("AMC_HOME", home);
    initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
    trustFolderForTest(dir);
    expect(readWorkspaceHarness(dir, "default").workspace.instructionFiles)
      .toEqual([{ path: "docs/AGENTS.md", sha256: "1".repeat(64), imports: [{ path: "docs/rules/a.md", sha256: "2".repeat(64) }] }]);
  });
});
