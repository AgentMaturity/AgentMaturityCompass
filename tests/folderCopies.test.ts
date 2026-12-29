import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { Readable } from "node:stream";
import { handleCopiesRoute } from "../src/api/copiesRouter.js";
import { IN_COPY } from "../src/cli/copyOption.js";
import { checksInTerminal } from "../src/setup/chat-commands/checks.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { commitInTerminal } from "../src/setup/chat-commands/commit.js";
import { diff } from "../src/setup/chat-commands/diff.js";
import { pr } from "../src/setup/chat-commands/pullRequest.js";
import { withItsChange } from "../src/skills/ready/change.js";
import { prepareSkillTurn } from "../src/skills/skillTurn.js";
import * as copyFolder from "../src/studio/chatCopyFolder.js";
import * as drafts from "../src/studio/chatDraft.js";
import { copiesOperations } from "../src/studio/copiesOpenapi.js";
import { StepRefusal } from "../src/studio/localOwner.js";
import type { NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";
import * as fenced from "../src/toolhub/fencedGit.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";
import { openLedger } from "../src/ledger/ledger.js";
import { setMode } from "../src/mode/mode.js";
import * as audit from "../src/ops/audit.js";
import type { SandboxBackend } from "../src/sandbox/sandboxTypes.js";
import { SessionService } from "../src/session/sessionService.js";
import { assertNobodyIn } from "../src/session/sessionRewind.js";
import { placeInCopy } from "../src/session/chatCopyRow.js";
import { rewindActor } from "../src/session/sessionRewindApply.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { COPIES, copyTop } from "../src/toolhub/copyPlaces.js";
import { onlyInCopy, removeCopy, takeOver, workInCopy } from "../src/toolhub/copyResult.js";
import { baseOf, copyStands, listCopies, makeCopy, whyNoCopy } from "../src/toolhub/folderCopy.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initWorkspace } from "../src/workspace.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-copies-")));
const workspace = join(root, "project"), by = rewindActor();
const backend: SandboxBackend = { kind: "seatbelt", available: () => ({ ok: true }), async run(command, cwd, policy) {
  const done = spawnSync(command[0]!, command.slice(1), { cwd, encoding: "utf8" });
  return { confined: true, backend: "seatbelt", failure: null, exitCode: done.status, timedOut: false, stdout: done.stdout, stderr: done.stderr, writableRoots: policy.writableRoots };
} };
const git = (...args: string[]) => execFileSync("git", args, { cwd: workspace, encoding: "utf8" }).trim();
const make = (name?: string) => makeCopy(workspace, by, name, { backend });
const yes = async () => true;
const rows = () => {
  const ledger = openLedger(workspace);
  try { return ledger.getAllEvents().filter(row => row.meta_json.includes("FOLDER_COPY_")).map(row => JSON.parse(row.meta_json).auditType as string); }
  finally { ledger.close(); }
};

beforeAll(() => {
  clearAgentMarkersForTest();
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "copy-fixture");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", startingRules: true });
  initToolsConfig(workspace, startingToolsConfig());
  git("init", "-q", ".");
  git("config", "user.name", "Copy fixture");
  git("config", "user.email", "copy@example.test");
  for (const file of ["menu", "old"]) writeFileSync(join(workspace, file), "one\n");
  git("add", "--", "menu", "old");
  git("commit", "-qm", "First");
});
afterEach(() => {
  vi.restoreAllMocks();
  if (existsSync(join(workspace, COPIES))) expect(readdirSync(join(workspace, COPIES)).filter(file => file.endsWith(".patch"))).toEqual([]);
});
afterAll(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

test("copying needs a local Git folder with a first commit", async () => {
  const empty = join(root, "empty");
  mkdirSync(empty);
  expect(whyNoCopy(empty)).toMatch(/needs Git/);
  writeFileSync(join(empty, ".git"), "gitdir: ../project/.git");
  expect(whyNoCopy(empty)).toMatch(/outside/);
  git("init", "-q", join(root, "first"));
  initWorkspace({ workspacePath: join(root, "first"), startingRules: true, trustBoundaryMode: "isolated" });
  initToolsConfig(join(root, "first"), startingToolsConfig());
  await expect(makeCopy(join(root, "first"), by, "one", { backend })).rejects.toThrow(/first commit/);
});

test("agent mode and a single writable directory keep work in the folder", () => {
  try {
    setMode(workspace, "agent");
    expect(whyNoCopy(workspace)).toMatch(/agent mode/);
    setMode(workspace, "owner");
    initToolsConfig(workspace, defaultToolsConfig());
    expect(whyNoCopy(workspace)).toMatch(/one place/);
  } finally { setMode(workspace, "owner"); initToolsConfig(workspace, startingToolsConfig()); }
});

test("a folder asks for Git only when its rules let a copy help", () => {
  const folder = join(root, "no-git");
  initWorkspace({ workspacePath: folder, startingRules: true, trustBoundaryMode: "isolated" });
  initToolsConfig(folder, startingToolsConfig());
  expect(whyNoCopy(folder)).toMatch(/needs Git/);
  initToolsConfig(folder, defaultToolsConfig());
  expect(whyNoCopy(folder)).toMatch(/one place/);
  expect(whyNoCopy(folder)).not.toMatch(/Git/);
});

test.each(["take", "remove", "Bad", "../other", "-bad", "x".repeat(41)])("the copy name %s is refused", async name => {
  await expect(make(name)).rejects.toThrow(/steps of|small letters/);
});

test.each([".agents", COPIES])("a file or link at %s stays untouched", async path => {
  const full = join(workspace, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, "mine");
  try {
    await expect(make("blocked")).rejects.toThrow(/Something else/);
    expect(readFileSync(full, "utf8")).toBe("mine");
    rmSync(full);
    symlinkSync(root, full, "dir");
    await expect(make("blocked")).rejects.toThrow(/Something else/);
    expect(existsSync(join(root, "copies"))).toBe(false);
    expect(realpathSync(full)).toBe(root);
  } finally { rmSync(full, { force: true }); }
});

test("a folder holds at most twenty copies", async () => {
  const names = Array.from({ length: 20 }, (_, i) => copyTop(workspace, "full-" + i));
  for (const path of names) mkdirSync(path, { recursive: true });
  try { await expect(make()).rejects.toThrow(/20 copies/); }
  finally { for (const path of names) rmSync(path, { recursive: true }); }
});

test("three simultaneous requests for one name make one signed copy", async () => {
  const before = rows().length;
  const results = await Promise.allSettled([make("shared"), make("shared"), make("shared")]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(rows().slice(before)).toEqual(["FOLDER_COPY_MADE"]);
  expect(await listCopies(workspace, { backend })).toContainEqual({ name: "shared", branch: "amc/shared", head: git("rev-parse", "HEAD") });
  expect(baseOf(workspace, "shared")).toBe(git("rev-parse", "HEAD"));
  await expect(make("shared")).rejects.toThrow(/already/);
});

test("signing is part of making the copy and its branch", async () => {
  vi.spyOn(audit, "appendOpsAuditEvent").mockImplementationOnce(() => { throw new Error("Cannot sign"); });
  await expect(make("unsigned")).rejects.toThrow(/Cannot sign/);
  expect(existsSync(copyTop(workspace, "unsigned"))).toBe(false);
  expect(git("for-each-ref", "refs/heads/amc/unsigned")).toBe("");
});

test("another person's folder stays where it is", async () => {
  const top = copyTop(workspace, "occupied");
  mkdirSync(top, { recursive: true });
  writeFileSync(join(top, "note"), "mine");
  await expect(make("occupied")).rejects.toThrow(/already/);
  expect(readFileSync(join(top, "note"), "utf8")).toBe("mine");
});

async function copy(name: string) {
  await make(name);
  const place = { workspace, name, backend }, top = copyTop(workspace, name);
  return { place, top, work: () => workInCopy(place), take: (mark: string) => takeOver(place, mark, undefined, yes) };
}

test("a stale preview or a clash leaves every file in place", async () => {
  const { top, work, take } = await copy("clash");
  writeFileSync(join(top, "also"), "new");
  const before = await work();
  writeFileSync(join(top, "menu"), "different\n");
  await expect(take(before.mark)).rejects.toThrow(/changed while/);
  writeFileSync(join(workspace, "menu"), "mine\n");
  try {
    await expect(take((await work()).mark)).rejects.toThrow(/Nothing was taken over/);
    expect(readFileSync(join(workspace, "menu"), "utf8")).toBe("mine\n");
    expect(existsSync(join(workspace, "also"))).toBe(false);
    expect(rows().slice(-2)).toEqual(["FOLDER_COPY_TAKE_OVER_INTENDED", "FOLDER_COPY_NOT_TAKEN_OVER"]);
  } finally { writeFileSync(join(workspace, "menu"), "one\n"); }
});

test.each(["link", ".vscode/tasks.json", ".amc/start"])("a protected change at %s stays in its copy", async path => {
  const { top, work, take } = await copy(path === "link" ? "link" : path.startsWith(".vscode") ? "tasks" : "start");
  if (path === "link") symlinkSync("menu", join(top, path));
  else {
    mkdirSync(join(top, path, ".."));
    writeFileSync(join(top, path), "never");
  }
  const preview = await work();
  if (path === ".amc/start") {
    expect(preview.files).toEqual([]);
    await expect(take(preview.mark)).rejects.toThrow(/has everything/);
  } else await expect(take(preview.mark)).rejects.toThrow(/link|start/);
  expect(existsSync(join(workspace, path))).toBe(false);
});

test("removal protects open and ignored work and keeps the branch", async () => {
  const { top, place } = await copy("clean");
  writeFileSync(join(top, "draft"), "open");
  await expect(removeCopy(place, undefined, yes)).rejects.toThrow(/in no commit, and you did not take them over yet: draft/);
  rmSync(join(top, "draft"));
  writeFileSync(join(workspace, ".git/info/exclude"), "ignored\n");
  writeFileSync(join(top, "ignored"), "mine");
  expect((await onlyInCopy(place)).leftOut).toContain("ignored");
  await expect(removeCopy(place, undefined, yes)).rejects.toThrow(/No commit takes/);
  rmSync(join(top, "ignored"));
  expect(await removeCopy(place, undefined, async () => false)).toBeNull();
  expect(copyStands(workspace, "clean")).toBe(true);
  await removeCopy(place, undefined, yes);
  expect(rows().slice(-2)).toEqual(["FOLDER_COPY_REMOVE_INTENDED", "FOLDER_COPY_REMOVED"]);
  expect(copyStands(workspace, "clean")).toBe(false);
  expect(git("rev-parse", "amc/clean")).toBe(git("rev-parse", "HEAD"));
  await expect(make("clean")).rejects.toThrow(/already/);
});

test("taking work twice compares with the last signed result and keeps keys apart", async () => {
  const { top, work, take, place } = await copy("work");
  writeFileSync(join(top, "menu"), "two\n");
  writeFileSync(join(top, "run"), "run\n", { mode: 0o755 });
  writeFileSync(join(top, "photo"), Buffer.from([0, 255, 1]));
  writeFileSync(join(top, ".env"), "fixture");
  rmSync(join(top, "old"));
  const preview = await work();
  expect(preview.stays).toContain(".env");
  expect(await takeOver(place, preview.mark, undefined, async () => false)).toBeNull();
  expect(await take(preview.mark)).toMatchObject({ files: 4 });
  expect(rows().slice(-2)).toEqual(["FOLDER_COPY_TAKE_OVER_INTENDED", "FOLDER_COPY_TAKEN_OVER"]);
  expect(readFileSync(join(workspace, "photo"))).toEqual(Buffer.from([0, 255, 1]));
  expect(statSync(join(workspace, "run")).mode & 0o111).toBeTruthy();
  expect(existsSync(join(workspace, "old"))).toBe(false);
  expect(existsSync(join(workspace, ".env"))).toBe(false);
  expect(readFileSync(join(workspace, "menu"), "utf8")).toBe("two\n");
  expect((await work()).files).toEqual([]);
  writeFileSync(join(top, "menu"), "three\n");
  expect(await take((await work()).mark)).toMatchObject({ files: 1 });
  expect(readFileSync(join(workspace, "menu"), "utf8")).toBe("three\n");
});

test("only an open chat of this copy holds up taking work, removal and Put back", async () => {
  const { top, place, work, take } = await copy("busy");
  const session = new SessionService(workspace);
  session.open({ agentId: "default", harnessVersion: "1", compositionDigest: "0".repeat(64), policyDigest: "0".repeat(64) });
  try {
    placeInCopy(session, "busy");
    expect(() => assertNobodyIn(workspace, "shared")).not.toThrow();
    expect(() => assertNobodyIn(workspace, "busy")).toThrow();
    await expect(removeCopy(place, undefined, yes)).rejects.toThrow(/still open/);
    writeFileSync(join(top, "draft"), "wait");
    await expect(take((await work()).mark)).rejects.toThrow(/still open/);
    expect(existsSync(join(workspace, "draft"))).toBe(false);
  } finally { session.disposeWithoutClosing(); }
});

test("removal leaves a copy on another branch in place", async () => {
  const { place, top } = await copy("changed");
  git("-C", top, "symbolic-ref", "HEAD", "refs/heads/another");
  await expect(removeCopy(place, undefined, yes)).rejects.toThrow(/another branch/);
  expect(copyStands(workspace, "changed")).toBe(true);
});

function useTestGit() {
  const gitIn = fenced.gitIn;
  vi.spyOn(fenced, "gitIn").mockImplementation((folder, options) => gitIn(folder, { ...options, backend }));
}

function copyRequests(name: string) {
  useTestGit();
  const chat = "a".repeat(64), password = "fixture";
  const confirm = vi.fn(async (value: string) => {
    if (value !== password) throw new StepRefusal(403, "PASSWORD_WRONG", "That is not your password.");
  });
  const owner = { userId: "person", username: "sam", confirm };
  const auth = { ...owner, nativeCsrfToken: "x", sessionAuthSource: "LOCAL_USER", roles: new Set(["OWNER"]) };
  const native = { principalId: "session:LOCAL_USER:person", demo: false, admissionActor: {}, currentAuth: () => auth, executionAllowed: () => true, owner };
  const descriptor = vi.spyOn(drafts, "personalChat").mockReturnValue({ folderCopy: name, pendingTurn: false } as NativeTaskDescriptor);
  const ask = async (step: string, body?: object) => {
    const path = "/api/v1/copies" + step, method = body ? "POST" : "GET";
    expect(copiesOperations()).toHaveProperty([path, method.toLowerCase()]);
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      url: path + (step === "/work" ? "?chat=" + chat : ""), method,
      socket: { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1", localPort: 1 },
      headers: { host: "127.0.0.1:1", origin: "http://127.0.0.1:1", "content-type": "application/json", "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": "x" }
    });
    let status = 200, text = "";
    const res = { setHeader: () => undefined, writeHead: (code: number) => { status = code; return res; },
      set statusCode(code: number) { status = code; }, end: (value: string) => { text = value; } };
    expect(await handleCopiesRoute(path, method, req as never, res as never, { workspace, nativeTasks: native as never })).toBe(true);
    return { status, body: JSON.parse(text) as { code?: string; data?: { mark?: string } } };
  };
  return { ask, chat, password, confirm, descriptor };
}

test("an agent whose own rules leave no copy is not asked for Git", async () => {
  const { ask } = copyRequests("orchard"), aside = join(root, "git-aside"), why = "This agent may use files in one folder only, so it cannot work in a copy.";
  const own = vi.spyOn(copyFolder, "whyNotInCopy").mockReturnValue(why);
  renameSync(join(workspace, ".git"), aside);
  try {
    expect(await ask("")).toMatchObject({ status: 200, body: { data: { why, copies: [] } } });
    own.mockReturnValue(null);
    expect(await ask("")).toMatchObject({ status: 200, body: { data: { why: expect.stringContaining("needs Git"), copies: [] } } });
  } finally { renameSync(aside, join(workspace, ".git")); }
});

test("the owner previews a copy and confirms each change with the password", async () => {
  const name = "orchard", { ask, chat, password, confirm, descriptor } = copyRequests(name);
  expect(await ask("", { name })).toMatchObject({ status: 201, body: { data: { name, branch: "amc/orchard" } } });
  expect(await ask("")).toMatchObject({ status: 200, body: { data: { copies: expect.arrayContaining([{ name, branch: "amc/orchard" }]) } } });
  descriptor.mockReturnValueOnce({ pendingTurn: false } as NativeTaskDescriptor);
  expect(await ask("/work")).toMatchObject({ status: 409, body: { code: "COPY_NONE" } });
  descriptor.mockReturnValueOnce({ folderCopy: name, pendingTurn: true, revision: 2 } as NativeTaskDescriptor);
  expect(await ask("/work")).toMatchObject({ status: 409, body: { code: "COPY_WORKING" } });
  const file = join(copyTop(workspace, name), "receipt");
  writeFileSync(file, "from the copy");
  const view = await ask("/work"), mark = view.body.data?.mark;
  expect(view).toMatchObject({ status: 200, body: { data: { open: ["receipt"], mark: expect.stringMatching(/^[a-f0-9]{64}$/) } } });
  for (const leave of [["unknown"], ["receipt"]]) {
    expect(await ask("/take-over", { chat, mark, leave, password })).toMatchObject({ status: 409, body: { code: "COPY_REFUSED" } });
  }
  expect(await ask("/take-over", { chat, mark, password: "wrong" })).toMatchObject({ status: 403, body: { code: "PASSWORD_WRONG" } });
  expect(existsSync(join(workspace, "receipt"))).toBe(false);
  expect(await ask("/take-over", { chat, mark, password })).toMatchObject({ status: 200, body: { data: { files: 1 } } });
  expect(readFileSync(join(workspace, "receipt"), "utf8")).toBe("from the copy");
  expect(await ask("/remove", { chat, password })).toMatchObject({ status: 409, body: { code: "COPY_REFUSED" } });
  git("-C", copyTop(workspace, name), "add", "receipt");
  git("-C", copyTop(workspace, name), "commit", "-qm", "Keep receipt");
  expect(await ask("/remove", { chat, password: "wrong" })).toMatchObject({ status: 403, body: { code: "PASSWORD_WRONG" } });
  expect(copyStands(workspace, name)).toBe(true);
  expect(await ask("/remove", { chat, password })).toMatchObject({ status: 200, body: { data: { branch: "amc/orchard" } } });
  expect(copyStands(workspace, name)).toBe(false);
  expect(confirm).toHaveBeenCalledTimes(4);
});

test("the terminal shows, reviews and commits only the work of the chat's copy", async () => {
  useTestGit();
  trustFolderForTest(workspace);
  const { top } = await copy("terminal");
  const session = new SessionService(workspace);
  session.open({ agentId: "default", harnessVersion: "1", compositionDigest: "0".repeat(64), policyDigest: "0".repeat(64) });
  const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  try {
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    placeInCopy(session, "terminal");

    const output: string[] = [], say = (line: string) => { output.push(line); };
    const view = { workspace, sessionId: session.sessionId, say, log: say, question: vi.fn().mockResolvedValueOnce("all").mockResolvedValueOnce("commit") };
    await diff.run("git", view as unknown as ChatCommandView);
    expect(output).toEqual(["Your folder has everything from terminal already."]);
    const unchanged = await withItsChange(prepareSkillTurn({ workspace, prompt: "/review git" }),
      { workspace, folder: true, chat: session.sessionId, folderCopy: "terminal" });
    expect(unchanged).toEqual({ ok: false, reason: "Nothing is new in this copy. Your folder has it all." });
    writeFileSync(join(top, "menu"), "in this copy only\n");
    await expect(checksInTerminal(view)).rejects.toThrow(IN_COPY);
    await expect(pr.run("", view as unknown as ChatCommandView)).rejects.toThrow(IN_COPY);
    await diff.run("git", view as unknown as ChatCommandView);
    expect(output.join("\n")).toContain("What is new in terminal");
    expect(output.join("\n")).toContain("in this copy only");
    const review = await withItsChange(prepareSkillTurn({ workspace, prompt: "/review git" }), { workspace, folder: true, chat: session.sessionId, folderCopy: "terminal" });
    expect(review).toMatchObject({ ok: true, prompt: expect.stringContaining("in this copy only") });
    const before = git("rev-parse", "HEAD");
    await commitInTerminal("Update menu", view, backend);
    expect(output.join("\n")).toContain("Nothing was sent anywhere.");
    expect(git("show", "amc/terminal:menu")).toBe("in this copy only");
    expect(git("rev-parse", "HEAD")).toBe(before);
  } finally {
    if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else Reflect.deleteProperty(process.stdin, "isTTY");
    session.disposeWithoutClosing();
  }
});

test("the copy reads Git settings with the project's file filters turned off", async () => {
  git("config", "filter.notes.clean", "cat");
  git("config", "filter.notes.required", "true");
  try {
    const read = await fenced.gitIn(workspace, { copy: "shared", backend });
    expect((await read("config", "--get", "filter.notes.clean")).text.trim()).toBe("");
    expect((await read("config", "--get", "filter.notes.required")).text.trim()).toBe("false");
    expect(git("config", "--get", "filter.notes.required")).toBe("true");
  } finally { git("config", "--remove-section", "filter.notes"); }
});

test("an owner sees the work already taken and what changed since before removing the copy", async () => {
  useTestGit();
  const name = "orchids", chat = "f".repeat(64), password = "fixture";
  const owner = { userId: "owner", username: "sam", confirm: vi.fn(async (word: string) => {
    if (word !== password) throw new StepRefusal(403, "PASSWORD_WRONG", "That is not your password.");
  }) };
  const auth = { ...owner, nativeCsrfToken: "x", sessionAuthSource: "LOCAL_USER", roles: new Set(["OWNER"]) };
  const native = { principalId: "session:LOCAL_USER:owner", demo: false, admissionActor: {}, currentAuth: () => auth, executionAllowed: () => true, owner };
  vi.spyOn(drafts, "personalChat").mockReturnValue({ folderCopy: name, pendingTurn: false } as NativeTaskDescriptor);
  const ask = async (step: string, body?: object) => {
    const path = "/api/v1/copies" + step, method = body ? "POST" : "GET";
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      url: path + (step === "/work" ? "?chat=" + chat : ""), method,
      socket: { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1", localPort: 1 },
      headers: { host: "127.0.0.1:1", origin: "http://127.0.0.1:1", "content-type": "application/json", "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": "x" }
    });
    let status = 200, text = "";
    const res = { setHeader: () => undefined, writeHead: (code: number) => { status = code; return res; },
      set statusCode(code: number) { status = code; }, end: (value: string) => { text = value; } };
    expect(await handleCopiesRoute(path, method, req as never, res as never, { workspace, nativeTasks: native as never })).toBe(true);
    return { status, body: JSON.parse(text) as { data?: { mark?: string; removeMark?: string } } };
  };
  expect(await ask("", { name, agentId: "default" })).toMatchObject({ status: 201, body: { data: { name } } });
  expect(await ask("")).toMatchObject({ status: 200, body: { data: { copies: expect.arrayContaining([{ name, branch: "amc/orchids" }]) } } });
  const file = "orchids.txt";
  writeFileSync(join(copyTop(workspace, name), file), "Tulip");
  const preview = await ask("/work");
  expect(preview).toMatchObject({ status: 200, body: { data: { open: [file], taken: [], since: [], leftOut: [], more: false } } });
  expect(await ask("/remove", { chat, password })).toMatchObject({ status: 409, body: { code: "COPY_REFUSED" } });
  expect(await ask("/take-over", { chat, password, mark: preview.body.data?.mark })).toMatchObject({ status: 200, body: { data: { files: 1 } } });
  writeFileSync(join(workspace, file), "Orchid");
  const read = await ask("/work");
  expect(read).toMatchObject({ status: 200, body: { data: { open: [], taken: [file], since: [file] } } });
  expect(await ask("/remove", { chat, password })).toMatchObject({ status: 409, body: { code: "COPY_REFUSED" } });
  expect(await ask("/remove", { chat, password, removeMark: read.body.data?.removeMark })).toMatchObject({ status: 200, body: { data: { branch: "amc/orchids" } } });
  expect(copyStands(workspace, name)).toBe(false);
  expect(readFileSync(join(workspace, file), "utf8")).toBe("Orchid");
});

import { readEventPayload } from "../src/session/eventPayload.js";

test.each(["new", "changed", "removed"])("leaving a %s file offers it again from the signed result", async kind => {
  const { top, work, place, take } = await copy("partial-" + kind);
  const path = kind === "new" ? "extra" : kind === "changed" ? "menu" : "old";
  const original = existsSync(join(workspace, path)) ? readFileSync(join(workspace, path)) : null;
  if (kind !== "new") writeFileSync(join(workspace, path), "one\n");
  const other = "included-" + kind;
  writeFileSync(join(top, other), "carry");
  if (kind === "removed") rmSync(join(top, path));
  else writeFileSync(join(top, path), "later");
  const prior = baseOf(workspace, place.name);
  try {
    const first = await takeOver(place, (await work()).mark, undefined, yes, [path]);
    expect(first?.files).toBe(1);
    expect(readFileSync(join(workspace, other), "utf8")).toBe("carry");
    if (kind === "new") expect(existsSync(join(workspace, path))).toBe(false);
    else expect(readFileSync(join(workspace, path), "utf8")).toBe("one\n");
    expect(baseOf(workspace, place.name)).not.toBe(prior);
    const ledger = openLedger(workspace);
    try {
      const records = ledger.getAllEvents().filter(row => row.meta_json.includes("FOLDER_COPY_TAKE")).slice(-2);
      expect(records).toHaveLength(2);
      for (const row of records) {
        const read = readEventPayload(workspace, row);
        expect(read.status).toBe("ok");
        if (read.status === "ok") expect(JSON.parse(read.bytes.toString("utf8"))).toMatchObject({ name: place.name, files: 1, left: 1 });
      }
    } finally { ledger.close(); }
    const next = await work();
    expect(next.files).toEqual([{ path, kind }]);
    expect(await take(next.mark)).toMatchObject({ files: 1 });
    expect((await work()).files).toEqual([]);
    if (kind === "removed") expect(existsSync(join(workspace, path))).toBe(false);
    else expect(readFileSync(join(workspace, path), "utf8")).toBe("later");
  } finally {
    if (original === null) rmSync(join(workspace, path), { force: true });
    else writeFileSync(join(workspace, path), original);
    rmSync(join(workspace, other), { force: true });
  }
});

test("a file list must match the preview and leave something to take", async () => {
  const { top, work, place } = await copy("selection");
  writeFileSync(join(top, "selected"), "text");
  const { mark } = await work();
  await expect(takeOver(place, mark, undefined, yes, ["unknown"])).rejects.toThrow(/changed while/);
  await expect(takeOver(place, mark, undefined, yes, ["selected"])).rejects.toThrow("Choose at least one file.");
  expect(existsSync(join(workspace, "selected"))).toBe(false);
});

test("a link stays in the copy while another file goes over", async () => {
  const { top, work, place, take } = await copy("leave-link");
  symlinkSync("menu", join(top, "shortcut"));
  writeFileSync(join(top, "regular"), "text");
  const { mark } = await work();
  await expect(take(mark)).rejects.toThrow(/link/);
  expect(await takeOver(place, mark, undefined, yes, ["shortcut"])).toMatchObject({ files: 1 });
  expect(existsSync(join(workspace, "shortcut"))).toBe(false);
  expect(readFileSync(join(workspace, "regular"), "utf8")).toBe("text");
});

test("an owner takes one file from a list with more than 300 others and leaves the rest in the copy", async () => {
  const name = "garden", { ask, chat, password, confirm } = copyRequests(name);
  expect((await ask("", { name })).status).toBe(201);
  const top = copyTop(workspace, name), leave = Array.from({ length: 301 }, (_, i) => "note-" + i);
  for (const path of [...leave, "wanted"]) writeFileSync(join(top, path), "in the garden");
  const preview = await ask("/work"), mark = preview.body.data?.mark;
  expect(preview).toMatchObject({ status: 200, body: { data: { more: false, files: expect.arrayContaining([{ path: "wanted", kind: "new" }]) } } });
  const take = (paths: string[]) => ask("/take-over", { chat, password, mark, leave: paths });
  expect(await take(Array.from({ length: 64_001 }, () => "a"))).toMatchObject({ status: 400, body: { code: "COPY_TOO_MANY",
    error: "Leave at most 64,000 files in the copy at a time." } });
  expect(await take([...leave, "not-listed"])).toMatchObject({ status: 409, body: { code: "COPY_REFUSED" } });
  expect(confirm).not.toHaveBeenCalled();
  expect(await take(leave)).toMatchObject({ status: 200, body: { data: { files: 1 } } });
  expect(confirm).toHaveBeenCalledOnce();
  expect(readFileSync(join(workspace, "wanted"), "utf8")).toBe("in the garden");
  expect(leave.every(path => existsSync(join(top, path)) && !existsSync(join(workspace, path)))).toBe(true);
});

test("a link that points elsewhere calls for a new review even when it stays in the copy", async () => {
  const { top, work, place } = await copy("review-link");
  const link = join(top, "pointer");
  symlinkSync("menu", link);
  writeFileSync(join(top, "recipe"), "text");
  const { mark } = await work();
  rmSync(link);
  symlinkSync("old", link);
  const confirm = vi.fn(yes);
  await expect(takeOver(place, mark, undefined, confirm, ["pointer"])).rejects.toThrow(/changed while/);
  expect(confirm).not.toHaveBeenCalled();
  expect(existsSync(join(workspace, "recipe"))).toBe(false);
});

test("a Git folder of its own stays in the copy while another file goes over", async () => {
  const { top, work, place, take } = await copy("leave-project");
  const project = join(top, "project");
  git("init", "-q", project);
  const commit = () => git("-C", project, "-c", "user.name=Copy fixture", "-c", "user.email=copy@example.test", "commit", "--allow-empty", "-qm", "Project");
  commit();
  writeFileSync(join(top, "order"), "text");
  const { mark } = await work();
  await expect(take(mark)).rejects.toThrow("This is a link or a Git folder of its own");
  commit();
  await expect(takeOver(place, mark, undefined, yes, ["project"])).rejects.toThrow(/changed while/);
  expect(await takeOver(place, (await work()).mark, undefined, yes, ["project"])).toMatchObject({ files: 1 });
  expect(existsSync(join(workspace, "project"))).toBe(false);
  expect(readFileSync(join(workspace, "order"), "utf8")).toBe("text");
  expect((await onlyInCopy(place)).open).toEqual(["project"]);
  await expect(removeCopy(place, undefined, yes)).rejects.toThrow(/not take them over yet: project/);
});

test("an owner can leave a new Git folder and a linked Git folder in the copy", async () => {
  const name = "projects", { ask, chat, password } = copyRequests(name);
  expect((await ask("", { name })).status).toBe(201);
  const top = copyTop(workspace, name), leave = ["empty", "linked"];
  git("init", "-q", join(top, "empty"));
  mkdirSync(join(top, "linked"));
  writeFileSync(join(top, "linked", ".git"), `gitdir: ${join(workspace, ".git")}\n`);
  writeFileSync(join(top, "invoice"), "ready");
  const { body } = await ask("/work"), calls = vi.spyOn(backend, "run");
  expect(await ask("/take-over", { chat, password, mark: body.data?.mark, leave })).toMatchObject({ status: 200, body: { data: { files: 1 } } });
  const added = calls.mock.calls.map(([command]) => command).filter(command => command.includes("-A"));
  expect(added.map(command => command.slice(command.lastIndexOf("--") + 1))).toEqual([["invoice"]]);
  expect(readFileSync(join(workspace, "invoice"), "utf8")).toBe("ready");
  for (const path of leave) {
    expect(existsSync(join(workspace, path))).toBe(false);
    expect(existsSync(join(top, path, ".git"))).toBe(true);
  }
  expect(await ask("/work")).toMatchObject({ body: { data: { open: leave } } });
});

test("a parent path cannot take over a file the owner left in the copy", async () => {
  const { top, work, place } = await copy("leave-child");
  rmSync(join(top, "menu"));
  mkdirSync(join(top, "menu"));
  writeFileSync(join(top, "menu", "later"), "stay");
  writeFileSync(join(top, "today"), "ready");
  const { mark } = await work();
  await expect(takeOver(place, mark, undefined, yes, ["menu/later"])).rejects.toThrow(/changed while/);
  expect(existsSync(join(workspace, "today"))).toBe(false);
  expect(readFileSync(join(top, "menu", "later"), "utf8")).toBe("stay");
});
