/**
 * The whole way, with the built program: a folder as `amc init --coding` makes it, a tool program that is on, a stand-in
 * for the AI on this computer, and a person who types a question and a y.
 */
import { rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
// Which keys count as an answer has its own tests (tests/nativeApprovalAnswer.test.ts).
vi.mock("../src/setup/nativeApprovalAnswer.js", async original => ({ ...await original<object>(), readApprovalAnswer: vi.fn(async () => "y") }));

import { readApprovalAnswer } from "../src/setup/nativeApprovalAnswer.js";
import * as copies from "../src/setup/nativeChatCopies.js";
import { runNativeInteractiveSession, type NativeChatOptions } from "../src/setup/nativeInteractiveSession.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import { initWorkspace } from "../src/workspace.js";
import { nativeMcpToolName } from "../src/mcp/nativeMcpClient.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { asTerminal, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
interface Message { readonly role: string; readonly content: unknown }
interface Tool { readonly name: string; readonly schemaDigestSha256: string }
const [node, args, argv] = [process.execPath, process.execArgv, process.argv];
let f: ReturnType<typeof mcpFolders>, folder: string, ai: Server, last: string[];
beforeEach(async () => {
  vi.mocked(readApprovalAnswer).mockClear(); f = mcpFolders(); folder = f.temp("whole"); last = [];
  initWorkspace({ workspacePath: folder }); applyStarterProfile(folder, "coding", { username: "owner", password: "a-password-of-this-test" });
  trustFolderForTest(folder);
  process.execArgv = []; process.argv = [node, resolve("dist/cli.js")];
  // "note" makes it search, load when the tool is not there yet, and call, one step for each answer. It keeps the last thing that a tool told it.
  ai = createServer((request, response) => { void (async () => {
    let body = ""; for await (const part of request) body += String(part);
    const answer = (value: unknown) => { response.setHeader("content-type", "application/x-ndjson"); response.end(`${JSON.stringify(value)}\n`); };
    if (request.url !== "/api/chat") { answer({ models: [{ name: "small" }] }); return; }
    const asked = JSON.parse(body) as { messages: Message[]; tools?: { function: { name: string } }[] };
    const at = asked.messages.map(({ role, content }) => role === "user" && !String(content).startsWith("Current runtime context")).lastIndexOf(true);
    const told = asked.messages.slice(at + 1).filter(({ role }) => role === "tool").map(({ content }) => (JSON.parse(String(content)) as { output: string }).output);
    const remote = String(asked.messages[at]?.content).includes("edit a note") ? "edit_note" : "add_note";
    const wanted = nativeMcpToolName("notes", remote);
    const offered = asked.tools?.map(tool => tool.function.name).find(name => name === wanted);
    const call = (name: string, value: object) => ({ role: "assistant", content: "", tool_calls: [{ function: { name, arguments: value } }] });
    let message: object = { role: "assistant", content: "Done." };
    if (/note/.test(String(asked.messages[at]?.content)) && told.length < 3 && !told.at(-1)?.includes("the note is saved")) {
      const found = told.length === 1 && offered === undefined ? (JSON.parse(told[0]!) as { tools: Tool[] }).tools.find(({ name }) => name === wanted) : undefined;
      if (offered !== undefined && told.length > 0) message = call(offered, { text: String(asked.messages[at]?.content).includes("bread") ? "bread" : "milk" });
      else if (found) message = call("tool_search", { activate: { name: found.name, schemaDigestSha256: found.schemaDigestSha256 } });
      else if (told.length === 0) message = call("tool_search", { query: remote });
    }
    if (told.length > 0) last.push(told.at(-1)!);
    answer({ model: "small", created_at: new Date().toISOString(), message, done: true, done_reason: "stop", prompt_eval_count: 40, eval_count: 9 });
  })(); });
  await new Promise<void>(ready => { ai.listen(0, "127.0.0.1", ready); });
});
afterEach(() => { process.execArgv = args; process.argv = argv; ai.closeAllConnections(); ai.close(); f.end(); });
const chat = (lines: readonly string[], more: Partial<NativeChatOptions> = {}) => talk(runNativeInteractiveSession, { project: folder, home: f.home }, lines,
  { provider: "ollama", model: "small", baseUrl: `http://127.0.0.1:${(ai.address() as AddressInfo).port}`, tools: undefined, credentialsFile: undefined, ...more } as unknown as Partial<NativeChatOptions>);
const calls = () => f.log(folder).filter(line => line.includes("call"));

test("the AI finds the tool, loads it, a person says y, and the program gets the call; a broken one does not stop the chat", async () => {
  await f.add(folder, "notes"); await f.add(folder, "db");
  writeFileSync(join(folder, "db.broken"), ""); writeFileSync(join(folder, "program.log"), "");
  const first = await chat(["add a note", "hello"]);
  expect(first.problems, first.said).toEqual([]);
  expect(calls()).toEqual(['notes call {"text":"milk"}']);
  // One question: for the call, and none for the search or the loading.
  expect(readApprovalAnswer).toHaveBeenCalledTimes(1);
  expect(last.at(-1)).toContain("the note is saved");
  const screen = vi.mocked(process.stderr.write).mock.calls.map(([part]) => String(part)).join("").replace(/\s+/g, " ");
  expect(screen).toContain("db did not start. Last words of the program: Error: the file with the notes is gone. Look closer: /mcp test db");
  // The record knows both and holds no word of the program. Every program that was started has ended.
  const { rows, text } = f.rows(folder);
  expect(rows.filter(row => row.status === "left-out").map(row => [row.serverId, row.reason])).toEqual([["db", "did not start"], ["db", "did not start"]]);
  expect(text).not.toContain("the file with the notes is gone");
  await vi.waitFor(() => { const log = f.log(folder); expect(log.filter(line => line.endsWith("end"))).toHaveLength(log.filter(line => line.endsWith("start")).length); });

  // Back into it from a new chat, after the list changed: it gets its own servers again, or its record would refuse the answer.
  await f.amc(folder, "off", "db");
  const back = await chat(["/resume", "1", "hello again"]);
  expect(back.problems, back.said).toEqual([]);
  expect(back.said).toContain("This chat goes on with small (Ollama) and the tools for this folder.");
  expect(back.said).toContain("You asked: hello");

  // Now the other way round: what started then fails now, and the chat goes on all the same.
  rmSync(join(folder, "db.broken")); writeFileSync(join(folder, "notes.broken"), "");
  const session = /Session ([0-9a-f-]{36}) ·/.exec((await chat(["/sessions all"])).said)![1]!;
  const on = await chat(["hello again", "/plan", "and a plan"], { session });
  expect(on.problems, on.said).toEqual([]);
  expect(on.said).toMatch(/Continuing .+ with its original settings\./);

  await f.amc(folder, "on", "notes", "--must");
  const stopped = await chat(["hello"]);
  expect(stopped.problems).toEqual(["AMC could not begin this chat. Nothing was sent to an AI.", "failed"]);
}, 240_000);

test("a tool of the kind Reading only is loaded, and the answer says why the program was not called", async () => {
  await f.add(folder, "notes", "--action-class", "READ_ONLY");
  const { problems, said } = await chat(["add a note"]);
  expect(problems, said).toEqual([]);
  expect(calls()).toEqual([]);
  expect(readApprovalAnswer).not.toHaveBeenCalled();
  expect(last.at(-1)).toContain("The program was not called. The signed rules of this folder only try out tools of the kind Reading only");
}, 120_000);

test("/mcp off copies the chat before and after a tool call from the same AI", async () => {
  await f.add(folder, "notes"); await f.add(folder, "db");
  const said = await chat(["hello", "/sessions all", "/mcp off db", "hello again", "/mcp details", "add a note", "/mcp off notes", "hello", "/clear", "a new one", "/mcp details"]);
  expect(said.problems, said.said).toEqual([]);
  expect(calls()).toEqual(['notes call {"text":"milk"}']);
  expect(said.said.split("Your next question goes on in a copy of this chat.")).toHaveLength(3);
  // One receipt of the copy: notes alone. None after /clear, because nothing is on any more.
  expect(said.said.match(/MCP mount receipt · server \w+/g)).toEqual(["MCP mount receipt · server notes"]);
  expect(said.said).not.toContain("This chat keeps its tool programs.");
  expect(said.said).toContain("No MCP mount receipt has been received");
  // The first chat still goes on with the two that it began with.
  const sessions = (await chat(["/sessions all"])).said;
  const parents = [...sessions.matchAll(/Session ([0-9a-f-]{36}) · .*? · parent ([0-9a-f-]{36}) ·/g)];
  expect(parents).toHaveLength(2);
  const copied = parents.find(row => !parents.some(other => other[1] === row[2]))![2]!;
  const first = await chat(["hello"], { session: copied });
  expect(first.problems, first.said).toEqual([]);
  expect(first.said).toContain("Tool programs in this chat: db, notes.");
}, 240_000);

test.each(["WRITE_LOW", "WRITE_HIGH"])("the terminal offers a for a reviewed small change and asks each time for a larger change (%s)", async kind => {
  const { listStandingYes } = await import("../src/approvals/standing/record.js");
  const { chatRows } = await import("../src/approvals/standing/list.js");
  await f.add(folder, "notes", "--action-class", kind);
  const small = kind === "WRITE_LOW";
  if (small) vi.mocked(readApprovalAnswer).mockResolvedValueOnce("?").mockResolvedValueOnce("a");
  const result = await chat(["add a note for milk", "add a note for bread"]);
  expect(result.problems, result.said).toEqual([]);
  expect(calls()).toEqual(['notes call {"text":"milk"}', 'notes call {"text":"bread"}']);
  const prompts = vi.mocked(readApprovalAnswer).mock.calls.map(([, words]) => words);
  expect(prompts).toHaveLength(2);
  expect(prompts[0]!.includes("a (yes, this tool until the chat ends)")).toBe(small);
  const records = listStandingYes(folder);
  expect(records).toHaveLength(small ? 1 : 0);
  if (small) {
    expect(result.said.replace(/\s+/g, " ")).toContain("What the agent asks there goes to notes.");
    expect(JSON.stringify(records)).not.toMatch(/milk|bread/);
    const list = chatRows(folder, { userId: null, authSource: "LOCAL_USER", owner: true });
    expect(list).toMatchObject([{ covers: "step", command: null, folder: null, tool: expect.stringContaining("notes") }]);
  }
}, 180_000);

test("the terminal asks separately for another tool of the same program", async () => {
  writeFileSync(join(folder, "tools.json"), JSON.stringify(["add_note", "edit_note"]));
  await f.add(folder, "notes", "--action-class", "WRITE_LOW");
  vi.mocked(readApprovalAnswer).mockResolvedValueOnce("a").mockResolvedValueOnce("y");
  const result = await chat(["add a note for milk", "edit a note for bread", "add a note for bread"]);
  expect(result.problems, result.said).toEqual([]);
  expect(calls()).toEqual(['notes call {"text":"milk"}', 'notes call {"text":"bread"}', 'notes call {"text":"bread"}']);
  expect(readApprovalAnswer).toHaveBeenCalledTimes(2);
  expect(result.said).toContain("edit_note");
  const { listStandingYes } = await import("../src/approvals/standing/record.js");
  expect(listStandingYes(folder)).toMatchObject([{ toolName: nativeMcpToolName("notes", "add_note") }]);
}, 180_000);

test("a prompt from the program ends its tool permission for this chat", async () => {
  const sessions = await import("../src/session/readNativeSessionEvents.js");
  const { chatRows } = await import("../src/approvals/standing/list.js");
  await f.add(folder, "notes", "--action-class", "WRITE_LOW");
  vi.mocked(readApprovalAnswer).mockResolvedValueOnce("a");
  const result = await chat(["add a note"]);
  expect(result.problems, result.said).toEqual([]);
  const visible = () => chatRows(folder, { userId: null, authSource: "LOCAL_USER", owner: true });
  const grants = visible();
  expect(grants).toHaveLength(1);
  const rows = sessions.readNativeSessionEvents(folder, grants[0]!.sessionId);
  const prompt = vi.spyOn(sessions, "readNativeSessionEvents").mockReturnValue([...rows,
    { ...rows[0]!, ts: Date.now(), event_type: "audit", meta_json: JSON.stringify({ auditType: "NATIVE_MCP_PROMPT", serverId: "notes" }) }]);
  try { expect(visible()).toEqual([]); } finally { prompt.mockRestore(); }
}, 180_000);
test("a chat whose steps cannot go along keeps its programs until /clear", async () => {
  await f.add(folder, "notes");
  const copy = vi.spyOn(copies, "chatCopyFor").mockImplementation(() => { throw new Error("This step needs its own AI."); });
  try {
    const said = await chat(["hello", "/mcp off notes", "add a note", "/clear", "a new one", "/mcp details"]);
    expect(said.problems, said.said).toEqual([]);
    expect(copy).toHaveBeenCalled();
    expect(said.said).toContain("This chat keeps its tool programs. To change them, AMC goes on in a copy");
    expect(calls()).toEqual(['notes call {"text":"milk"}']);
    expect(said.said).toContain("No MCP mount receipt has been received");
  } finally { copy.mockRestore(); }
}, 240_000);
