import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { folderFields } from "../src/toolhub/folderFields.js";
import { closedFolder } from "../src/toolhub/openFolders.js";
import { folderTools } from "../src/tools/builtin/folderReadTool.js";
import { at, ownHome } from "./settings/home.js";

const policy = vi.hoisted(() => ({ valid: true, root: "" }));
vi.mock("../src/toolhub/toolhubValidators.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/toolhub/toolhubValidators.js")>(),
  loadVerifiedToolsConfigSnapshot: () => ({ signatureValid: policy.valid, config: { tools: { allowedTools: [
    { name: "folder_read", folders: [{ path: policy.root, agent: "worker" }] },
    { name: "fs.read", deny: { paths: ["**/private.txt"] } }
  ] } } })
}));
ownHome();

test("a folder grant names a plain, absolute, separate directory", () => {
  const accepts = (path: string) => folderFields.folders.safeParse([{ path, agent: "worker" }]).success;
  expect(accepts(at.project)).toBe(true);
  for (const path of ["relative", at.project + "/..", at.project + "\u202e"]) expect(accepts(path)).toBe(false);
  const child = join(at.project, "child");
  expect(closedFolder(at.project, child)).toMatch(/no folder/);
  mkdirSync(child);
  expect(closedFolder(at.project, child)).toMatch(/part of/);
  expect(closedFolder(child, at.project)).toMatch(/inside/);
  const link = join(at.project, "link");
  symlinkSync(child, link);
  expect(closedFolder(at.project, link)).toMatch(/open it again/);
  expect(closedFolder(at.project, at.home)).toMatch(/passwords/);
});

test("the reader enforces the agent, closed names and the current signature on every call", async () => {
  const workspace = join(at.project, "work"), root = join(at.project, "other");
  mkdirSync(workspace);
  mkdirSync(root);
  mkdirSync(join(root, "empty"));
  writeFileSync(join(root, "notes"), "first\nsecond\nthird");
  writeFileSync(join(root, "private.txt"), "hidden");
  policy.root = root;
  expect(folderTools(workspace, "other")).toEqual([]);
  const [tool] = folderTools(workspace, "worker");
  const read = (args: Record<string, unknown>) => tool!.body({ arguments: args, workspace, agentId: "worker", name: "folder_read",
    actionClass: "READ_ONLY", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", parentToken: null, token: "read", callId: "1", rootCallId: "1" });
  expect((await read({})).output).toContain("notes");
  expect((await read({ file: "empty" })).output).toMatch(/nothing to show/);
  expect((await read({ file: "notes", limit: 1, offset: 2 })).output).toContain("second");
  expect((await read({ file: "notes" })).output).toContain("third");
  expect((await read({ file: "private.txt" })).output).toMatch(/closed/);
  expect((await read({ file: "missing" })).output).toMatch(/no such file/);
  expect((await read({ file: "../work" })).ok).toBe(false);
  expect((await read({ folder: workspace })).output).toContain(root);
  expect((await read({ file: "notes", search: "second" })).output).toMatch(/Leave out file/);
  policy.valid = false;
  expect((await read({ file: "notes" })).output).toMatch(/No other folder/);
});
