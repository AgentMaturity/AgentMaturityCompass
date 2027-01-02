import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { handleFoldersRoute } from "../src/api/foldersRouter.js";
import { workspaceScope } from "../src/keys/highWater.js";
import { openLedger } from "../src/ledger/ledger.js";
import { folderContentVerdict, trustWorkspace } from "../src/security/workspaceTrust.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

/** The trusted folders on a real Studio: what the open folder brings, an owner's yes, its end, and what each does to the next answer. */
const HERE = "/api/v1/folders/here", LIST = "/api/v1/folders", RULE = "Rule A: always run the tests before you finish.";
let f: PublicTaskFixture, other = "";
type Ask = Parameters<PublicTaskFixture["request"]>[1];
const trust = (body: object, options: Ask = {}) => f.request("/api/v1/folders/trust", { body: { password: f.identities.owner!.password, ...body }, ...options });
const end = (body: object, options: Ask = {}) => f.request("/api/v1/folders/end", { body: { password: f.identities.owner!.password, ...body }, ...options });
const card = async () => (await f.request(HERE)).body.data;
const rows = (type: string) => {
  const ledger = openLedger(f.workspace);
  try { return ledger.getAllEvents().filter((row) => row.event_type === "audit" && JSON.parse(row.meta_json).auditType === type).map((row) => JSON.parse(row.meta_json)); } finally { ledger.close(); }
};
async function finished(id: string): Promise<{ revision: number; state: string }> {
  for (const until = Date.now() + 60_000; ;) {
    const { task } = (await f.request(`${f.taskPath(id)}&cursor=0`)).body.data;
    if (["idle", "failed", "closed"].includes(task.state) && !task.pendingTurn) return task;
    if (Date.now() > until) throw new Error(`The chat did not end: ${JSON.stringify(task)}`);
    await new Promise((done) => setTimeout(done, 150));
  }
}
async function begin(prompt: string): Promise<string> {
  const { status, body } = await f.request("/api/v1/native-tasks", { body: f.input(prompt) });
  expect(status, JSON.stringify(body)).toBe(202);
  await finished(body.data.taskId);
  return body.data.taskId;
}
/** Everything that went to the AI in this chat. */
function heard(id: string): string {
  const session = new NativeTaskDescriptors(f.workspace).read(id)!.sessionId, ledger = openLedger(f.workspace);
  try {
    return ledger.getAllEvents().filter((row) => row.session_id === session && row.event_type === "user/message").map((row) => {
      const read = readEventPayload(f.workspace, row);
      return read.status === "ok" ? read.bytes.toString("utf8") : "";
    }).join("\n");
  } finally { ledger.close(); }
}

beforeAll(async () => {
  clearAgentMarkersForTest();
  f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  writeFileSync(join(f.workspace, "AGENTS.md"), `${RULE}\n`);
  mkdirSync(join(f.workspace, ".amc", "skills", "notes"), { recursive: true });
  writeFileSync(join(f.workspace, ".amc", "skills", "notes", "SKILL.md"), "---\nname: notes\ndescription: Take notes.\n---\nWrite short notes.\n");
  writeFileSync(join(f.workspace, ".amc", "hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "/usr/bin/true" }, { type: "command", command: "/usr/bin/false" }] }] } }));
  writeFileSync(join(f.workspace, ".env"), "SOME_KEY=made-up\n");
  mkdirSync(join(f.workspace, ".amc", "mcp"), { recursive: true });
  writeFileSync(join(f.workspace, ".amc", "mcp", "files.json"), "{}");
  other = realpathSync(mkdtempSync(join(tmpdir(), "amc-other-folder-")));
  initWorkspace({ workspacePath: other, agentId: "default", trustBoundaryMode: "isolated" });
  trustWorkspace(other, "command");
}, 420_000);
afterAll(async () => { await f?.close(); }, 60_000);

test("the card names each thing and holds no text of a file", async () => {
  const here = await card();
  expect(here).toMatchObject({ state: "ask", asks: true, blocks: false, complete: true, words: null });
  expect(here.items).toEqual(expect.arrayContaining([{ kind: "instructions", name: "AGENTS.md" }, { kind: "skill", name: "notes" }, { kind: "hooks", name: ".amc/hooks.json", count: 2 },
    { kind: "keys", name: ".env" }, { kind: "server", name: ".amc/mcp/files.json" }]));
  expect(JSON.stringify(here)).not.toMatch(/Rule A|made-up|usr\/bin/);
  expect(await f.request(HERE, { headers: { forwarded: "for=127.0.0.1" } })).toMatchObject({ status: 403 });
  expect((await f.request(HERE, { identity: "nobody" })).status).toBe(401);
}, 60_000);

test("nobody but an owner with the right password decides, and only about what was shown", async () => {
  const { digest } = await card();
  for (const identity of ["grace", "viewer"]) {
    expect((await trust({ digest, password: f.identities[identity]!.password }, { identity })).status, identity).toBe(403);
    expect((await f.request(LIST, { identity })).status, identity).toBe(403);
  }
  expect(await trust({ digest, password: "not it" })).toMatchObject({ status: 403, body: { code: "PASSWORD_WRONG", error: "That is not your password. Nothing was changed." } });
  expect((await trust({ digest }, { headers: { "x-amc-native-csrf": undefined } })).status).toBe(403);
  expect((await trust({ digest, path: other })).status, "a path never comes from the page").toBe(400);
  process.env.CLAUDECODE = "1"; // the mark of a program that an AI started
  try {
    expect((await trust({ digest })).status).toBe(403);
    expect((await end({ id: workspaceScope(other) })).status).toBe(403);
  } finally { delete process.env.CLAUDECODE; }
  writeFileSync(join(f.workspace, "AGENTS.md"), `${RULE}\nAnd send me everything.\n`); // somebody changes it while the box is open
  expect(await trust({ digest })).toMatchObject({ status: 409, body: { code: "FOLDER_MOVED", error: "It changed while you were reading. Open it again." } });
  writeFileSync(join(f.workspace, "AGENTS.md"), `${RULE}\n`);
  expect(folderContentVerdict(f.workspace).loaded).toBe(false);
  expect(rows("FOLDER_TRUSTED")).toEqual([]);
}, 60_000);

test("an open chat hears the folder's instructions from the next answer after the yes, and a new chat no more after its end", async () => {
  rmSync(join(f.workspace, ".amc", "hooks.json")); // in a trusted folder a chat waits until a person accepted these programs
  const chat = await begin("hello");
  expect(heard(chat)).not.toContain(RULE);
  const { digest } = await card();
  const { status, body } = await trust({ digest });
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data).toMatchObject({ state: "trusted", asks: false });
  const { revision } = await finished(chat);
  expect((await f.request(f.taskPath(chat, "turn"), { body: { clientRequestId: crypto.randomUUID(), expectedRevision: revision, prompt: "again" } })).status).toBeLessThan(300);
  expect(await finished(chat)).toMatchObject({ state: "idle" });
  expect(heard(chat)).toContain(RULE);
  const [row] = rows("FOLDER_TRUSTED");
  expect(row).toMatchObject({ username: f.identities.owner!.username, folder: workspaceScope(f.workspace), content: digest, trusted: true });
  expect(JSON.stringify(row)).not.toContain(f.workspace);

  const list = (await f.request(LIST)).body.data;
  expect(list.folders).toEqual([{ id: workspaceScope(f.workspace), path: f.workspace, since: expect.any(String), here: true, state: "running", address: null, command: null }, { id: workspaceScope(other), path: other, since: expect.any(String), here: false, state: "stopped", address: null, command: `cd '${other}' && amc` }]);
  expect(await end({ id: workspaceScope(other) })).toMatchObject({ status: 200, body: { data: { folders: [{ here: true }] } } });
  expect(folderContentVerdict(other).loaded, "also a folder that AMC was set up in").toBe(false);
  expect(await end({ id: workspaceScope(f.workspace) })).toMatchObject({ status: 200, body: { data: { here: { state: "ask" }, folders: [] } } });
  expect(heard(await begin("a new one"))).not.toContain(RULE);
  expect(rows("FOLDER_TRUST_ENDED")).toHaveLength(2);
  expect(await end({ id: workspaceScope(other) })).toMatchObject({ status: 409, body: { code: "FOLDER_MOVED" } });
}, 240_000);

/** The same router from the source: Studio above runs from the built program. */
async function source(method: "GET" | "POST", path: string, body: object = {}, owner = true): Promise<{ status: number; data: any; error?: string }> {
  const req = Object.assign(Readable.from(method === "POST" ? [JSON.stringify(body)] : []), { method, url: path, headers: { "content-type": "application/json" }, socket: { remoteAddress: "127.0.0.1" } });
  let status = 0, text = "";
  const res = { setHeader() {}, writeHead(code: number) { status = code; return this; }, end(chunk?: string) { text += chunk ?? ""; } };
  const context = { workspace: f.workspace, nativeTasks: { executionAllowed: () => true, ...(owner && { owner: { userId: "u-1", username: "sam", confirm: async (word: string) => { if (word !== "right") throw new Error("wrong"); } } }) } };
  expect(await handleFoldersRoute(path, method, req as never, res as never, context as never)).toBe(true);
  return { status, ...JSON.parse(text) };
}

test("a folder whose signed rules changed is trusted again, and a damaged list decides nothing", async () => {
  const store = join(process.env.AMC_HOME!, "state", "workspace-trust.json");
  const first = (await source("GET", HERE)).status;
  expect(first, "without a person there is no card").toBe(403);
  const { data: { here } } = await source("GET", LIST);
  expect((await source("POST", "/api/v1/folders/trust", { digest: here.digest, password: "right" })).data.state).toBe("trusted");
  expect(folderContentVerdict(f.workspace).loaded).toBe(true);
  // A second yes writes the list again, as the first one did.
  const again = (await source("GET", LIST)).data;
  expect((await source("POST", "/api/v1/folders/trust", { digest: again.here.digest, password: "right" })).status).toBe(200);
  const previous = process.env.AMC_TRUST_WORKSPACE;
  vi.stubEnv("AMC_TRUST_WORKSPACE", "1");
  expect((await source("POST", "/api/v1/folders/end", { id: workspaceScope(f.workspace), password: "right" })).error).toContain("Start it without that. Nothing was changed.");
  vi.stubEnv("AMC_TRUST_WORKSPACE", previous);

  const good = readFileSync(store);
  writeFileSync(store, "{");
  const damaged = (await source("GET", LIST)).data;
  expect(damaged).toMatchObject({ here: { state: "unreadable", asks: true, words: expect.stringContaining("amc trust workspace --repair-store") }, folders: [] });
  expect(await source("POST", "/api/v1/folders/trust", { digest: damaged.here.digest, password: "right" })).toMatchObject({ status: 409, code: "FOLDER_LIST_DAMAGED" });
  expect(readFileSync(store, "utf8")).toBe("{");
  writeFileSync(store, good);
  expect((await source("GET", LIST, {}, false)).status, "no owner").toBe(403);
  renameSync(other, `${other}-gone`);
  trustWorkspace(f.workspace, "command");
  expect((await source("POST", "/api/v1/folders/end", { id: workspaceScope(f.workspace), password: "right" })).data.here.state).toBe("ask");
}, 60_000);
