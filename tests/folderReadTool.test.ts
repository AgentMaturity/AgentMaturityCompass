import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { folderFields } from "../src/toolhub/folderFields.js";
import { attachMentionedFiles } from "../src/setup/nativeChatInput.js";
import { closedFolder } from "../src/toolhub/openFolders.js";
import { folderTools } from "../src/tools/builtin/folderReadTool.js";
import { scanGrep, type GrepArgs } from "../src/tools/builtin/grepScan.js";
import { at, ownHome } from "./settings/home.js";

const policy = vi.hoisted(() => ({ valid: true, root: "" }));
vi.mock("../src/tools/builtin/searchTools.js", () => ({
  searchInWorker: async ({ workspace, args }: { workspace: string; args: GrepArgs }) => scanGrep(workspace, args)
}));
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
  mkdirSync(join(root, ".SsH"));
  writeFileSync(join(root, ".env"), "example");
  writeFileSync(join(root, "control\nname"), "second");
  symlinkSync(workspace, join(root, "elsewhere"));
  const listing = (await read({})).output;
  expect(listing).toContain("notes");
  expect.soft(listing).not.toMatch(/private.txt|\.SsH|\.env|elsewhere|control/);
  expect(await read({ search: "second|hidden|example" })).toMatchObject({ ok: true, output: "notes:2:second" });
  const unavailable = await read({ file: "unknown" });
  expect(unavailable.ok).toBe(false);
  for (const file of [".env", "private.txt", ".SsH", "elsewhere"]) expect.soft(await read({ file })).toEqual(unavailable);
  expect((await read({ file: "empty" })).output).toMatch(/nothing to show/);
  expect((await read({ file: "notes", limit: 1, offset: 2 })).output).toContain("second");
  expect((await read({ file: "notes" })).output).toContain("third");
  expect((await read({ file: "private.txt" })).output).toMatch(/closed/);
  expect((await read({ file: "missing" })).output).toMatch(/no such file/);
  expect((await read({ file: "../work" })).ok).toBe(false);
  expect((await read({ folder: workspace })).output).toContain(root);
  expect((await read({ file: "notes", search: "second" })).output).toMatch(/Leave out file/);
  renameSync(root, join(at.project, "moved"));
  expect.soft(await read({})).toEqual(unavailable);
  writeFileSync(root, "ordinary file");
  expect.soft(await read({})).toEqual(unavailable);
  policy.valid = false;
  expect((await read({ file: "notes" })).output).toMatch(/No other folder/);
});

test("a message takes the words of a file along from a folder that is open for its agent, and nothing else from there", () => {
  const workspace = join(at.project, "work"), root = join(at.project, "other");
  for (const folder of [workspace, root]) mkdirSync(folder);
  for (const name of ["port.txt", ".env", "shot.png"]) writeFileSync(join(root, name), "port 7070");
  Object.assign(policy, { root, valid: true });
  const send = (name: string, agent?: string) => attachMentionedFiles(workspace, "see @../other/" + name, [], new Set(), agent);
  expect(send("port.txt", "worker")).toMatchObject({ prompt: expect.stringContaining("port 7070"), refused: [] });
  const stays = (name: string, agent?: string) => {
    const { prompt, notes, pictures } = send(name, agent);
    expect([prompt, pictures], name).toEqual(["see @../other/" + name, []]);
    expect(notes[0], name).toMatch(/^Not attached/);
  };
  for (const name of [".env", "shot.png"]) stays(name, "worker");
  for (const agent of ["another", undefined]) stays("port.txt", agent);
  policy.valid = false;
  stays("port.txt", "worker");
});

test("both file options keep a neighbouring folder's media and closed names out of the question", () => {
  const workspace = join(at.project, "work"), root = join(at.project, "other");
  for (const folder of [workspace, root]) mkdirSync(folder);
  Object.assign(policy, { root, valid: true });
  for (const name of ["report.PDF", "shot.png", "private.txt", "plain.txt", ".ENV"]) writeFileSync(join(root, name), "example words");
  writeFileSync(join(root, "copy.txt"), "%PDF-1.4\ncontents");
  symlinkSync(join(root, "report.PDF"), join(root, "link.txt"));
  writeFileSync(join(at.project, "elsewhere"), "other words");
  symlinkSync(join(at.project, "elsewhere"), join(root, "away"));
  const file = (name: string) => attachMentionedFiles(workspace, "read", ["../other/" + name], undefined, "worker");
  for (const name of ["report.PDF:1", "shot.png:1", "link.txt", "copy.txt:2", "private.txt", ".ENV", "away"]) {
    expect.soft(file(name), name).toMatchObject({ prompt: "read", pictures: [], refused: [expect.stringContaining("Not attached")] });
    const mention = "read @../other/" + name;
    expect.soft(attachMentionedFiles(workspace, mention, [], undefined, "worker").prompt, name).toBe(mention);
  }
  expect(file("").prompt).not.toContain("private.txt");
  expect(file("plain.txt:1").prompt).toContain("example words");
  policy.valid = false;
  expect(file("plain.txt:1").prompt).toBe("read");
});
