import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { commitWithoutName } from "../src/sandbox/commitName.js";
import { THIS_COMPUTER } from "../src/you/personalFile.js";

let workspace: string;
beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "commit-question-"));
  vi.stubEnv("AMC_HOME", join(workspace, "local"));
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(workspace, { recursive: true, force: true }); });

test("only an actual Git commit asks for a missing name", () => {
  const asks = (command: string) => commitWithoutName(workspace, THIS_COMPUTER, command);
  expect(asks("git commit -m Update")).toBe(true);
  expect(asks("git -C . commit -m Update")).toBe(true);
  expect(asks("echo 'git commit'")).toBe(false);
  expect(asks("git log --grep commit")).toBe(false);
  expect(asks("git commit-tree -h")).toBe(false);
  expect(asks("git -c user.email=robin@example.org commit -m Update")).toBe(false);
});
