/** What the native client asks a runtime for, and what it refuses to ask. A scripted program stands in for the runtime and writes down every request. */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { AMCNativeCancelledError, AMCNativeClient, AMCNativeInputError, AMCNativeProtocolError, AMCNativeRefusedError,
  type AMCNativeClientOptions } from "../../src/sdk/nativeAgentClient.js";
import { imageInput } from "../fixtures/nativeAcpImageRuntime.js";
import { audioInput } from "../fixtures/nativeSignedAudio.js";

const LOADED_MS = 120_000;
const PEER = String.raw`
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const [config, log, ...args] = process.argv.slice(2);
const { agent = 'agent-maturity-compass', api = 1, extension = {}, answers = {}, cli } = JSON.parse(readFileSync(config, 'utf8'));
const note = value => appendFileSync(log, JSON.stringify(value) + '\n');
if (args[0] !== 'acp') {
  note({ cli: args });
  process.stdout.write(JSON.stringify(cli.output), () => process.exit(cli.code));
} else createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  note({ method, params });
  const send = (key, value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, [key]: value }) + '\n');
  if (method === 'initialize') send('result', { protocolVersion: 1, agentInfo: { name: agent }, agentCapabilities: { _meta: { 'dev.agentmaturity.amc': { executionApi: api, ...extension } } } });
  else if (answers[method] === 'hold') return;
  else if (answers[method]?.code) send('error', answers[method]);
  else if (method === 'session/new') send('result', { sessionId: 'desk' });
  else if (id !== undefined) send('result', answers[method] ?? {});
});
`;

const roots: string[] = [], clients: AMCNativeClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Peer { agent?: string; api?: number; extension?: object; answers?: Record<string, object | "hold">; cli?: { output: unknown; code: number } }
function peer(config: Peer = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-native-requests-"))); roots.push(root);
  const script = join(root, "peer.mjs"), file = join(root, "peer.json"), log = join(root, "log.jsonl");
  writeFileSync(script, PEER); writeFileSync(file, JSON.stringify(config)); writeFileSync(log, "");
  const options: AMCNativeClientOptions = { workspace: root, provider: "stub", command: [process.execPath, script, file, log], timeoutMs: 60_000 };
  const seen = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { method?: string; params?: Record<string, unknown>; cli?: string[] });
  return { options, seen, async start(over: Partial<AMCNativeClientOptions> = {}) {
    const client = await AMCNativeClient.start({ ...options, ...over });
    clients.push(client);
    return client;
  } };
}

test("settings that cannot be meant are refused before a program starts", async () => {
  const { options, seen } = peer();
  const bad: readonly (readonly [Partial<Record<keyof AMCNativeClientOptions, unknown>>, string])[] = [
    [{ workspace: " " }, "explicit native workspace"], [{ workspace: "a\0b" }, "explicit native workspace"],
    [{ provider: "" }, "explicit provider"], [{ provider: "openai" }, "accessible model"], [{ model: " " }, "accessible model"],
    [{ timeoutMs: 0 }, "timeoutMs must be"], [{ timeoutMs: 2 ** 31 }, "timeoutMs must be"], [{ resyncOnOverflow: "yes" }, "must be a boolean"],
    [{ maxTokens: 0 }, "positive integers"], [{ maxSteps: 1.5 }, "positive integers"],
    [{ command: [] }, "command must contain"], [{ command: [" "] }, "command must contain"], [{ command: [process.execPath, "a\0b"] }, "command must contain"],
    [{ toolNames: ["fs.read"] }, "pinned workspace policy"], [{ tools: "workspace", toolNames: ["fs.read"] }, "pinned workspace policy"],
    [{ tools: "workspace", expectedToolsDigest: "a".repeat(64), toolNames: ["fs.read", "fs.read"] }, "distinct tools"],
    [{ validationConfig: "checks.yaml", validate: [] }, "one through eight"], [{ validationConfig: "checks.yaml", validate: ["unit", "unit"] }, "one through eight"],
    [{ validationConfig: "checks.yaml", validate: ["../unit"] }, "one through eight"], [{ validate: ["unit"] }, "explicit operator config"],
    [{ startupSignal: {} }, "AbortSignal"]
  ];
  for (const [over, words] of bad) await expect(AMCNativeClient.start({ ...options, ...over } as AMCNativeClientOptions), JSON.stringify(over)).rejects.toThrow(words);
  await expect(AMCNativeClient.start(null as unknown as AMCNativeClientOptions)).rejects.toThrow("must be an object");
  await expect(AMCNativeClient.start({ ...options, startupSignal: AbortSignal.abort() })).rejects.toBeInstanceOf(AMCNativeCancelledError);
  expect(seen()).toEqual([]);
}, LOADED_MS);

test("another program, or an older runtime, is not taken for AMC", async () => {
  await expect(peer({ agent: "another-agent" }).start()).rejects.toThrow("unsupported native agent identity");
  await expect(peer({ api: 2 }).start()).rejects.toThrow("does not speak execution API");
  await expect(peer().start({ resyncOnOverflow: true })).rejects.toThrow("requires session pages");
  await expect(peer().start({ command: [join(tmpdir(), "amc-no-such-program")] })).rejects.toBeInstanceOf(AMCNativeProtocolError);
}, LOADED_MS);

test("what a runtime does not offer is refused here and never sent", async () => {
  const { start, seen } = peer(), client = await start(), session = await client.newSession();
  const sent = seen().length;
  const refused: readonly (readonly [string, () => unknown])[] = [
    ["lineage forks", () => client.forkSession("desk")], ["session loading", () => client.resumeSession("old")], ["committed session pages", () => client.readSessionPage("desk")],
    ["individual submission withdrawal", () => session.withdraw("message-1")], ["per-mount MCP status", () => client.mcpStatus("desk")], ["resumable writer release", () => session.release()],
    ["durable client request identities", async () => session.prompt("Hello", { clientRequestId: "message-1" })],
    ["image input", async () => session.prompt("Look", { images: [imageInput()] })],
    ["amc-image-input@2", async () => session.promptParts([{ type: "image", image: imageInput() }, { type: "text", text: "Look" }])],
    ["amc-audio-input@1", async () => session.promptAudioParts([{ type: "audio", audio: audioInput() }])]
  ];
  for (const [words, call] of refused) {
    const error = await Promise.resolve().then(call).then(() => null, (reason: unknown) => reason);
    expect(error, words).toBeInstanceOf(AMCNativeRefusedError);
    expect((error as Error).message).toContain(words);
  }
  expect(seen()).toHaveLength(sent);
  // A refused release leaves the session usable.
  expect([session.lifecycle, client.state]).toEqual(["accepted", "open"]);
}, LOADED_MS);

test("requests for a session, a message or words that cannot be right are refused here", async () => {
  const offers = { lineageFork: "verified-parent-reference", withdrawSubmission: true, releaseSession: true, clientRequestIds: true };
  const { start, seen } = peer({ extension: offers, answers: { "session/prompt": "hold", "_amc/session/withdraw": { withdrawn: "maybe" } } });
  const client = await start(), session = await client.newSession(), sent = seen().length;
  await expect(client.forkSession(" ")).rejects.toThrow("Choose the session to fork");
  await expect(client.withdrawSubmission("desk", "")).rejects.toBeInstanceOf(AMCNativeInputError);
  await expect(client.withdrawSubmission("other", "message-1")).rejects.toThrow("owned usable session");
  await expect(client.mcpStatus("other")).rejects.toThrow("owned usable session");
  expect(() => session.prompt("half \ud800 pair")).toThrow("losslessly");
  expect(() => session.prompt("  ")).toThrow("must contain text");
  expect(() => session.prompt("Hello", { clientRequestId: "two words" })).toThrow("visible ASCII");
  expect(() => session.prompt("Hello", { signal: AbortSignal.abort() })).toThrow(AMCNativeCancelledError);
  expect(seen()).toHaveLength(sent);

  const turn = session.prompt("Hello");
  turn.result.catch(() => undefined);
  expect(() => session.prompt("Again")).toThrow("already active");
  await expect(session.release()).rejects.toThrow("active prompt");
  await expect(session.withdraw("message-1")).rejects.toThrow("invalid outcome");
}, LOADED_MS);

test("a runtime that hands out one session twice is not trusted further", async () => {
  const client = await peer().start();
  await client.newSession();
  await expect(client.newSession()).rejects.toThrow("repeated session identity");
  expect(client.state).toBe("failed");
}, LOADED_MS);

test("a released session is asked for once and its handle does no more", async () => {
  const { start, seen } = peer({ extension: { releaseSession: true } }), client = await start(), session = await client.newSession();
  const first = session.release();
  expect(session.lifecycle).toBe("releasing");
  expect(() => session.prompt("Hello")).toThrow("Wait for writer release");
  expect(session.release()).toBe(first);
  await first;
  await session.release();
  expect(session.lifecycle).toBe("released");
  await expect(session.closeAndVerify()).rejects.toThrow("has been released");
  expect(seen().filter(row => row.method === "_amc/session/release").map(row => row.params)).toEqual([{ sessionId: "desk" }]);
}, LOADED_MS);

test("ending the client gives back its sessions first, and says when one did not let go", async () => {
  const good = peer({ extension: { releaseSession: true } }), client = await good.start();
  await client.newSession();
  await client.dispose();
  expect(good.seen().at(-1)).toMatchObject({ method: "_amc/session/release" });
  expect([client.state, client.processExit]).toEqual(["closed", { exitCode: 0, signal: null }]);
  expect(client.closedProcessId).toEqual(expect.any(Number));

  const stuck = await peer({ extension: { releaseSession: true }, answers: { "_amc/session/release": { code: -32000, message: "busy" } } }).start();
  await stuck.newSession();
  await expect(stuck.dispose()).rejects.toThrow("did not release cleanly");
  expect(stuck.processClosed).toBe(true);
}, LOADED_MS);

test("a message larger than one frame, and one question too many, are refused without ending the client", async () => {
  const { start } = peer({ extension: { lineageFork: "verified-parent-reference" }, answers: { "_amc/session/fork": "hold" } });
  const client = await start(), session = await client.newSession();
  await expect(session.prompt("x".repeat(300 * 1024)).result).rejects.toThrow("exceeds the ACP ingress frame limit");
  const waiting = Array.from({ length: 32 }, () => client.forkSession("desk"));
  for (const question of waiting) question.catch(() => undefined);
  await expect(client.forkSession("desk")).rejects.toThrow("too many native requests");
  expect(client.state).toBe("open");
}, LOADED_MS);

const phases = { admission: "succeeded", "model-completion": "succeeded", "side-effect-completion": "unknown", "evidence-verification": "failed" };

test("a failed check of the finished record says what did run, for this session only", async () => {
  for (const sessionId of ["desk", "another"]) {
    const { start, seen } = peer({ cli: { code: 3, output: { execution: { sessionId, phases, receiptStates: [], recheckFailures: [] } } } });
    const client = await start(), session = await client.newSession();
    const error = await session.closeAndVerify().then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(AMCNativeRefusedError);
    expect(error).toMatchObject({ code: 3, data: sessionId === "desk" ? { execution: { phases } } : undefined });
    expect(seen().at(-1)).toEqual({ cli: ["agent-loop", "verify", "desk", "--json"] });
    await expect(client.verifySession("another")).rejects.toThrow("not owned");
  }
}, LOADED_MS);

test("open questions for a reviewer are read from the approval engine, and an unreadable list is not an empty one", async () => {
  const row = { approvalRequestId: "apprreq_1", requestDigestSha256: "d".repeat(64), actionClass: "WRITE_HIGH", riskTier: "high" };
  const { start, seen } = peer({ cli: { code: 0, output: { requests: [{ ...row, note: "private" }, null] } } });
  expect(await (await start({ agentId: "desk-agent" })).pendingApprovals()).toEqual([row]);
  expect(seen().at(-1)).toEqual({ cli: ["approvals", "list", "--agent=desk-agent", "--status=pending", "--json"] });
  for (const cli of [{ code: 1, output: { requests: [] } }, { code: 0, output: {} }])
    await expect((await peer({ cli }).start()).pendingApprovals()).rejects.toThrow("approval inbox is unavailable");
}, LOADED_MS);
