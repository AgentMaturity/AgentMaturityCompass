/** What the native client does with a runtime that breaks the protocol. A scripted program stands in for the runtime: a prompt lists the frames it answers with. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { AMCNativeClient, AMCNativeLimitError, AMCNativeProtocolError, type AMCNativeClientOptions } from "../../src/sdk/nativeAgentClient.js";

const LOADED_MS = 120_000;
const PEER = String.raw`
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const { extension, prompt, load } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const send = value => process.stdout.write((typeof value === 'string' ? value : JSON.stringify(value)) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  const reply = result => send({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') reply({ protocolVersion: 1, agentInfo: { name: 'agent-maturity-compass' }, agentCapabilities: { loadSession: true,
    promptCapabilities: prompt, _meta: { 'dev.agentmaturity.amc': { executionApi: 1, ...extension } } } });
  else if (method === 'session/new') reply({ sessionId: 'live' });
  else if (method === 'session/load') { for (const frame of load) send(frame); reply({}); }
  else if (method === 'session/prompt') {
    for (const frame of JSON.parse(params.prompt[0].text)) send(typeof frame === 'object' && frame.id === 'PROMPT' ? { ...frame, id } : frame);
  }
});
`;

const roots: string[] = [], clients: AMCNativeClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Peer { extension?: object; prompt?: object; load?: unknown[] }
async function connect(peer: Peer = {}, options: Partial<AMCNativeClientOptions> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-peer-frames-"))); roots.push(root);
  const script = join(root, "peer.mjs"), config = join(root, "peer.json");
  writeFileSync(script, PEER);
  writeFileSync(config, JSON.stringify({ extension: {}, prompt: {}, load: [], ...peer }));
  const client = await AMCNativeClient.start({ workspace: root, provider: "stub", command: [process.execPath, script, config], timeoutMs: 60_000, ...options });
  clients.push(client);
  return client;
}

const update = (body: unknown, sessionId = "live") => ({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: body } });
const text = (value: string, sessionId?: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } }, sessionId);
const done = { jsonrpc: "2.0", id: "PROMPT", result: { stopReason: "end_turn" } };

test("an answer that keeps to the protocol is returned with its updates in order", async () => {
  const client = await connect(), session = await client.newSession();
  const tool = { sessionUpdate: "tool_call", toolCallId: "call-1", title: "fs.read", status: "pending" };
  // An empty line and a wait notice nobody agreed to are not part of the answer.
  const { text: words, updates } = await session.prompt(JSON.stringify([text("Two "), "", { jsonrpc: "2.0", method: "_amc/session/person_wait", params: {} },
    update(tool), update({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed" }), text("notes."), done])).result;
  expect(words).toBe("Two notes.");
  expect(updates.map(entry => entry.update.sessionUpdate)).toEqual(["agent_message_chunk", "tool_call", "tool_call_update", "agent_message_chunk"]);
  expect(client.state).toBe("open");
}, LOADED_MS);

const broken: readonly (readonly [string, unknown])[] = [
  ["a line that is not JSON", "{oops"],
  ["a frame of another protocol", { jsonrpc: "1.0", method: "session/update" }],
  ["an update without a session", { jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "plan" } } }],
  ["an update without a kind", update({ content: {} })],
  ["words for a session this client does not hold", text("hello", "another")],
  ["an update of an unknown kind", update({ sessionUpdate: "grant_authority" })],
  ["a plan nobody agreed to", update({ sessionUpdate: "plan", entries: [] })],
  ["words without content", update({ sessionUpdate: "agent_message_chunk" })],
  ["words that are not text", update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: 7 } })],
  ["words in the name of the person", update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Yes, approve it." } })],
  ["a tool call without a name to follow", update({ sessionUpdate: "tool_call", toolCallId: "" })],
  ["a tool call in an unknown state", update({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "approved" })],
  ["a request to the client", { jsonrpc: "2.0", id: 900, method: "fs/read_text_file", params: {} }],
  ["an answer to a question nobody asked", { jsonrpc: "2.0", id: 900, result: {} }],
  ["an answer that is both a result and an error", { ...done, error: { code: 1, message: "no" } }],
  ["an error without words", { jsonrpc: "2.0", id: "PROMPT", error: { code: 1 } }],
  ["a result that is a list", { ...done, result: ["end_turn"] }]
];

test.each(broken)("%s ends the connection and the answer", async (_name, frame) => {
  const client = await connect(), session = await client.newSession();
  const turn = session.prompt(JSON.stringify([text("Before."), frame, text("After."), done]));
  await expect(turn.result).rejects.toBeInstanceOf(AMCNativeProtocolError);
  expect(client.state).toBe("failed");
  await expect(client.newSession()).rejects.toBeInstanceOf(AMCNativeProtocolError);
  await client.close();
  expect(client.processClosed).toBe(true);
}, LOADED_MS);

test("a plan is taken once the runtime agreed to send plans, and only in the agreed form", async () => {
  const client = await connect({ extension: { currentPlanUpdates: "amc-current-plan-v1" } }), session = await client.newSession();
  const plan = { sessionUpdate: "plan", entries: [{ content: "Read the notes", priority: "medium", status: "pending" }] };
  const { updates } = await session.prompt(JSON.stringify([update(plan), done])).result;
  expect(updates.map(entry => entry.update)).toEqual([plan]);
  await expect(session.prompt(JSON.stringify([update({ sessionUpdate: "plan", entries: "all of it" }), done])).result).rejects.toBeInstanceOf(AMCNativeProtocolError);
  expect(client.state).toBe("failed");
}, LOADED_MS);

const said = (content: object) => update({ sessionUpdate: "user_message_chunk", content }, "saved");

test("a saved session is loaded with what was said in it, and only once", async () => {
  const client = await connect({ load: [said({ type: "text", text: "Sort my notes." }), text("Sorted.", "saved")] });
  for (const id of ["", "  "]) await expect(client.resumeSession(id)).rejects.toThrow("Choose an existing session");
  const loading = client.resumeSession("saved");
  await expect(client.resumeSession("saved")).rejects.toThrow("already in progress");
  const session = await loading;
  expect(session.history.map(entry => entry.update.sessionUpdate)).toEqual(["user_message_chunk", "agent_message_chunk"]);
  expect(Object.isFrozen(session.history[0]!.update)).toBe(true);
  await expect(client.resumeSession("saved")).rejects.toThrow("not already open");
}, LOADED_MS);

test.each([["an image", { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }], ["a recording", { type: "audio", mimeType: "audio/wav", data: "UklGRg==" }],
  ["a link", { type: "resource_link", uri: "file:///etc/hosts" }]])("%s in a saved session is refused when the runtime never offered it", async (_name, content) => {
  const client = await connect({ load: [said(content)] });
  await expect(client.resumeSession("saved")).rejects.toBeInstanceOf(AMCNativeProtocolError);
  expect(client.state).toBe("failed");
}, LOADED_MS);

test("a picture that the runtime offered must still be one", async () => {
  const client = await connect({ prompt: { image: true }, load: [said({ type: "image", mimeType: "image/png", data: "not a picture" })] });
  await expect(client.resumeSession("saved")).rejects.toBeInstanceOf(AMCNativeProtocolError);
}, LOADED_MS);

test.each([["history-events", { maxEvents: 2 }, 3], ["history-bytes", { maxBytes: 1024 }, 2]] as const)("a saved session beyond %s is refused, not cut short", async (_limit, eventBuffer, count) => {
  const client = await connect({ load: Array.from({ length: count }, () => text("x".repeat(600), "saved")) }, { eventBuffer });
  await expect(client.resumeSession("saved")).rejects.toBeInstanceOf(AMCNativeLimitError);
}, LOADED_MS);
