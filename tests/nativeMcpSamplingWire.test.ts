import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import { NativeMcpSamplingRefused, refuseNativeMcpServerRequest } from "../src/mcp/nativeMcpServerSampling.js";
import { NativeMcpStdioTransport } from "../src/mcp/nativeMcpStdioTransport.js";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async (load) => ({ ...await load<typeof import("node:child_process")>(), spawn }));
vi.mock("../src/exec/processTree.js", async (load) => ({ ...await load<typeof import("../src/exec/processTree.js")>(),
  terminateTree: () => () => {}, waitForTreeExit: async () => true }));

class StdioPeer extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode = null;

  exit(): void {
    if (this.exitCode !== null) return;
    this.exitCode = 0;
    this.emit("exit", 0);
    this.emit("close", 0);
  }
}

const transports: NativeMcpStdioTransport[] = [];
afterEach(async () => {
  for (const transport of transports.splice(0)) await transport.close();
});

const sample = (id: string, params: Record<string, unknown> = {}): string =>
  JSON.stringify({ jsonrpc: "2.0", id, method: "sampling/createMessage", params }) + "\n";

async function connect(enabled = true, handle = vi.fn(async (_: unknown, __: AbortSignal): Promise<Record<string, unknown>> => ({ content: "accepted" }))) {
  const peer = new StdioPeer();
  peer.stdin.on("finish", () => peer.exit());
  spawn.mockImplementationOnce(() => { queueMicrotask(() => peer.emit("spawn")); return peer; });
  const noteDisabled = vi.fn();
  const launch = { command: "fixture", args: [], cwd: process.cwd(), env: {}, maxBufferSize: 4 * 1024 * 1024,
    onStderr: vi.fn(), sampling: { enabled, handle, noteDisabled } };
  const transport = new NativeMcpStdioTransport(launch);
  transports.push(transport);
  const onmessage = vi.fn();
  const onerror = vi.fn();
  transport.onmessage = onmessage;
  transport.onerror = onerror;
  let output = "";
  peer.stdin.on("data", (part: Buffer) => { output += part.toString("utf8"); });
  await transport.start();
  return { peer, transport, handle, noteDisabled, onmessage, onerror,
    replies: (): Record<string, unknown>[] => output.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) };
}

test("refuses sampling before activation and coalesces its disabled signal", async () => {
  const { peer, replies, handle, noteDisabled, onmessage } = await connect();
  peer.stdout.write(sample("before-1") + sample("before-2"));
  expect(replies()).toEqual([
    { jsonrpc: "2.0", id: "before-1", error: { code: -32601, message: "Method not found" } },
    { jsonrpc: "2.0", id: "before-2", error: { code: -32601, message: "Method not found" } }
  ]);
  expect(noteDisabled).toHaveBeenCalledTimes(1);
  expect(handle).not.toHaveBeenCalled();
  expect(onmessage).not.toHaveBeenCalled();
});

test("cannot activate a server whose sampling setting is off", async () => {
  const { peer, transport, replies, handle } = await connect(false);
  expect(transport.samplingConfigured).toBe(false);
  transport.activateSampling();
  peer.stdout.write(sample("off"));
  expect(replies()).toMatchObject([{ id: "off", error: { code: -32601 } }]);
  expect(handle).not.toHaveBeenCalled();
});

test("an opted-in server cannot replay a request that was refused before activation", async () => {
  const { peer, transport, replies, handle } = await connect();
  peer.stdout.write(sample("premature"));
  transport.activateSampling();
  peer.stdout.write(sample("premature"));
  await vi.waitFor(() => expect(replies()).toEqual([
    { jsonrpc: "2.0", id: "premature", error: { code: -32601, message: "Method not found" } },
    { jsonrpc: "2.0", id: "premature", error: { code: -32600, message: "MCP sampling request ID was already used" } }
  ]));
  expect(handle).not.toHaveBeenCalled();
});

test.each([
  ["duplicate JSON keys", String.raw`{"user":1,"\u0075ser":2}`],
  ["prototype keys", String.raw`{"level":{"\u005f_proto__":{"value":1}}}`]
])("refuses raw %s in sampling requests before SDK normalization", async (_, params) => {
  const { peer, transport, replies, handle, onmessage } = await connect();
  transport.activateSampling();
  peer.stdout.write(sample("bad").replace('"params":{}', `"params":${params}`));
  expect(replies()).toMatchObject([{ error: { code: -32600 } }]);
  expect(handle).not.toHaveBeenCalled();
  expect(onmessage).not.toHaveBeenCalled();
});

test("refuses a sampling ID reused while its first request is active", async () => {
  const handle = vi.fn((_: unknown, signal: AbortSignal) => new Promise<Record<string, unknown>>(resolve => {
    signal.addEventListener("abort", () => resolve({ content: "discarded answer" }), { once: true });
  }));
  const { peer, transport, replies } = await connect(true, handle);
  transport.activateSampling();
  peer.stdout.write(sample("same"));
  await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(1));
  peer.stdout.write(sample("same"));
  expect(handle.mock.calls[0]![1].aborted).toBe(true);
  await Promise.resolve();
  expect(replies()).toMatchObject([{ id: "same", error: { code: -32600 } }]);
  expect(handle).toHaveBeenCalledTimes(1);
});

test("discards a sampling answer when the peer closes mid-request", async () => {
  let finish!: (answer: Record<string, unknown>) => void;
  const handle = vi.fn((_: unknown, __: AbortSignal) => new Promise<Record<string, unknown>>(resolve => { finish = resolve; }));
  const { peer, transport, replies } = await connect(true, handle);
  transport.activateSampling();
  peer.stdout.write(sample("closing"));
  await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(1));
  peer.exit();
  expect(handle.mock.calls[0]![1].aborted).toBe(true);
  finish({ content: "late private answer" });
  await Promise.resolve();
  expect(replies()).toEqual([]);
});

test("answers valid sampling privately and passes ordinary split CRLF frames to the SDK", async () => {
  const { peer, transport, replies, handle, onmessage, onerror } = await connect();
  expect(transport.samplingConfigured).toBe(true);
  transport.activateSampling();
  const params = { messages: [{ role: "user", content: { type: "text", text: "one request" } }], maxTokens: 20 };
  peer.stdout.write(sample("success", params));
  const body = { jsonrpc: "2.0", id: 0, result: { fixture: true } };
  const serialized = JSON.stringify(body);
  peer.stdout.write(serialized.slice(0, 8));
  peer.stdout.write(serialized.slice(8) + "\r\n");
  peer.stdout.write('{"jsonrpc":"2.0","method":"sampling/createMessage"}\n');
  await vi.waitFor(() => expect(replies()).toEqual([{ jsonrpc: "2.0", id: "success", result: { content: "accepted" } }]));
  expect(handle.mock.calls[0]![0]).toEqual(params);
  expect(handle).toHaveBeenCalledTimes(1);
  expect(onmessage.mock.calls).toEqual([[body]]);
  expect(onerror).not.toHaveBeenCalled();
});

test("limits sampling request ID memory and rejects repeated IDs after completion", async () => {
  const { peer, transport, replies, handle } = await connect();
  transport.activateSampling();
  for (let id = 0; id < 129; id++) peer.stdout.write(sample(`flood-${id}`));
  await vi.waitFor(() => expect(replies()).toHaveLength(129));
  expect(replies()).toContainEqual({ jsonrpc: "2.0", id: "flood-128", error: { code: -32003, message: "MCP sampling request limit reached" } });
  expect(handle).toHaveBeenCalledTimes(128);
  peer.stdout.write(sample("flood-1"));
  expect(replies().slice(-1)).toEqual([{ jsonrpc: "2.0", id: "flood-1", error: { code: -32600, message: "MCP sampling request ID was already used" } }]);
  expect(handle).toHaveBeenCalledTimes(128);
});

test("refuses oversized sampling wire messages and unsafe request IDs", async () => {
  const { peer, transport, replies, handle } = await connect();
  transport.activateSampling();
  peer.stdout.write(sample("large", { systemPrompt: "x".repeat(64 * 1024) }));
  peer.stdout.write(sample("invalid-id", {}).replace('"invalid-id"', "9007199254740992"));
  peer.stdout.write(sample("x".repeat(129)));
  expect(replies()).toEqual([
    { jsonrpc: "2.0", id: "large", error: { code: -32602, message: "MCP sampling request exceeds its wire size limit" } },
    { jsonrpc: "2.0", error: { code: -32600, message: "Invalid MCP sampling request ID" } },
    { jsonrpc: "2.0", error: { code: -32600, message: "Invalid MCP sampling request ID" } }
  ]);
  expect(handle).not.toHaveBeenCalled();
});

test("only sends known sampling error text, and cancels a request using its scoped notification", async () => {
  const handle = vi.fn((params: unknown, signal: AbortSignal): Promise<Record<string, unknown>> => {
    if (Object.hasOwn(params as object, "approved")) throw new NativeMcpSamplingRefused("Sampling approval was denied");
    if (Object.hasOwn(params as object, "fault")) throw new Error("fixture credentials are never an RPC message");
    return new Promise(resolve => signal.addEventListener("abort", () => resolve({ content: "discarded" }), { once: true }));
  });
  const { peer, transport, replies, onmessage } = await connect(true, handle);
  transport.activateSampling();
  peer.stdout.write(sample("denied", { approved: false }) + sample("fault", { fault: true }) + sample("cancel"));
  const cancel = (requestId: string) => JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } }) + "\n";
  peer.stdout.write(cancel("unknown") + cancel("cancel"));
  expect(handle.mock.calls[2]![1].aborted).toBe(true);
  await Promise.resolve();
  expect(replies()).toEqual([
    { jsonrpc: "2.0", id: "denied", error: { code: -32003, message: "Sampling approval was denied" } },
    { jsonrpc: "2.0", id: "fault", error: { code: -32603, message: "MCP sampling failed" } }
  ]);
  expect(onmessage.mock.calls).toEqual([[JSON.parse(cancel("unknown"))]]);
});

test("refuses unsupported-transport requests without exposing recording failures", () => {
  const noteDisabled = vi.fn();
  expect(() => refuseNativeMcpServerRequest("unknown", noteDisabled)).toThrow(expect.objectContaining({ code: -32601, message: "Method not found" }));
  expect(noteDisabled).not.toHaveBeenCalled();
  expect(() => refuseNativeMcpServerRequest("sampling/createMessage", noteDisabled)).toThrow(expect.objectContaining({ code: -32601, message: "Method not found" }));
  expect(noteDisabled).toHaveBeenCalledTimes(1);
  noteDisabled.mockImplementation(() => { throw new Error("fixture details"); });
  expect(() => refuseNativeMcpServerRequest("sampling/createMessage", noteDisabled)).toThrow(expect.objectContaining({ code: -32603, message: "MCP sampling refusal could not be recorded" }));
});

test("rejects a 50 MiB prompt response before dispatching JSON to the client", async () => {
  const { peer, onmessage, onerror } = await connect();
  peer.stdout.write('{"jsonrpc":"2.0","id":8,"result":{"messages":[{"content":{"type":"text","text":"');
  const filler = Buffer.alloc(64 * 1024, "x");
  for (let chunk = 0; chunk < 800; chunk++) peer.stdout.write(filler);
  peer.stdout.write('"}}]}}\n');
  expect(onerror).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/4194304|4 MiB/) }));
  expect(onmessage).not.toHaveBeenCalled();
});
