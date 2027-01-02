import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { handleChangesRoute } from "../src/api/changesRouter.js";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import { isNativeStudioPath, isOwnerPath } from "../src/studio/nativeAdmission.js";
import { chatChanges, forPage, TOO_LONG } from "../src/studio/chatChanges.js";
import { bwrapBackend } from "../src/sandbox/bwrapBackend.js";
import { seatbeltNativeShell } from "../src/sandbox/seatbeltNativeShell.js";
import { changesOperations } from "../src/studio/changesOpenapi.js";
import { NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { turnsOf } from "../src/console/assets/chat/turns.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

/**
 * What the page "Changes" gets, on a real Studio: a chat of an operator, who is no owner, in which the made-up AI writes two
 * files after a yes. Who may read it, what the answer holds, and which words a refusal has.
 */
const FENCE = (process.platform === "darwin" ? seatbeltNativeShell() : bwrapBackend()).available().ok;
let f: PublicTaskFixture, chat = "";
/** What AMC said to each yes of the two owners. */
const said: number[][] = [];
const answers = new Set<string>();
const read = (query: string, options: Parameters<PublicTaskFixture["request"]>[1] = {}) => f.request(`/api/v1/changes?${query}`, { identity: "other", ...options });

async function finished(id: string): Promise<{ revision: number }> {
  for (const end = Date.now() + 60_000; ;) {
    const { body } = await f.request(f.taskPath(id) + "&cursor=0", { identity: "other" }), { task } = body.data;
    for (const { approvalRequestId } of task.approvals ?? []) {
      if (answers.has(approvalRequestId)) continue;
      answers.add(approvalRequestId);
      const statuses: number[] = [];
      said.push(statuses);
      for (const identity of ["ada", "grace"]) {
        const { status } = await f.request(`/approvals/${approvalRequestId}/approve?agentId=default`, { identity, body: { decision: "APPROVE_EXECUTE", reason: "fixture" } });
        statuses.push(status);
      }
    }
    if (["idle", "failed", "closed"].includes(task.state) && !task.pendingTurn) return task;
    if (Date.now() > end) throw new Error(`The chat did not end: ${JSON.stringify(task)}`);
    await new Promise((done) => setTimeout(done, 150));
  }
}
const write = (path: string, content: string) => JSON.stringify({ tool: "fs.write", arguments: { path, content } });

beforeAll(async () => {
  clearAgentMarkersForTest();
  f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, otherAsOperator: true });
  initToolsConfig(f.workspace, defaultToolsConfig());
  mkdirSync(join(f.workspace, "workspace", "output"), { recursive: true });
  const { digestSha256 } = loadVerifiedToolsConfigSnapshot(f.workspace);
  const started = await f.request("/api/v1/native-tasks", { identity: "other", body: { ...f.input(write("workspace/output/a.txt", "one\n<script>x</script>\n")), tools: "workspace", toolsDigest: digestSha256 } });
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  chat = String(started.body.data.taskId);
  const { revision } = await finished(chat);
  const next = await f.request(f.taskPath(chat, "turn"), { identity: "other", body: { clientRequestId: crypto.randomUUID(), expectedRevision: revision, prompt: write("workspace/output/b.txt", "two\n") } });
  expect(next.status, JSON.stringify(next.body)).toBeLessThan(300);
  await finished(chat);
}, 420_000);
afterAll(async () => { await f?.close(); }, 60_000);

test("the person of the chat reads the files of one answer and of the whole chat, with who stands behind them", async () => {
  const one = await read(`chat=${chat}&answer=1`);
  expect(one.status, JSON.stringify(one.body)).toBe(200);
  expect(one.body.data).toMatchObject({ answer: 1, otherSteps: 0, working: false, head: expect.stringMatching(/^[a-f0-9]{64}$/),
    files: [{ path: "workspace/output/a.txt", kind: "new", added: 2, removed: 0, text: "@@ -0,0 +1,2 @@\n+one\n+<script>x</script>", answers: [1] }],
    facts: [{ answer: 1, provider: "stub", checks: null, at: expect.any(Number) }] });
  expect(one.body.data.files[0].yes.map((yes: { name: string }) => yes.name)).toEqual(["fixture-ada"]);
  expect(said[0], "one yes was enough, so AMC took no second one").toEqual([200, 409]);
  expect(JSON.stringify(one.body)).not.toContain("calls");
  const whole = await read(`chat=${chat}`);
  expect(whole.body.data.files.map((file: { path: string; answers: number[] }) => [file.path, file.answers])).toEqual([["workspace/output/a.txt", [1]], ["workspace/output/b.txt", [2]]]);
  expect(f.observations.at(-1)).toMatchObject({ cacheControl: "no-store" });
}, 120_000);

test("the number of an answer is the one that the page gives to its question", async () => {
  const { task, events } = (await f.request(f.taskPath(chat) + "&cursor=0", { identity: "other" })).body.data;
  const turns = turnsOf(events, task);
  expect(turns.map(({ n }: { n: number }) => n)).toEqual([1, 2]);
  expect(turns[1].you).toContain("b.txt");
  expect((await read(`chat=${chat}&answer=${turns[1].n}`)).body.data.files.map(({ path }: { path: string }) => path)).toEqual(["workspace/output/b.txt"]);
}, 120_000);

test("a file of the folder opens in the program that the person chose, and only for the person of the chat", async () => {
  const open = (body: object, options = {}) => f.request("/api/v1/changes/open", { identity: "other", body: { chat, path: "workspace/output/a.txt", line: 2, ...body }, ...options });
  process.env.SSH_CONNECTION = "1"; // so that nothing opens on the computer of the tests
  try {
    expect(await open({})).toMatchObject({ status: 409, body: { code: "CHANGES_OPEN_ELSEWHERE", error: "Your editor runs on the other computer. Copy the path." } });
    for (const path of ["../x", "/etc/hosts", ".amc/vault"]) expect(await open({ path }), path).toMatchObject({ status: 409, body: { code: "CHANGES_OPEN_OUTSIDE", error: "This file is not in the folder of this chat." } });
    for (const odd of [{ line: 0 }, { line: 1.5 }, { line: "1" }, { path: "" }, { program: "sh" }]) expect((await open(odd)).status, JSON.stringify(odd)).toBe(400);
    expect(await open({}, { identity: "owner" })).toMatchObject({ status: 404 });
    expect((await open({}, { headers: { "x-amc-native-csrf": undefined } })).status).toBe(403);
    process.env.CLAUDECODE = "1";
    try { expect((await open({})).status).toBe(403); } finally { delete process.env.CLAUDECODE; }
  } finally { delete process.env.SSH_CONNECTION; }
}, 120_000);

test("the person of the chat lists, finds and reads the files of the folder, and nobody else does", async () => {
  writeFileSync(join(f.workspace, "workspace", "output", ".env"), "KEY=1");
  const list = (query = "", options = {}) => f.request(`/api/v1/changes/files?chat=${chat}${query}`, { identity: "other", ...options });
  const file = (path: string, options = {}) => f.request(`/api/v1/changes/files/text?chat=${chat}&path=${encodeURIComponent(path)}`, { identity: "other", ...options });
  const out = await list("&in=workspace/output");
  expect(out.status, JSON.stringify(out.body)).toBe(200);
  expect(out.body.data).toEqual({ in: "workspace/output", folderCopy: null, more: false, left: 1, entries: ["a.txt", "b.txt"].map((name) => ({ path: `workspace/output/${name}`, name, kind: "file", size: expect.any(Number), changed: true })) });
  // The search runs in its worker, as in the program that people have.
  expect((await list("&find=OUTPUT%20b.t")).body.data.entries).toEqual([{ path: "workspace/output/b.txt", name: "b.txt", kind: "file", size: null, changed: true }]);
  expect((await list("&in=workspace/output&hidden=1")).body.data.entries.map(({ name }: { name: string }) => name)).toEqual([".env", "a.txt", "b.txt"]);
  expect((await file("workspace/output/a.txt")).body.data).toEqual({ path: "workspace/output/a.txt", size: 23, text: "one\n<script>x</script>\n", why: null, closed: false });
  const keys = await file("workspace/output/.env");
  expect(keys.body.data).toMatchObject({ text: null, closed: true, why: "This file usually holds keys. AMC does not show it." });
  expect(JSON.stringify(keys.body)).not.toContain("KEY=1");
  for (const path of ["../x", "/etc/hosts", ".amc/tools.yaml"]) expect(await file(path), path).toMatchObject({ status: 409, body: { code: "CHANGES_FILES_OUTSIDE" } });
  expect((await list("&in=../..")).status).toBe(409);
  for (const odd of ["&hidden=2", "&in=a&in=b", "&more=1"]) expect((await list(odd)).status, odd).toBe(400);
  for (const identity of ["owner", "viewer", "nobody"]) for (const ask of [list("", { identity }), file("workspace/output/a.txt", { identity })]) expect((await ask).status, identity).toBeGreaterThanOrEqual(401);
}, 120_000);

test("nobody else reads it: another person, a program, or somebody at another computer", async () => {
  expect(await read(`chat=${chat}`, { identity: "owner" })).toMatchObject({ status: 404, body: { code: "CHAT_UNKNOWN" } });
  expect((await read(`chat=${chat}`, { identity: "viewer" })).status).toBe(403);
  expect((await read(`chat=${chat}`, { identity: "nobody" })).status).toBe(401);
  const far = await read(`chat=${chat}`, { headers: { forwarded: "for=127.0.0.1" } });
  expect(far).toMatchObject({ status: 403, body: { error: "Open AMC on the computer where it runs." } });
  process.env.CLAUDECODE = "1"; // the mark of a program that an AI started
  try { expect((await read(`chat=${chat}`)).status).toBe(403); } finally { delete process.env.CLAUDECODE; }
}, 120_000);

test("the reading addresses are the person's, not the owner's alone", () => {
  for (const path of ["/api/v1/changes", "/api/v1/changes/git"]) {
    expect([isNativeStudioPath(path), isOwnerPath(path), resolveApiRolePolicy(path, "GET")]).toEqual([true, false, { access: "operate", roles: ["OPERATOR", "OWNER"] }]);
  }
  expect(isNativeStudioPath("/api/v1/changes-of-others")).toBe(false);
});

test("an unknown chat, an unknown answer and an odd address get words, and nothing is written", async () => {
  expect(await read(`chat=${"0".repeat(64)}`)).toMatchObject({ status: 404, body: { code: "CHAT_UNKNOWN" } });
  expect(await read(`chat=${chat}&answer=9`)).toMatchObject({ status: 404, body: { error: "This chat has no answer 9. Open the chat again." } });
  for (const odd of ["", "chat=../x", `chat=${chat}&answer=0`, `chat=${chat}&chat=${chat}`, `chat=${chat}&more=1`]) expect((await read(odd)).status, odd).toBe(400);
  expect((await f.request("/api/v1/changes", { identity: "other", body: {} })).status).toBeGreaterThanOrEqual(400);
}, 120_000);

test("all open changes of the Git folder, or a sentence why there are none", async () => {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: f.workspace });
  const none = await f.request(`/api/v1/changes/git?chat=${chat}`, { identity: "other" });
  expect(none).toMatchObject({ status: 409, body: { code: "CHANGES_NO_GIT", error: "This folder is not a Git folder, or Git is not installed. Press Whole chat to see what this chat changed." } });
  git("init", "-q", "."); writeFileSync(join(f.workspace, ".gitignore"), "*\n!workspace\n!workspace/**\n!plan.txt\n");
  writeFileSync(join(f.workspace, "workspace", "mine.txt"), "by the person\n");
  writeFileSync(join(f.workspace, "plan.txt"), "not for this chat\n"); // the signed rules let an AI read in workspace/ alone
  const open = await f.request(`/api/v1/changes/git?chat=${chat}`, { identity: "other" });
  if (!FENCE) { expect(open).toMatchObject({ status: 409, body: { error: "AMC looks at Git only inside its fence, and there is none on this computer. Press Whole chat to see what this chat changed." } }); return; }
  expect(open.status, JSON.stringify(open.body)).toBe(200);
  const file = (path: string) => open.body.data.files.find((one: { path: string }) => one.path === path);
  expect(file("workspace/mine.txt")).toMatchObject({ kind: "new", text: "@@ -0,0 +1 @@\n+by the person" });
  expect(file("workspace/output/a.txt")).toMatchObject({ kind: "new", added: 2 });
  expect(file("plan.txt")).toMatchObject({ kind: "new", text: null, why: "The rules of this folder close this file." });
  expect(JSON.stringify(open.body)).not.toContain("not for this chat");
}, 120_000);

// The server above is the built program. These run the source, for what a big or a broken chat gives.
test("what is too long for the page keeps its name", () => {
  const file = { path: "a", kind: "new", added: 1, removed: 0, text: "+x", cut: false, edits: false, why: null, answers: [1] } as const;
  const many = forPage([{ ...file, text: "x".repeat(100_001) }, ...Array.from({ length: 300 }, () => file)]);
  expect(many[0]).toMatchObject({ path: "a", added: 1, text: null, why: TOO_LONG });
  expect(many[1]).toMatchObject({ text: "+x", why: null });
  expect(many[300]).toMatchObject({ text: null, why: TOO_LONG });
});

test("the same answers from the source, and the checked record behind them", async () => {
  const task = new NativeTaskDescriptors(f.workspace).read(chat)!;
  expect(chatChanges(f.workspace, task, 2)).toMatchObject({ answer: 2, files: [{ path: "workspace/output/b.txt", answers: [2] }], facts: [{ answer: 2, provider: "stub" }] });
  expect(chatChanges(f.workspace, { ...task, sessionId: null, pendingTurn: true })).toEqual({ answer: null, files: [], otherSteps: 0, facts: [], working: true, head: null, back: null });
  const refused = { kind: "hook", revision: 1, code: "AMC_NO_CHANGE_TO_SHOW" } as const;
  expect(chatChanges(f.workspace, { ...task, sessionId: null, pendingTurn: true, revision: 1, lastFailure: refused }).working, "nobody works on a refused question").toBe(false);
  expect(() => chatChanges(f.workspace, { ...task, sessionId: "gone" })).toThrow("AMC has no chat with this number in this folder.");
  expect(changesOperations()).toHaveProperty(["/api/v1/changes/git", "get"]);
  expect(readFileSync(join(f.workspace, "workspace", "output", "a.txt"), "utf8")).toBe("one\n<script>x</script>\n");
}, 120_000);

test("the route itself, for the person of the chat and for others", async () => {
  const task = new NativeTaskDescriptors(f.workspace).read(chat)!, userId = task.principalId.replace("session:LOCAL_USER:", "");
  const auth = { userId, username: "x", nativeCsrfToken: "x", sessionAuthSource: "LOCAL_USER", roles: new Set(["OPERATOR"]) };
  const native = (over = {}) => ({ principalId: task.principalId, demo: false, admissionActor: {}, currentAuth: () => ({ ...auth, ...over }) });
  const ask = async (url: string, nativeTasks: unknown = native(), path = "/api/v1/changes", sent?: object) => {
    const method = sent === undefined ? "GET" : "POST";
    const got = { status: 200, body: "" };
    const res = { setHeader: () => undefined, writeHead: (status: number) => { got.status = status; return res; }, end: (body: string) => { got.body = body; }, set statusCode(status: number) { got.status = status; } };
    const req = Object.assign(Readable.from(sent === undefined ? [] : [Buffer.from(JSON.stringify(sent))]), { url: `${path}?${url}`, method, headers: { host: "127.0.0.1:1", "content-type": "application/json", ...(sent && { origin: "http://127.0.0.1:1", "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": "x" }) }, socket: { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1", localPort: 1 } });
    const mine = await handleChangesRoute(path, method, req as never, res as never, { workspace: f.workspace, nativeTasks: nativeTasks as never });
    return { mine, status: got.status, body: got.body === "" ? null : JSON.parse(got.body) as { code?: string; error?: string; data?: { files: { path: string }[] } } };
  };
  expect((await ask(`chat=${chat}&answer=2`)).body?.data?.files.map(({ path }) => path)).toEqual(["workspace/output/b.txt"]);
  expect(await ask(`chat=${chat}&answer=7`)).toMatchObject({ status: 404, body: { code: "CHANGES_ANSWER_UNKNOWN" } });
  expect(await ask(`chat=${"0".repeat(64)}`)).toMatchObject({ status: 404, body: { code: "CHAT_UNKNOWN" } });
  expect(await ask("chat=x")).toMatchObject({ status: 400 });
  expect(await ask(`chat=${chat}`, undefined)).toMatchObject({ status: 200 });
  expect(await ask(`chat=${chat}`, null)).toMatchObject({ status: 403, body: { error: "Open AMC on the computer where it runs." } });
  expect(await ask(`chat=${chat}`, native({ sessionAuthSource: "WORKSPACE_ROUTER" }))).toMatchObject({ status: 403 });
  expect(await ask(`chat=${chat}&answer=1`, native(), "/api/v1/changes/git")).toMatchObject({ status: 409, body: { code: "CHAT_NO_FOLDER" } });
  const asOwner = (over = {}) => ({ ...native(), executionAllowed: () => true, owner: { userId, username: "x", confirm: () => Promise.reject(new Error("no password was asked for")) }, ...over });
  const path = "/api/v1/changes/pull-request";
  const shown = { chat, password: "x", host: "github.com", owner: "clinic", repository: "notes", commit: "b".repeat(40), branch: "week" };
  for (const odd of [{ extra: true }, { host: "other" }, { owner: "" }, { branch: "" }, { repository: "" }, { commit: "b".repeat(39) }, { commit: "G".repeat(40) }, { password: undefined }]) {
    expect(await ask("", asOwner(), path, { ...shown, ...odd }), JSON.stringify(odd)).toMatchObject({ status: 400 });
  }
  const signed = asOwner({ owner: { userId, username: "x", confirm: async () => undefined } });
  expect(await ask("", signed, path, shown)).toMatchObject({ status: 409, body: { code: "CHANGES_NOT_SENT" } });
  const copy = vi.spyOn(NativeTaskDescriptors.prototype, "read").mockReturnValue({ ...task, folderCopy: "second" });
  try {
    expect(await ask("", signed, path, shown)).toMatchObject({ status: 409, body: { code: "CHANGES_IN_COPY" } });
  } finally { copy.mockRestore(); }
  const git = await ask(`chat=${chat}`, native(), "/api/v1/changes/git");
  expect(git.status).toBe(FENCE ? 200 : 409);
  if (FENCE) expect(git.body?.data?.files.find(({ path }) => path === "plan.txt")).toMatchObject({ text: null, why: "The rules of this folder close this file." });
  expect((await ask(`chat=${chat}`, native(), "/api/v1/changes/other")).mine).toBe(false);
  // Putting files back is the owner's, with the password, and never while AMC may only read.
  const back = "/api/v1/changes/put-back";
  const body = { chat, files: ["workspace/output/b.txt"], head: "0".repeat(64), password: "x" };
  expect(await ask(`chat=${chat}`, native(), back)).toMatchObject({ status: 403, body: { code: "ACCOUNT_NEEDED" } });
  expect(await ask("", native(), back, body)).toMatchObject({ status: 403, body: { code: "ACCOUNT_NEEDED" } });
  expect(await ask("", asOwner({ executionAllowed: () => false }), back, body)).toMatchObject({ status: 403, body: { code: "READ_ONLY" } });
  expect(await ask("", asOwner(), back, { ...body, files: [] })).toMatchObject({ status: 400 });
  expect((await ask(`chat=${chat}`, asOwner(), back)).status, "the chat stands open").toBe(409);
  expect((await ask("", asOwner(), back, body)).status).toBe(409);
}, 120_000);

test.each([
  ["GET", ""], ["POST", ""], ["GET", "/work"], ["POST", "/take-over"], ["POST", "/remove"]
])("copies require sign-in for %s /copies%s", async (method, suffix) => {
  const result = await f.request("/api/v1/copies" + suffix, { method, identity: "nobody", ...(method === "POST" && { body: {} }) });
  expect(result.status).toBe(401);
});

test("a copy gone before the first message leaves no new chat or work", async () => {
  const tasks = new NativeTaskDescriptors(f.workspace), ids = () => tasks.list(true).map(task => task.taskId).sort();
  const before = ids(), toolsDigest = loadVerifiedToolsConfigSnapshot(f.workspace).digestSha256;
  const started = await f.request("/api/v1/native-tasks", { identity: "other",
    body: { ...f.input(write("workspace/output/unasked.txt", "never")), tools: "workspace", toolsDigest, folderCopy: "gone" } });
  expect(started).toMatchObject({ status: 409, body: { code: "NATIVE_COPY_REFUSED", error: expect.stringContaining("is gone") } });
  expect(ids()).toEqual(before);
  expect(existsSync(join(f.workspace, "workspace/output/unasked.txt"))).toBe(false);
});

test.each(["signed", "none", "unsigned", "no bash"])("the changes page gets the check availability with %s rules", async situation => {
  const { tools } = defaultToolsConfig();
  const checks = [{ id: "tests", title: "Workspace tests", command: "node tests.js", timeoutMs: 20_000 }];
  const { sigPath } = initToolsConfig(f.workspace, { tools: { ...tools,
    allowedTools: tools.allowedTools.filter(tool => situation !== "no bash" || tool.name !== "bash"),
    ...(situation === "none" ? {} : { afterEdits: { checks } }) } });
  try {
    if (situation === "unsigned") writeFileSync(sigPath, "{}");
    const { hasChecks } = await import("../src/studio/folderChecks.js");
    expect(hasChecks(f.workspace)).toBe(situation === "signed");
    const whole = await read("chat=" + chat);
    expect(whole.body.data).toMatchObject({ hasChecks: situation === "signed", copyGone: false, folderCopy: null });
    const gitChanges = await import("../src/toolhub/gitChanges.js");
    const open = vi.spyOn(gitChanges, "openGitChanges").mockResolvedValue({ files: [], more: false, filtered: new Set<string>() });
    try {
      const task = new NativeTaskDescriptors(f.workspace).read(chat)!, path = "/api/v1/changes/git";
      const nativeTasks = { principalId: task.principalId, demo: false, admissionActor: {}, currentAuth: () => ({
        userId: task.principalId.replace("session:LOCAL_USER:", ""), username: "x", nativeCsrfToken: "x", sessionAuthSource: "LOCAL_USER", roles: new Set(["OPERATOR"])
      }) };
      let body = "";
      const req = Object.assign(Readable.from([]), { url: path + "?chat=" + chat, method: "GET", headers: { host: "127.0.0.1:1" },
        socket: { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1", localPort: 1 } });
      const res = { setHeader: () => undefined, writeHead: () => res, end: (sent: string) => { body = sent; } };
      await handleChangesRoute(path, "GET", req as never, res as never, { workspace: f.workspace, nativeTasks: nativeTasks as never });
      expect(JSON.parse(body)).toMatchObject({ data: { hasChecks: situation === "signed", folderCopy: null } });
      expect(open).toHaveBeenCalledOnce();
    } finally { open.mockRestore(); }
  } finally { initToolsConfig(f.workspace, defaultToolsConfig()); }
});
