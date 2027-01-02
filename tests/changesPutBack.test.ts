import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, expect, test } from "vitest";
import { handleChangesRoute } from "../src/api/changesRouter.js";
import { planSessionRewind } from "../src/session/sessionRewind.js";
import { executeSessionRewindBesideOthers } from "../src/session/sessionRewindApply.js";
import { describeSessionRewinds, rewindForFork, rewindVerificationErrors } from "../src/session/sessionRewindEvidence.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { StepRefusal } from "../src/studio/localOwner.js";
import { bwrapBackend } from "../src/sandbox/bwrapBackend.js";
import { seatbeltNativeShell } from "../src/sandbox/seatbeltNativeShell.js";
import { putBackList, putFilesBack } from "../src/studio/putFilesBack.js";
import { NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

/**
 * "Put my files back" on a real Studio with an owner: the list before the password, what stops the step, and what the signed
 * record holds afterwards. The made-up AI wrote note.txt in answers 2 and 4 and new.txt in answer 3.
 */
const PATH = "/api/v1/changes/put-back", NOTE = "workspace/output/note.txt", NEW = "workspace/output/new.txt";
let f: PublicTaskFixture, chat = "";
const answered = new Set<string>();
const out = (name: string) => join(f.workspace, "workspace", "output", name);
const text = (name: string) => readFileSync(out(name), "utf8");

async function finished(id: string, identity = "owner"): Promise<{ revision: number; state: string }> {
  for (const end = Date.now() + 60_000; ;) {
    const { task } = (await f.request(f.taskPath(id) + "&cursor=0", { identity })).body.data;
    for (const { approvalRequestId } of task.approvals ?? []) {
      if (answered.has(approvalRequestId)) continue;
      answered.add(approvalRequestId);
      for (const yes of ["ada", "grace"]) await f.request(`/approvals/${approvalRequestId}/approve?agentId=default`, { identity: yes, body: { decision: "APPROVE_EXECUTE", reason: "fixture" } });
    }
    if (["idle", "failed", "closed"].includes(task.state) && !task.pendingTurn) return task;
    if (Date.now() > end) throw new Error(`The chat did not end: ${JSON.stringify(task)}`);
    await new Promise((done) => setTimeout(done, 150));
  }
}
const call = (tool: string, args: object) => JSON.stringify({ tool, arguments: args });
const write = (name: string, content: string) => call("fs.write", { path: `workspace/output/${name}`, content });
async function begin(prompt: string, identity = "owner"): Promise<string> {
  const { digestSha256 } = loadVerifiedToolsConfigSnapshot(f.workspace);
  const { status, body } = await f.request("/api/v1/native-tasks", { identity, body: { ...f.input(prompt), tools: "workspace", toolsDigest: digestSha256 } });
  expect(status, JSON.stringify(body)).toBe(202);
  await finished(body.data.taskId, identity);
  return body.data.taskId;
}
async function say(id: string, prompt: string): Promise<void> {
  const { revision } = await finished(id);
  const { status, body } = await f.request(f.taskPath(id, "turn"), { body: { clientRequestId: crypto.randomUUID(), expectedRevision: revision, prompt } });
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  await finished(id);
}
const letGo = async (id: string, identity = "owner") => f.request(f.taskPath(id, "release"), { identity, body: { expectedRevision: (await finished(id, identity)).revision } });

beforeAll(async () => {
  clearAgentMarkersForTest();
  f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  initToolsConfig(f.workspace, defaultToolsConfig());
  mkdirSync(join(f.workspace, "workspace", "output"), { recursive: true });
  writeFileSync(out("note.txt"), "mine\n");
  chat = await begin(call("fs.read", { path: "workspace/output/note.txt" }));
  await say(chat, write("note.txt", "second\n"));
  await say(chat, write("new.txt", "made in three\n"));
  await say(chat, write("note.txt", "fourth\n"));
}, 420_000);
afterAll(async () => { await f?.close(); }, 60_000);

const list = (answer: number | null, options: Parameters<PublicTaskFixture["request"]>[1] = {}) => f.request(`${PATH}?chat=${chat}${answer === null ? "" : `&answer=${answer}`}`, options);
const putBack = (body: object, options: Parameters<PublicTaskFixture["request"]>[1] = {}) =>
  f.request(PATH, { body: { chat, password: f.identities.owner!.password, ...body }, ...options });
const session = () => new NativeTaskDescriptors(f.workspace).read(chat)!.sessionId!;

test("a quiet chat that stands open stops the step, and letting go of it frees it", async () => {
  expect(() => planSessionRewind(f.workspace, session(), 1)).toThrow(`A chat of this folder is still open (${session()}). Close it, or wait 15 minutes until AMC lets go of it, then try again. Nothing was changed.`);
  expect(await list(2)).toMatchObject({ status: 409, body: { code: "CHANGES_LIVE_WRITER", error: "This chat is still open, perhaps in a terminal or in another window. Close it there, then try again. No file was changed." } });
  expect((await letGo(chat)).status).toBe(200);
  const { status, body } = await list(2);
  expect(status, JSON.stringify(body)).toBe(200);
  // The list says that a later answer goes too, before anybody types a password.
  expect(body.data).toEqual({ files: [{ path: NOTE, what: "back", later: [4] }], stays: [], otherSteps: 0, head: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const onward = await f.request(`${PATH}?chat=${chat}&answer=2&onward=1`);
  expect(onward.body.data.files).toEqual([{ path: NOTE, what: "back", later: [4] }, { path: NEW, what: "gone", later: [3] }]);
  expect((await f.request(`${PATH}?chat=${chat}&answer=2&onward=1&onward=1`)).status).toBe(400);
  expect((await list(3)).body.data.files).toEqual([{ path: NEW, what: "gone", later: [] }]);
  expect((await list(null)).body.data.files.map(({ path }: { path: string }) => path)).toEqual([NOTE, NEW]);
  expect(await list(1)).toMatchObject({ status: 409, body: { code: "CHANGES_NONE" } });
  expect(text("note.txt")).toBe("fourth\n");
}, 120_000);

test("nobody but an owner of the chat with the right password changes a file", async () => {
  const { head } = (await list(2)).body.data, files = [NOTE];
  expect(await putBack({ answer: 2, files, head, password: "not it" })).toMatchObject({ status: 403, body: { code: "PASSWORD_WRONG", error: "That is not your password. No file was changed." } });
  expect(await putBack({ answer: 2, files, head, password: f.identities.other!.password }, { identity: "other" })).toMatchObject({ status: 404, body: { code: "CHAT_UNKNOWN" } });
  for (const identity of ["grace", "viewer"]) {
    expect((await putBack({ answer: 2, files, head, password: f.identities[identity]!.password }, { identity })).status, identity).toBe(403);
    expect((await list(2, { identity })).status, identity).toBe(403);
  }
  expect((await putBack({ answer: 2, files, head }, { identity: "nobody" })).status).toBe(401);
  expect((await putBack({ answer: 2, files, head }, { headers: { forwarded: "for=127.0.0.1" } })).status).toBe(403);
  expect((await putBack({ answer: 2, files, head }, { headers: { "x-amc-native-csrf": undefined } })).status).toBe(403);
  process.env.CLAUDECODE = "1"; // the mark of a program that an AI started
  try { expect((await putBack({ answer: 2, files, head })).status).toBe(403); } finally { delete process.env.CLAUDECODE; }
  for (const odd of [{ answer: 2, files: Array(301).fill(NOTE), head }, { answer: 2, files: [], head }, { answer: 0, files, head }, { answer: 2, files, head: "x" }, { answer: 2, files, head, more: 1 }]) expect((await putBack(odd)).status).toBe(400);
  expect(await putBack({ answer: 2, files: [NEW], head }), "a file of another answer").toMatchObject({ status: 409, body: { code: "CHANGES_MOVED" } });
  expect([text("note.txt"), text("new.txt")]).toEqual(["fourth\n", "made in three\n"]);
}, 120_000);

test("a file that somebody changed since then stays, and the list says why", async () => {
  const { head } = (await list(2)).body.data;
  writeFileSync(out("note.txt"), "by hand\n");
  expect(await putBack({ answer: 2, files: [NOTE], head })).toMatchObject({ status: 409, body: { error: "It changed while you were reading. Open it again." } });
  expect((await list(2)).body.data).toMatchObject({ files: [], stays: [{ path: NOTE, why: "It changed after this answer, by you or by a program. It stays as it is." }] });
  expect(text("note.txt")).toBe("by hand\n");
  writeFileSync(out("note.txt"), "fourth\n");
  expect((await putBack({ answer: 2, files: [NOTE], head: "0".repeat(64) })).status, "another state of the chat").toBe(409);
}, 120_000);

test("a link in place of a listed file leaves its target alone", async () => {
  const { head } = (await list(2)).body.data;
  const note = out("note.txt"), saved = out("saved.txt");
  renameSync(note, saved);
  try {
    symlinkSync(saved, note);
    try {
      expect(await putBack({ answer: 2, files: [NOTE], head })).toMatchObject({ status: 409, body: { code: "CHANGES_MOVED" } });
      expect((await list(2)).body.data).toMatchObject({ files: [], stays: [{ path: NOTE }] });
      expect(text("saved.txt")).toBe("fourth\n");
    } finally { unlinkSync(note); }
  } finally { renameSync(saved, note); }
}, 120_000);

test("the owner puts one file back, the others stay, and the signed record says who chose it", async () => {
  const here = process.cwd(), { head } = (await list(2)).body.data;
  const done = await putBack({ answer: 2, files: [NOTE], head });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  expect(done.body.data).toEqual({ files: [{ path: NOTE, done: true }], record: expect.any(String) });
  expect([text("note.txt"), text("new.txt")]).toEqual(["mine\n", "made in three\n"]);
  expect(process.cwd(), "Studio stays in its own folder").toBe(here);
  const rows = readNativeSessionEvents(f.workspace, session());
  expect(rewindVerificationErrors(f.workspace, session(), rows)).toEqual([]);
  expect(describeSessionRewinds(f.workspace, session(), rows).join("\n")).toMatch(/Chosen files rewound to turn 1 on .* by fixture-owner on .* \(signed in as an owner, with the password\): 1 put back/);
  expect(rewindForFork(f.workspace, session(), rows), "a copy of the chat must not claim the state after turn 1").toBeNull();
  expect((await list(2)).body.data.files).toEqual([{ path: NOTE, what: "already", later: [4] }]);
}, 120_000);

const FENCE = (process.platform === "darwin" ? seatbeltNativeShell() : bwrapBackend()).available().ok;
test.runIf(FENCE)("an owner makes a commit of the chosen files, with the password, and nobody else does", async () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: f.workspace, encoding: "utf8" }).trim(), COMMIT = "/api/v1/changes/commit";
  const plan = (options = {}) => f.request(`${COMMIT}?chat=${chat}`, options);
  const commit = (body: object, options = {}) => f.request(COMMIT, { body: { chat, message: "Write two notes", password: f.identities.owner!.password, ...body }, ...options });
  expect(await plan()).toMatchObject({ status: 409, body: { code: "CHANGES_NO_COMMIT", error: "This folder is not a Git folder, or Git is not installed. No commit was made." } });
  git("init", "-q", "."); git("config", "user.name", "Meera Shah"); git("config", "user.email", "meera@example.test"); git("config", "commit.gpgsign", "false");
  const { status, body } = await plan();
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data).toMatchObject({ who: { name: "Meera Shah", address: "meera@example.test" }, hooks: false, problem: null, end: "" });
  const files = body.data.files.filter((file: { mine: boolean }) => file.mine).map(({ path, mark }: { path: string; mark: string }) => ({ path, mark }));
  expect(files.map(({ path }: { path: string }) => path)).toEqual([NEW, NOTE]);
  for (const identity of ["grace", "viewer"]) {
    expect((await plan({ identity })).status, identity).toBe(403);
    expect((await commit({ files, password: f.identities[identity]!.password }, { identity })).status, identity).toBe(403);
  }
  expect(await commit({ files, password: "not it" })).toMatchObject({ status: 403, body: { error: "That is not your password. No commit was made." } });
  process.env.CLAUDECODE = "1";
  try { expect((await commit({ files })).status).toBe(403); } finally { delete process.env.CLAUDECODE; }
  expect((await commit({ files: [] })).status).toBe(400);
  expect(await commit({ files: [{ path: NEW, mark: "0".repeat(32) }] })).toMatchObject({ status: 409, body: { error: `${NEW} changed while you were reading. Open the list again. No commit was made.` } });
  const done = await commit({ files });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  expect(done.body.data).toEqual({ commit: git("rev-parse", "HEAD"), files: 2, record: expect.any(String) });
  expect(git("log", "--format=%an <%ae> %s", "--name-only").split("\n").filter(Boolean)).toEqual(["Meera Shah <meera@example.test> Write two notes", NEW, NOTE]);
}, 120_000);

// The server above is the built program. These run the source.
const owner = { userId: "u-1", username: "sam", confirm: async (password: string) => { if (password !== "right") throw new StepRefusal(403, "PASSWORD_WRONG", "That is not your password."); } };
test("a made file goes, a removed one comes back, and this process stays where it is", async () => {
  const task = () => new NativeTaskDescriptors(f.workspace).read(chat)!, here = process.cwd();
  const put = async (choice: object, chatNow = task) => putFilesBack(f.workspace, chatNow, { files: [NEW], head: putBackList(f.workspace, task(), 3).head, answer: 3, password: "right", ...choice }, owner, () => true);
  await expect(put({ password: "wrong" })).rejects.toThrow("That is not your password.");
  await expect(put({}, () => ({ ...task(), pendingTurn: true }))).rejects.toThrow("The AI is still working. Stop it first.");
  // The sign-in ended while the password was checked: the route answers nothing more and no file changes.
  const userId = task().principalId.replace("session:LOCAL_USER:", ""), answered: string[] = [], res = { setHeader: () => undefined, writeHead: () => res, end: (body: string) => { answered.push(body); } };
  const native = { principalId: task().principalId, demo: false, admissionActor: {}, executionAllowed: () => true, owner, currentAuth: () => ({ userId, username: "x", nativeCsrfToken: "x", sessionAuthSource: "LOCAL_USER", roles: new Set(["OWNER"]) }) };
  const body = { chat, answer: 3, files: [NEW], head: putBackList(f.workspace, task(), 3).head, password: "right" };
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { url: PATH, method: "POST", socket: { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1", localPort: 1 },
    headers: { host: "127.0.0.1:1", origin: "http://127.0.0.1:1", "content-type": "application/json", "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": "x" } });
  let asked = 0;
  await handleChangesRoute(PATH, "POST", req as never, res as never, { workspace: f.workspace, nativeTasks: native as never, revalidateAuthority: () => { asked++; return false; } });
  expect([asked, answered]).toEqual([1, []]);
  await expect(executeSessionRewindBesideOthers(planSessionRewind(f.workspace, session(), 2, null, [NEW]), owner, "win32")).rejects.toThrow("AMC cannot put files back on Windows yet.");
  expect(text("new.txt")).toBe("made in three\n");
  const [one, two] = await Promise.allSettled([put({}), put({})]);
  expect([one.status, two.status]).toEqual(["fulfilled", "rejected"]);
  expect((two as PromiseRejectedResult).reason).toMatchObject({ code: "CHANGES_BUSY" });
  expect(existsSync(out("new.txt"))).toBe(false);
  expect(process.cwd()).toBe(here);
}, 120_000);
