import { linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handleInstructionsRoute } from "../src/api/instructionsRouter.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { aboveFiles } from "../src/prompt/context/aboveFiles.js";
import { openInstruction, planSwitch } from "../src/prompt/context/folderInstructionEdit.js";
import { initWorkspace } from "../src/workspace.js";
import { callRoute } from "./helpers/routeCall.js";

const name = "../AGENTS.md";
let root: string, workspace: string, file: string;
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "above-test");
  root = realpathSync(mkdtempSync(join(tmpdir(), "above-review-")));
  workspace = join(root, "project");
  file = join(root, "AGENTS.md");
  mkdirSync(join(root, ".git"));
  mkdirSync(workspace);
  writeFileSync(file, "Run the local tests.");
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

test("the page must supply the checksum of the file the owner read", async () => {
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const nativeTasks = { owner: { userId: "owner", username: "Robin" }, executionAllowed: () => true } as NativeTaskApiContext;
  const reply = await callRoute((path, verb, req, res) => handleInstructionsRoute(path, verb, req, res, { workspace, nativeTasks }),
    workspace, "PUT", "/api/v1/instructions/counts", { name, counts: true });
  expect(reply).toMatchObject({ status: 409, json: { code: "FILE_CHANGED" } });
  expect(aboveFiles(workspace)[0]?.state).toBe("new");
});

test.each(["edited", "moved", "linked"])("the approved text must still be there at save time (%s)", change => {
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const plan = planSwitch(workspace, name, true, openInstruction(workspace, name).sha256!);
  if (change === "edited") writeFileSync(file, "Run the other tests.");
  else {
    renameSync(file, join(root, "old"));
    if (change === "linked") symlinkSync("old", file);
  }
  expect(plan.run).toThrowError(expect.objectContaining({ status: 409, code: "FILE_CHANGED" }));
});

test("an instruction above the folder must have just one name on disk", () => {
  linkSync(file, join(root, "another"));
  expect(aboveFiles(workspace)).toMatchObject([{ name, state: "unreadable", content: "", sha256: null }]);
});
