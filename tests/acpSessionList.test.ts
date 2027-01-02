import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkAcpDefinition } from "../src/acp/acpSchema.js";
import { keptChats } from "../src/acp/acpSessionList.js";
import { startAcpStdio, type AcpStdioInit } from "../src/acp/acpStdioMain.js";
import { loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { setUpFolder } from "./helpers/askFolder.js";

/** An editor on the pipes of `amc acp --keep-chats`: one connection after the other, as on two days. */
interface Editor { ask(method: string, params?: unknown): Promise<{ result?: any; error?: any }>; readonly heard: string[]; close(): Promise<void> }

describe("chats that an editor goes on with", () => {
  let folder = "";
  const editors: Editor[] = [];
  beforeEach(() => {
    folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-chats-")));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "words that a person chose 12"); vi.stubEnv("AMC_VAULT_REMEMBER", "0");
    setUpFolder(folder);
  });
  afterEach(async () => {
    for (const editor of editors.splice(0)) await editor.close();
    vi.useRealTimers(); vi.unstubAllEnvs(); rmSync(folder, { recursive: true, force: true });
  });

  async function editor(more: Partial<AcpStdioInit> = {}): Promise<Editor> {
    const stdin = new EventEmitter(), waiting = new Map<number, (answer: any) => void>(), heard: string[] = [];
    let id = 0;
    const handle = startAcpStdio({ workspace: folder, agentId: "default", providerId: "stub", systemPrompt: "You help.", keepChats: true, ...more,
      stdin: stdin as never, stderr: { write: () => true }, stdout: { writableLength: 0, write: chunk => {
        for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) { const frame = JSON.parse(line); if (frame.method) heard.push(line); else waiting.get(frame.id)?.(frame); }
        return true;
      } } });
    const ask: Editor["ask"] = (method, params = {}) => new Promise(done => { id += 1; waiting.set(id, done); stdin.emit("data", Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)); });
    const one = { ask, heard, close: () => handle.close() };
    editors.push(one);
    return Object.assign(one, { hello: await ask("initialize", { protocolVersion: 1, clientCapabilities: {} }) });
  }
  async function chat(one: Editor, ...questions: string[]): Promise<string> {
    const { sessionId } = (await one.ask("session/new", { cwd: folder, mcpServers: [] })).result;
    for (const text of questions) expect((await one.ask("session/prompt", { sessionId, prompt: [{ type: "text", text }] })).result.stopReason).toBe("end_turn");
    return sessionId;
  }
  const left = (answer: { result?: any }) => answer.result._meta?.["dev.agentmaturity.amc"].leftOut;

  it("lists yesterday's chat by day and number of questions, opens it with its words, and goes on", async () => {
    const monday = await editor(), id = await chat(monday, "the first secret words", "and more");
    await monday.close();
    const tuesday = await editor();
    expect((tuesday as any).hello.result.agentCapabilities.sessionCapabilities).toMatchObject({ list: {}, close: {} });
    const list = await tuesday.ask("session/list");
    expect(await checkAcpDefinition("ListSessionsResponse", list.result)).toEqual({ ok: true });
    expect(list.result.sessions).toEqual([{ sessionId: id, cwd: folder, updatedAt: expect.any(String), title: expect.stringMatching(/^\d{1,2} \w+ \d{4} at \d\d:\d\d, 2 questions$/) }]);
    expect(list.result).not.toHaveProperty("_meta");
    expect(JSON.stringify(list)).not.toContain("secret");
    expect((await tuesday.ask("session/load", { sessionId: id, cwd: folder, mcpServers: [] })).error).toBeUndefined();
    expect(tuesday.heard.join("\n")).toContain("the first secret words");
    // While it is open here, it is not offered a second time. The cross of the editor puts it aside again.
    expect(left(await tuesday.ask("session/list"))).toEqual({ inUse: 1 });
    expect((await tuesday.ask("session/prompt", { sessionId: id, prompt: [{ type: "text", text: "today" }] })).result.stopReason).toBe("end_turn");
    expect((await tuesday.ask("session/close", { sessionId: id })).result).toEqual({});
    expect((await tuesday.ask("session/list")).result.sessions[0].title).toContain("3 questions");
  }, 60_000);

  it("leaves out what would not open, and counts it", async () => {
    const other = await editor({ maxTokens: 400 }); await chat(other, "under other settings"); await other.close();
    const agent = await editor({ agentId: "somebody-else" }); await chat(agent, "of another agent"); await agent.close();
    const today = await editor({ keepChats: false }); await chat(today, "closed for good"); await today.close();
    const empty = await editor(); await chat(empty); await empty.close();
    const kept = await editor(), id = await chat(kept, "this one"); await kept.close();
    const list = await (await editor()).ask("session/list");
    expect(list.result.sessions.map((one: any) => one.sessionId)).toEqual([id]);
    expect(left(list)).toEqual({ otherSettings: 1, ended: 2 });
  }, 60_000);

  it("counts a damaged record, and the other chats still open", async () => {
    const one = await editor(), damaged = await chat(one, "damaged"), id = await chat(one, "whole"); await one.close();
    const db = new Database(join(folder, ".amc", "evidence.sqlite"));
    for (const name of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").pluck().all() as string[]) db.exec(`DROP TRIGGER "${name}"`);
    db.prepare("DELETE FROM sessions WHERE session_id = ?").run(damaged); db.close();
    const next = await editor(), list = await next.ask("session/list");
    expect(list.result.sessions.map((row: any) => row.sessionId)).toEqual([id]);
    expect(left(list)).toEqual({ unreadable: 1 });
    expect((await next.ask("session/load", { sessionId: id, cwd: folder, mcpServers: [] })).error).toBeUndefined();
  }, 60_000);

  it("a chat whose program is gone stands in the list and opens; one of a living program does not", async () => {
    const gone = spawn(process.execPath, ["-e", ""]);
    await new Promise(done => gone.once("exit", done));
    const pid = vi.spyOn(process, "pid", "get").mockReturnValue(gone.pid!);
    const killed = await editor(), id = await chat(killed, "then the editor was killed");
    pid.mockRestore();
    const next = await editor();
    expect((await next.ask("session/list")).result.sessions.map((one: any) => one.sessionId)).toEqual([id]);
    expect((await next.ask("session/load", { sessionId: id, cwd: folder, mcpServers: [] })).error).toBeUndefined();
    editors.shift(); // Its writer was replaced, so it has nothing left to put aside.
    await killed.close().catch(() => undefined);
  }, 60_000);

  it("gives a page at a time, and a new chat in between moves nothing", async () => {
    const one = await editor(), ids: string[] = [];
    for (let at = 0; at < 3; at += 1) ids.unshift(await chat(one, "hello"));
    await one.close();
    const opening = JSON.parse(loadSessionEventHistory({ workspace: folder }).events.find(row => row.session_id === ids[0])!.meta_json);
    const list = keptChats({ workspace: folder, agentId: "default", controls: () => opening, atATime: 2 }) as (request: object) => any;
    const first = list({});
    expect(first.sessions.map((row: any) => row.sessionId)).toEqual(ids.slice(0, 2));
    const more = await editor(); await chat(more, "newer"); await more.close();
    const second = list({ cursor: first.nextCursor });
    expect(second.sessions.map((row: any) => row.sessionId)).toEqual(ids.slice(2));
    expect(second).not.toHaveProperty("nextCursor");
    expect(() => list({ cursor: "1; drop" })).toThrow("Ask for the list from the start");
  }, 60_000);

  it("names the folder as the editor wrote it, and has no chats for another one", async () => {
    const one = await editor(); await chat(one, "hello"); await one.close();
    const link = `${folder}-link`;
    symlinkSync(folder, link);
    try {
      const next = await editor();
      expect((await next.ask("session/list", { cwd: link })).result.sessions[0].cwd).toBe(link);
      expect((await next.ask("session/list", { cwd: tmpdir() })).result).toEqual({ sessions: [] });
      expect((await next.ask("session/list", { cwd: join(folder, "nowhere") })).result).toEqual({ sessions: [] });
    } finally { rmSync(link); }
  }, 60_000);

  it("without the switch a chat ends for good, and there is no list", async () => {
    const one = await editor({ keepChats: false }), id = await chat(one, "hello");
    expect((one as any).hello.result.agentCapabilities.sessionCapabilities).toEqual({ fork: {} });
    for (const method of ["session/list", "session/close"]) expect((await one.ask(method, { sessionId: id })).error.code).toBe(-32601);
    await one.close();
    expect(loadSessionEventHistory({ workspace: folder }).sessions.find(row => row.session_id === id)?.ended_ts).not.toBeNull();
    expect((await (await editor()).ask("session/load", { sessionId: id, cwd: folder, mcpServers: [] })).error.data).toEqual({ reason: "SEALED" });
  }, 60_000);
});
