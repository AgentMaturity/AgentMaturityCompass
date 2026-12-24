import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { handleChangesRoute } from "../src/api/changesRouter.js";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import { isNativeStudioPath, isOwnerPath } from "../src/studio/nativeAdmission.js";
import { chatChanges, forPage, TOO_LONG } from "../src/studio/chatChanges.js";
import { NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

/**
 * What the page "Changes" gets, on a real Studio: a chat of an operator, who is no owner, in which the made-up AI writes two
 * files after a yes. Who may read it, what the answer holds, and which words a refusal has.
 */
let f: PublicTaskFixture, chat = "";
const answers = new Set<string>();
const read = (query: string, options: Parameters<PublicTaskFixture["request"]>[1] = {}) => f.request(`/api/v1/changes?${query}`, { identity: "other", ...options });

async function finished(id: string): Promise<{ revision: number }> {
  for (const end = Date.now() + 60_000; ;) {
    const { body } = await f.request(f.taskPath(id) + "&cursor=0", { identity: "other" }), { task } = body.data;
    for (const { approvalRequestId } of task.approvals ?? []) {
      if (answers.has(approvalRequestId)) continue;
      answers.add(approvalRequestId);
      for (const identity of ["ada", "grace"]) {
        await f.request(`/approvals/${approvalRequestId}/approve?agentId=default`, { identity, body: { decision: "APPROVE_EXECUTE", reason: "fixture" } });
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
  expect(JSON.stringify(one.body)).not.toContain("calls");
  const whole = await read(`chat=${chat}`);
  expect(whole.body.data.files.map((file: { path: string; answers: number[] }) => [file.path, file.answers])).toEqual([["workspace/output/a.txt", [1]], ["workspace/output/b.txt", [2]]]);
  expect(f.observations.at(-1)).toMatchObject({ cacheControl: "no-store" });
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
  git("init", "-q", "."); writeFileSync(join(f.workspace, ".gitignore"), "*\n!workspace\n!workspace/**\n");
  writeFileSync(join(f.workspace, "workspace", "mine.txt"), "by the person\n");
  const open = await f.request(`/api/v1/changes/git?chat=${chat}`, { identity: "other" });
  if (open.status === 409) { expect(open.body.error).toContain("AMC looks at Git only inside its fence"); return; }
  expect(open.body.data.files.map((file: { path: string }) => file.path)).toEqual(expect.arrayContaining(["workspace/mine.txt", "workspace/output/a.txt"]));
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
  expect(chatChanges(f.workspace, { ...task, sessionId: null, pendingTurn: true })).toEqual({ answer: null, files: [], otherSteps: 0, facts: [], working: true, head: null });
  expect(() => chatChanges(f.workspace, { ...task, sessionId: "gone" })).toThrow("AMC has no chat with this number in this folder.");
  const said: { status?: number; body?: string } = {};
  const res = { setHeader: () => undefined, end: (body: string) => { said.body = body; }, writeHead: (status: number) => { said.status = status; }, set statusCode(status: number) { said.status = status; } };
  const ask = (url: string) => handleChangesRoute(url.split("?")[0]!, "GET", { url, headers: {}, socket: {} } as never, res as never, { workspace: f.workspace });
  expect(await ask(`/api/v1/changes?chat=${chat}`)).toBe(true);
  expect(said).toMatchObject({ status: 403, body: expect.stringContaining("Open AMC on the computer where it runs.") });
  expect(await ask(`/api/v1/changes/git?chat=${chat}`)).toBe(true);
  expect(await ask("/api/v1/changes/other")).toBe(false);
  expect(readFileSync(join(f.workspace, "workspace", "output", "a.txt"), "utf8")).toBe("one\n<script>x</script>\n");
}, 120_000);
