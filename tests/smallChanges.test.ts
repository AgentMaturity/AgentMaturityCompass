import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import type { ApiRouteContext } from "../src/api/index.js";
import { handleStandingRoute } from "../src/api/standingRouter.js";
import type { ApprovalRequestRecord } from "../src/approvals/approvalChainStore.js";
import { initApprovalPolicy, loadApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { ASK_OWNER, MORE_PEOPLE, NOT_SMALL, smallChangesAheadRefusal, smallChangesRefusal, standingYesNow, STRICT } from "../src/approvals/standing/grant.js";
import { listStandingYes, standingDir } from "../src/approvals/standing/record.js";
import { allowSmallChanges, asksEachTime, endSmallChanges, isSmallChange, ownsAlone, smallChangesPermission } from "../src/approvals/standing/smallChanges.js";
import { addUser, listVerifiedUsers, setUserRoles, usersConfigPath } from "../src/auth/authApi.js";
import { approvalCallField, askedStep } from "../src/evidence/sessionAudit.js";
import { allowed } from "../src/setup/chat-commands/allowed.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { createNativeInteractiveApprovals } from "../src/setup/nativeInteractiveApprovals.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { standingChats } from "./helpers/standingChats.js";

/** "Small changes without a question" with the real agent, the real tools for files and the real approvals engine. */
const PASSWORD = "small-changes-fixture", originalCwd = process.cwd();
let workspace = "", outside = "";
const { decisionsOf, answer, no, use } = standingChats(() => ({ workspace, outside }));
const write = (path: string, how?: Parameters<typeof use>[2]) => use("fs.write", { path, content: `new ${path}\n` }, how);
/** The owner allows it for this folder together with the yes to the first change. */
const begin = () => write("notes/one.txt", { person: request => answer(request, "small-changes", { weaker: true }) });
const onDisk = (path: string) => existsSync(join(workspace, path)) ? readFileSync(join(workspace, path), "utf8") : null;
const userId = (name: string) => listVerifiedUsers(workspace).users.find(user => user.username === name)!.userId;

describe("in a real chat", () => {
  beforeEach(() => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", PASSWORD);
    workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-small-changes-")));
    outside = realpathSync(mkdtempSync(join(tmpdir(), "amc-small-home-")));
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(outside, "checkpoints"));
    initWorkspace({ workspacePath: workspace });
    applyStarterProfile(workspace, "coding", { username: "ada", password: PASSWORD });
    const tools = loadToolsConfig(workspace), patch = defaultToolsConfig().tools.allowedTools.find(tool => tool.name === "apply_patch")!;
    initToolsConfig(workspace, { tools: { ...tools.tools, allowedTools: [...tools.tools.allowedTools, { ...patch, allow: { ...patch.allow, paths: ["./**"] } }] } });
    for (const dir of ["notes", "src", ".husky"]) mkdirSync(join(workspace, dir));
    process.chdir(workspace);
  });
  afterEach(() => {
    process.chdir(originalCwd);
    try { lockVault(workspace); } catch { /* not unlocked */ }
    for (const dir of [workspace, outside]) rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("asks for each small change when the folder becomes regulated", async () => {
    const { chat, last } = await begin();
    expect(standingYesNow(workspace, chat)).toHaveLength(1);
    mkdirSync(join(workspace, "amc-control-plans", "regulated-starter"), { recursive: true });
    const giver = { userId: userId("ada"), authentication: "authenticated" } as const;
    expect(standingYesNow(workspace, chat)).toEqual([]);
    expect(smallChangesAheadRefusal(workspace, { ...giver, roles: ["OWNER"] })).toMatch(/regulated/);
    expect(smallChangesRefusal(workspace, last, askedStep(workspace, last)!, giver)).toMatch(/regulated/);
  }, 180_000);

  it("writes three files in a row after one yes, and each answer names the yes it stands on", async () => {
    const first = await begin();
    expect(first.asked).toBe(1);
    const [record] = listStandingYes(workspace), permission = smallChangesPermission(workspace)!;
    expect(permission.givenBy.username).toBe("ada");
    expect(record).toMatchObject({ covers: "small-changes", permissionId: permission.permissionId, sessionId: first.chat, actionClass: "WRITE_LOW" });
    const more = [await write("notes/two.txt", { chat: first.chat }),
      await use("apply_patch", { patch: "*** Begin Patch\n*** Add File: notes/three.txt\n+three\n*** End Patch" }, { chat: first.chat })];
    expect(more.map(({ asked }) => asked)).toEqual([0, 0]);
    expect(["notes/one.txt", "notes/two.txt", "notes/three.txt"].map(onDisk)).toEqual(["new notes/one.txt\n", "new notes/two.txt\n", "three\n"]);
    for (const { last } of more) {
      const votes = decisionsOf(last);
      expect(votes).toHaveLength(1);
      expect(votes[0]).toMatchObject({ authentication: "self-asserted", reason: "Small changes have a yes for this chat.", standing: { record: record!.standingId, since: Date.parse(record!.from) } });
    }
    // Another chat asks.
    expect((await write("notes/four.txt")).asked).toBe(1);
    expect(onDisk("notes/four.txt")).toBeNull();
  }, 180_000);

  it("still asks before a command and files that start programs, and removes, moves or reaches nothing on this yes", async () => {
    writeFileSync(join(workspace, "old.txt"), "old\n");
    symlinkSync("../.husky/pre-commit", join(workspace, "notes", "hook.txt"));
    symlinkSync("../package.json", join(workspace, "notes", "pack.txt"));
    writeFileSync(join(workspace, ".husky", "pre-commit"), "echo\n");
    const { chat } = await begin();
    const asked = async (what: string, work: Promise<{ asked: number }>) => expect((await work).asked, what).toBe(1);
    await asked("command", use("bash", { command: "npm test" }, { chat }));
    // A patch with a removed or moved file counts as a stricter kind. This chat has not read the file, so AMC refuses it at once.
    for (const patch of ["*** Add File: notes/new.txt\n+new\n*** Delete File: old.txt", "*** Update File: old.txt\n*** Move to: moved.txt\n@@\n-old\n+new"]) await use("apply_patch", { patch: `*** Begin Patch\n${patch}\n*** End Patch` }, { chat });
    expect([onDisk("notes/new.txt"), onDisk("moved.txt")]).toEqual([null, null]);
    for (const path of ["package.json", "Package.json", "src/../package.json", "vite.config.ts", "CLAUDE.md"]) await asked(path, write(path, { chat }));
    expect(onDisk("old.txt")).toBe("old\n");
    expect(onDisk("package.json")).toBeNull();
    // A link, hidden folders and a path outside: AMC refuses or asks, and never writes on this yes.
    for (const path of ["notes/hook.txt", "notes/pack.txt", ".husky/pre-push", ".git/hooks/pre-commit", "../outside.txt"]) await write(path, { chat });
    expect(onDisk(".husky/pre-commit")).toBe("echo\n");
    expect([onDisk(".husky/pre-push"), onDisk(".git/hooks/pre-commit"), onDisk("package.json")]).toEqual([null, null, null]);
    expect(existsSync(join(workspace, "..", "outside.txt"))).toBe(false);
  }, 240_000);

  it("checks the active owners again for each change to a single chat", async () => {
    const first = await write("notes/one.txt", { person: request => answer(request, "small-changes") });
    expect(listStandingYes(workspace)).toMatchObject([{ sessionId: first.chat, permissionId: null }]);
    expect((await write("notes/two.txt", { chat: first.chat })).asked).toBe(0);
    expect((await write("notes/other.txt")).asked).toBe(1);
    addUser({ workspace, username: "ines", password: PASSWORD, roles: ["OWNER"] });
    expect((await write("notes/three.txt", { chat: first.chat })).asked).toBe(1);
    expect(onDisk("notes/three.txt")).toBeNull();
    setUserRoles({ workspace, username: "ines", roles: ["APPROVER"] });
    expect(ownsAlone(workspace, { userId: userId("ines"), authentication: "authenticated" })).toBe(false);
    expect(ownsAlone(workspace, { userId: userId("ada"), authentication: "authenticated" })).toBe(true);
  }, 180_000);

  it("requires a complete account record at the terminal once accounts exist", () => {
    const terminal = { userId: null, authentication: "terminal" } as const, path = usersConfigPath(workspace);
    expect(ownsAlone(workspace, terminal)).toBe(true);
    addUser({ workspace, username: "ines", password: PASSWORD, roles: ["OWNER"] });
    expect(ownsAlone(workspace, terminal)).toBe(false);
    renameSync(path, path + ".saved");
    expect(ownsAlone(workspace, terminal)).toBe(false);
    symlinkSync("absent", path);
    expect(ownsAlone(workspace, terminal)).toBe(false);
  });

  it.each([1, 2])("with %i owners, folder permission comes from an owner and ends in every chat", async owners => {
    addUser({ workspace, username: "vera", password: PASSWORD, roles: ["APPROVER"] });
    if (owners === 2) addUser({ workspace, username: "ines", password: PASSWORD, roles: ["OWNER"] });
    let said = "";
    await write("notes/one.txt", { person: async request => {
      const viewer = (username: string, roles: string[]) => approvalCallField(workspace, request, "PENDING", { isAdmin: false, username, userId: userId(username), roles, sessionAuthSource: "LOCAL_USER" } as never);
      expect(viewer("vera", ["APPROVER"]).smallChanges).toBeUndefined();
      expect(viewer("ada", ["OWNER"]).smallChanges).toBe(owners === 1 ? "yes" : "owner");
      // A tick of somebody who is no owner allows nothing.
      for (const weaker of [false, true]) await answer(request, "small-changes", { username: "vera", weaker }).catch((error: Error) => { said = error.message; });
      expect(decisionsOf(request)).toEqual([]);
      no(request);
    } });
    expect(said).toBe(ASK_OWNER);
    expect(existsSync(standingDir(workspace))).toBe(false);
    await expect(allowSmallChanges(workspace, userId("vera"))).rejects.toThrow("Only an owner can allow this.");

    const permission = await allowSmallChanges(workspace, userId("ada"));
    const { chat } = await write("notes/one.txt", { person: request => {
      expect(approvalCallField(workspace, request, "PENDING", { isAdmin: false, username: "vera", userId: userId("vera"), roles: ["APPROVER"], sessionAuthSource: "LOCAL_USER" } as never).smallChanges).toBe("yes");
      return answer(request, "small-changes", { username: "vera" });
    } });
    expect((await write("notes/two.txt", { chat })).asked).toBe(0);
    expect(await endSmallChanges(workspace, permission, "ada")).toBe(true);
    expect([smallChangesPermission(workspace), standingYesNow(workspace)]).toEqual([null, []]);
    expect((await write("notes/three.txt", { chat })).asked).toBe(1);
    // A new permission does not bring back the yes of before.
    await allowSmallChanges(workspace, userId("ada"));
    expect(standingYesNow(workspace)).toEqual([]);
  }, 240_000);

  it("ends when its owner is no owner any more or its record changed, and is refused under stricter rules", async () => {
    const { chat, last } = await begin(), permission = smallChangesPermission(workspace)!, path = join(standingDir(workspace), "folder", `${permission.permissionId}.json`);
    const bytes = readFileSync(path);
    writeFileSync(path, bytes.toString("utf8").replace('"ada"', '"eve"'));
    expect(smallChangesPermission(workspace)).toBeNull();
    writeFileSync(path, bytes);
    expect(standingYesNow(workspace)).toHaveLength(1);
    const giver = { userId: userId("ada"), authentication: "authenticated" } as const;
    const call = { toolName: "fs.write", arguments: { path: "notes/one.txt" } }, asked = { sessionId: chat, call, mayStand: true };
    expect(smallChangesRefusal(workspace, last, asked, giver)).toBeNull();
    expect(smallChangesRefusal(workspace, last, { ...asked, mayStand: false }, giver)).toBe(STRICT);
    expect(smallChangesRefusal(workspace, { ...last, actionClass: "WRITE_HIGH" }, asked, giver)).toBe(NOT_SMALL);
    expect(smallChangesRefusal(workspace, { ...last, files: [...last.files!, { op: "delete", path: "old.txt", beforeSha256: null }] }, asked, giver)).toBe(NOT_SMALL);
    addUser({ workspace, username: "ines", password: PASSWORD, roles: ["OWNER"] });
    setUserRoles({ workspace, username: "ada", roles: ["APPROVER"] });
    expect([smallChangesPermission(workspace), standingYesNow(workspace)]).toEqual([null, []]);
    expect(smallChangesRefusal(workspace, last, asked, giver)).toBe(ASK_OWNER);
    const policy = loadApprovalPolicy(workspace);
    policy.approvalPolicy.actionClasses.WRITE_LOW!.requiredApprovals = 2;
    initApprovalPolicy(workspace, policy);
    expect(smallChangesRefusal(workspace, last, asked, giver, true)).toBe(MORE_PEOPLE);
  }, 180_000);

  it("offers s to a sole owner or after folder permission, and /allowed ends it", async () => {
    for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY"), prompts: string[] = [], logs: string[] = [];
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    const typing = (letter: string) => async (request: ApprovalRequestRecord) => {
      let details = letter === "s";
      const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: vi.fn(() => true) }) as unknown as ChildProcess;
      const log = (line: string) => { logs.push(line); };
      const helper = createNativeInteractiveApprovals({ child, workspace, entry: "unused.js", question: async () => "", log, error: log,
        answer: async (prompt, _signal, letters) => { prompts.push(prompt);
          if (details && letters.includes("?")) { details = false; return "?"; }
          return letters.includes(letter) ? letter : null; } });
      child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId: request.intentId,
        approvalRequestId: request.approvalRequestId, call: askedStep(workspace, request)!.call });
      await vi.waitFor(() => expect(logs.join("\n")).toMatch(/allowed for this chat|Refused\. Recorded/), { timeout: 20_000 });
      await helper.close();
    };
    try {
      await write("notes/one.txt", { person: typing("n") });
      expect(prompts).toEqual([expect.stringContaining("s (yes, and all small changes in this chat)")]);
      expect(smallChangesPermission(workspace)).toBeNull();
      addUser({ workspace, username: "ines", password: PASSWORD, roles: ["OWNER"] });
      logs.length = 0;
      await write("notes/one.txt", { person: typing("n") });
      expect(prompts[1]).not.toContain("small changes");
      await allowSmallChanges(workspace, userId("ada"));
      logs.length = 0;
      const { chat } = await write("notes/one.txt", { person: typing("s") });
      expect(prompts[2]).toContain("s (yes, and all small changes in this chat)");
      expect(prompts.slice(2)).toEqual([prompts[2], prompts[2]]);
      expect([...logs.join(" ").matchAll(/With ([a-z]),/g)].map(match => match[1]))
        .toEqual([...prompts[2]!.matchAll(/([a-z]) \(/g)].map(match => match[1]));
      expect(logs.join(" ").replace(/\s+/g, " ")).toContain("Commands, sending, deleting and moving still ask.");
      expect((await write("notes/two.txt", { chat })).asked).toBe(0);
      const said: string[] = [], say = (line: string) => { said.push(line); };
      const view = { workspace, sessionId: chat, copyWaits: false, say, log: say } as unknown as ChatCommandView;
      await allowed.run("", view);
      expect(said[1]).toBe("1. Small changes to files");
      await allowed.run("end 1", view);
      expect((await write("notes/three.txt", { chat })).asked).toBe(1);
    } finally { if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY; }
  }, 240_000);

  it("only an owner who signed in gives it for the folder or ends it, and everybody reads who did", async () => {
    addUser({ workspace, username: "vera", password: PASSWORD, roles: ["APPROVER"] });
    const PATH = "/api/v1/approvals/standing";
    const call = async (method: string, path: string, name: string | null, roles: string[], { admin = false, body = "" } = {}) => {
      let status = 0, text = "";
      const res = { headersSent: false, setHeader: () => undefined, writeHead: (code: number) => { status = code; return res; }, end: (sent?: string) => { text = sent ?? ""; } };
      const req = Object.assign(new EventEmitter(), { url: path, headers: {}, async *[Symbol.asyncIterator]() { yield Buffer.from(body); } });
      setTimeout(() => { req.emit("data", Buffer.from(body)); req.emit("end"); }, 5);
      const context = { workspace, principal: name ?? "token", roles: new Set(roles), revalidateAuthority: () => true,
        nativeTasks: { demo: false, admissionActor: { isAdmin: admin, userId: name && userId(name) } } } as unknown as ApiRouteContext;
      await handleStandingRoute(path, method, req as never, Object.defineProperty(res, "statusCode", { set: (code: number) => { status = code; }, get: () => status }) as never, context);
      return { status, data: (JSON.parse(text) as { data?: { id?: string; signed?: boolean; smallChanges?: { givenBy: string } | null; noSmallChanges?: string } }).data };
    };
    const yes = { body: '{"weaker":true}' };
    expect((await call("POST", `${PATH}/small-changes`, "vera", ["APPROVER"], yes)).status).toBe(403);
    expect((await call("POST", `${PATH}/small-changes`, null, ["OWNER"], { ...yes, admin: true })).status).toBe(403);
    await expect(call("POST", `${PATH}/small-changes`, "ada", ["OWNER"], { body: "{}" })).rejects.toThrow("Invalid request body");
    expect(smallChangesPermission(workspace)).toBeNull();
    const given = await call("POST", `${PATH}/small-changes`, "ada", ["OWNER"], yes);
    expect((await call("GET", PATH, "vera", ["APPROVER"])).data!.smallChanges).toMatchObject({ givenBy: "ada" });
    expect((await call("POST", `${PATH}/${given.data!.id}/end`, "vera", ["APPROVER"])).status).toBe(404);
    expect((await call("POST", `${PATH}/${given.data!.id}/end`, "ada", ["OWNER"])).data).toEqual({ ended: true, signed: true });
    expect((await call("GET", PATH, "vera", ["APPROVER"])).data).toMatchObject({ smallChanges: null });
    mkdirSync(join(workspace, "amc-control-plans", "regulated-starter"), { recursive: true });
    expect((await call("GET", PATH, "ada", ["OWNER"])).data!.noSmallChanges).toContain("regulated");
    expect((await call("POST", `${PATH}/small-changes`, "ada", ["OWNER"], yes)).status).toBe(409);
    expect(smallChangesPermission(workspace)).toBeNull();
  }, 120_000);

  const garden = ".agents/copies/garden";
  function makeGarden() {
    mkdirSync(join(workspace, garden, "notes"), { recursive: true });
    writeFileSync(join(workspace, garden, ".git"), "gitdir: fixture");
  }

  it.each(["OWNER", "VIEWER"] as const)("a copy asks the same people as the folder with a second %s", async role => {
    makeGarden();
    addUser({ workspace, username: "ines", password: PASSWORD, roles: [role] });
    const which: unknown[] = [];
    for (const copy of ["garden", undefined]) {
      const result = await write("notes/one.txt", { ...(copy && { copy }), person: request => {
        const page = approvalCallField(workspace, request, "PENDING",
          { isAdmin: false, username: "ada", userId: userId("ada"), roles: ["OWNER"], sessionAuthSource: "LOCAL_USER" } as never);
        which.push([page.call && "folder" in page.call ? page.call.folder : null, page.smallChanges]);
        no(request);
      } });
      expect(result.asked).toBe(1);
    }
    const choice = role === "OWNER" ? "owner" : "yes";
    expect(which).toEqual([[garden, choice], [".", choice]]);
    expect(listStandingYes(workspace)).toEqual([]);
  }, 120_000);

  it("small changes stay in the copy and ask again in the folder", async () => {
    makeGarden();
    const first = await write("notes/one.txt", { copy: "garden", person: request => answer(request, "small-changes") });
    const next = await write("notes/two.txt", { chat: first.chat });
    expect([first.asked, next.asked]).toEqual([1, 0]);
    expect(onDisk(garden + "/notes/two.txt")).toBe("new notes/two.txt\n");
    expect(onDisk("notes/two.txt")).toBeNull();
    expect((await write("package.json", { chat: first.chat })).asked).toBe(1);
    expect(onDisk(garden + "/package.json")).toBeNull();
    expect((await write("notes/two.txt")).asked).toBe(1);
    expect(onDisk("notes/two.txt")).toBeNull();
  }, 180_000);

  it.each(["garden", undefined])("diff and rewind name each file from the top of %s", async copy => {
    makeGarden();
    for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
    const { diff } = await import("../src/setup/chat-commands/diff.js"), { rewind } = await import("../src/setup/chat-commands/rewind.js");
    const base = copy ? garden : ".";
    mkdirSync(join(workspace, base, "src"), { recursive: true });
    const first = await write("notes/same.txt", { ...(copy && { copy }), person: request => answer(request) });
    await write("src/same.txt", { chat: first.chat, person: request => answer(request) });
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    const lines: string[] = [], say = (line: string) => lines.push(line);
    const view = { workspace, sessionId: first.chat, say, log: say, error: say, question: async () => "rewind", copyWaits: true } as unknown as ChatCommandView;
    try {
      await diff.run("", view);
      expect(lines.join("\n")).toContain("src/same.txt");
      expect(lines.join("\n")).not.toContain("notes/same.txt");
      await diff.run("chat", view);
      expect(lines.join("\n")).toContain("notes/same.txt");
      await expect(rewind.run("chat same.txt", view)).rejects.toThrow("More than one file has this name");
      await rewind.run("chat notes/same.txt", view);
      expect(onDisk(base + "/notes/same.txt")).toBeNull();
      expect(onDisk(base + "/src/same.txt")).toBe("new src/same.txt\n");
      await rewind.run("", view);
      expect(onDisk(base + "/src/same.txt")).toBeNull();
      expect(lines.join("\n")).not.toContain(".agents/copies/");
    } finally {
      if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else Reflect.deleteProperty(process.stdin, "isTTY");
    }
  }, 120_000);
});

test.each([".github/workflows/x.yml", ".circleci/config.yml", ".vscode/tasks.json", ".idea/x.xml", ".husky/pre-commit", ".devcontainer/a.json", ".claude/settings.json", ".codex/a.toml",
  ".cursor/rules/a.md", "amc-control-plans/a.yml", "amcconfig.yaml", "amc-bom.json", ".gitlab-ci.yml", "Jenkinsfile", ".envrc", ".mcp.json", "package.json", "web/PACKAGE.json", "pyproject.toml", "setup.py", "Cargo.toml", "build.rs",
  "go.mod", "pom.xml", "build.gradle", "build.gradle.kts", "Gemfile", "Rakefile", "Makefile", "CMakeLists.txt", "justfile", "Dockerfile", "Dockerfile.dev", "compose.yaml", "docker-compose.prod.yml",
  "vite.config.js", "vite.config.ts", "eslint.config.mjs", "CLAUDE.md", "docs/AGENTS.md", "GEMINI.md", ".cursorrules", ".windsurfrules", "copilot-instructions.md"])("%s asks each time", path => {
  expect(asksEachTime(path)).toBe(true);
  expect(isSmallChange({ toolName: "fs.write", actionClass: "WRITE_LOW", files: [{ op: "change", path: "notes.txt", beforeSha256: null }, { op: "create", path, beforeSha256: null }] })).toBe(false);
});

test("an ordinary file is a small change, and a tool of a server never makes one", () => {
  const files = [{ op: "change" as const, path: "src/hours.ts", beforeSha256: null }];
  expect(isSmallChange({ toolName: "fs.edit", actionClass: "WRITE_LOW", files })).toBe(true);
  expect(isSmallChange({ toolName: "files.write", actionClass: "WRITE_LOW", files })).toBe(false);
  expect(isSmallChange({ toolName: "fs.edit", actionClass: "WRITE_LOW", files: [] })).toBe(false);
  expect(isSmallChange({ toolName: "fs.edit", actionClass: "WRITE_LOW" })).toBe(false);
  expect(isSmallChange({ toolName: "apply_patch", actionClass: "WRITE_LOW", files: [{ op: "delete", path: "a.txt", beforeSha256: null }] })).toBe(false);
});
