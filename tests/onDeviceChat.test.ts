/// <reference types="node" />
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { chatMaxTokens } from "../src/llm/chatOutputLimit.js";
import { deviceQuestionProblem, onDeviceChatEncoder as encoder } from "../src/llm/request/onDeviceChatEncoder.js";
import { ON_DEVICE_MODEL, ON_DEVICE_ORIGIN, ON_DEVICE_PATH, onDeviceTransport, approvedExampleTransport } from "../src/llm/providers/onDevice.js";
import type { EncodableMessage } from "../src/llm/request/requestSpec.js";

const resources = vi.hoisted(() => ({ path: "" }));
// The worker sandbox denies Unix listeners. Substitute loopback only for this fixture's socket.
vi.mock("node:http", async importOriginal => {
  const http = await importOriginal<typeof import("node:http")>();
  const { readFileSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  return { ...http, request(options: import("node:http").RequestOptions, accept: (response: import("node:http").IncomingMessage) => void) {
    if (!options.socketPath) return http.request(options, accept);
    const { socketPath, ...rest } = options;
    const port = Number(readFileSync(join(dirname(socketPath), "port"), "utf8"));
    return http.request({ ...rest, host: "127.0.0.1", port }, accept);
  } };
});
vi.mock("../src/llm/providers/desktopRuntime.js", () => ({ bundledMacResources: () => resources.path }));
const message = (role: "user" | "assistant", text: string): EncodableMessage => ({ role, parts: [{ kind: "text", text }] });
const chat = (...messages: EncodableMessage[]) => ({ messages, tools: null, model: ON_DEVICE_MODEL, params: { max_tokens: 1024 }, system: "Hello" });
const question = message("user", "Today?");
test("keeps only the newest complete pairs, counting Hindi bytes, and rejects an oversized or ambiguous question", () => {
  const rows = Array.from({ length: 100 }, (_, i) => message(i % 2 ? "assistant" : "user", i + "नमस्ते".repeat(10)));
  const request = chat(...rows, question);
  expect(chatMaxTokens("ondevice", ON_DEVICE_MODEL)).toBe(1024);
  const body = JSON.parse(encoder.encode(request).toString());
  expect(body.messages[0]).toEqual({ role: "system", content: "Hello" });
  expect(body.messages[1].content.startsWith("66न")).toBe(true);
  expect(body.messages.at(-1).content).toBe("Today?");
  expect(encoder.leftOut?.(request)).toBe(66);
  const unsafe = chat(message("user", "old"), message("assistant", "bad <|"), ...rows.slice(-2), question);
  expect(encoder.leftOut?.(unsafe)).toBe(2);
  expect(() => encoder.encode(chat(message("user", "अ".repeat(2300))))).toThrow(/fewer words/);
  expect(() => encoder.encode(chat(message("user", "<|")))).toThrow(/Take them out/);
  const note = "Current runtime context. " + "x".repeat(450), largest = [12500, 12700, 13700].filter(n => deviceQuestionProblem("a".repeat(n)) === null).at(-1)!;
  expect(largest).toBe(12500);
  expect(() => encoder.encode(chat(message("user", "a".repeat(largest) + "\n\n" + note)))).not.toThrow();
});

test("a stand-in engine receives the signed body unchanged and a reviewed example still refuses a conversation", async () => {
  resources.path = mkdtempSync(join(tmpdir(), "engine-"));
  const dir = join(resources.path, "inference");
  mkdirSync(dir);
  for (const asset of ["model.gguf", "llama-server"]) writeFileSync(join(dir, asset), "");
  writeFileSync(join(dir, "serve.mjs"), `
    import { createServer } from "node:http";
    const server = createServer((req, res) => { if (req.url === "/health") res.end(); else req.pipe(res); });
    import { writeFileSync, unlinkSync } from "node:fs";
    server.listen(0, "127.0.0.1", () => writeFileSync("port", String(server.address().port)));
    process.stdin.resume().on("end", () => server.close(() => unlinkSync("port")));
  `);
  const body = encoder.encode(chat(message("user", "old"), message("assistant", "answer"), question));
  const request = { method: "POST" as const, url: ON_DEVICE_ORIGIN + ON_DEVICE_PATH, body, headers: {} };
  const approve = vi.fn();
  await expect(approvedExampleTransport(approve)(request)).rejects.toThrow();
  expect(approve).not.toHaveBeenCalled();
  const response = await onDeviceTransport(request);
  const chunks: Buffer[] = [];
  for await (const chunk of response.body) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks)).toEqual(body);
}, 45_000);
