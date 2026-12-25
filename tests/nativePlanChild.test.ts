/** A chat with the plan through the real `amc acp` child (dist/cli.js). Only its calls to OpenAI's address go to a server in this file. */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { AMCNativeClient } from "../src/sdk/nativeAgentClient.js";
import { a4Workspace, serviceFor } from "./a4/a4Harness.js";
import { responsesImageStream } from "./fixtures/nativeResponsesImageStream.js";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

afterEach(() => { vi.restoreAllMocks(); cleanupGovernanceFixtures(); });

const filesWith = (root: string, needles: readonly string[]): string[] => readdirSync(root, { withFileTypes: true, recursive: true })
  .filter(file => file.isFile()).map(file => join(file.parentPath, file.name))
  .filter(path => { const bytes = readFileSync(path); return needles.some(needle => bytes.includes(needle)); });

test("a person holds a chat on the plan, reads why it stopped, and the pass is in no file, view or command line", async () => {
  clearAgentMarkersForTest();
  const seen: { body: Record<string, unknown>; authorization?: string }[] = [];
  let answer: (res: ServerResponse) => Promise<void> | void = () => {};
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk)).on("end", () => {
      seen.push({ body: JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>, authorization: req.headers.authorization });
      void answer(res);
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const words = (text: string, phase?: string) => async (res: ServerResponse) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for await (const chunk of responsesImageStream({ text, phase, reasoning: "rs_" + randomUUID() }).body) res.write(chunk);
    res.end();
  };
  const preload = join(mkdtempSync(join(tmpdir(), "plan-child-")), "openai.mjs");
  writeFileSync(preload, `const real = globalThis.fetch;
    globalThis.fetch = (url, init) => String(url) === "https://api.openai.com/v1/responses"
      ? real("http://127.0.0.1:${(server.address() as AddressInfo).port}/", init) : Promise.reject(new Error("No other address in this test."));`);
  const start = AMCNativeClient.start.bind(AMCNativeClient);
  let commandLines = "";
  vi.spyOn(AMCNativeClient, "start").mockImplementation(async options => {
    Object.assign(options, { command: [process.execPath, "--import", preload, resolve("dist/cli.js")] });
    const client = await start(options);
    commandLines += execFileSync("/bin/ps", ["-axo", "args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return client;
  });
  const { workspace, owner } = a4Workspace({ solo: true });
  const service = serviceFor(workspace), passes: string[] = [];
  const actor = { principalId: "session:LOCAL_USER:" + owner.userId, agentId: "default", demo: false, plan: { signedIn: async () => true, forget: vi.fn(),
    open: async () => { passes.push("pass-" + randomUUID()); return { secret: passes.at(-1)!, usableForMs: 3_500_000 }; } } };
  try {
    answer = words("The first answer.", "final_answer");
    const { taskId } = await service.start(actor, { agentId: "default", clientRequestId: randomUUID(), provider: "chatgpt", tools: "none", model: "test-model", prompt: "First question" });
    const task = () => service.poll(actor, taskId).task;
    const settled = (state: string) => vi.waitFor(() => expect(task(), task().error ?? "").toMatchObject({ state }), { timeout: 30_000, interval: 200 });
    await settled("idle");
    expect(JSON.stringify(service.poll(actor, taskId).events)).toContain("The first answer.");
    expect(commandLines).toContain("chatgpt");

    answer = async res => { res.writeHead(429, { "content-type": "application/json", "retry-after": "600" }).end(JSON.stringify({ error: { code: "chatgpt_usage_limit_exceeded", message: "PRIVATE" } })); };
    await service.turn(actor, taskId, { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Second question" });
    await settled("released");
    expect(task().failure).toMatchObject({ code: "PLAN_USED_UP", returnsAt: expect.any(Number) });
    expect(task().error).toMatch(/^Your ChatGPT plan has nothing left/);
    expect(seen).toHaveLength(2);
    expect(Object.keys(seen[1]!.body).sort()).toEqual(["input", "instructions", "model", "store", "stream"]);
    // AMC adds its own short context (time, folder trust) to each message of the person.
    expect((seen[1]!.body.input as { content: string }[]).filter(m => !m.content.startsWith("Current runtime context."))).toEqual([{ role: "user", content: "First question" },
      { role: "assistant", content: "The first answer.", phase: "final_answer" }, { role: "user", content: "Second question" }]);

    answer = words("Back again.");
    await vi.waitFor(() => expect(task().canResume).toBe(true), { timeout: 30_000, interval: 200 });
    await service.resume(actor, taskId, 2);
    await service.turn(actor, taskId, { clientRequestId: randomUUID(), expectedRevision: 2, prompt: "Third question" });
    await vi.waitFor(() => expect(JSON.stringify(service.poll(actor, taskId).events)).toContain("Back again."), { timeout: 30_000, interval: 200 });
    await settled("idle");
    expect(task().failure).toBeUndefined();

    answer = async res => { res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: "chatgpt_invalid_user", message: "PRIVATE" } })); };
    expect(actor.plan.forget).not.toHaveBeenCalled();
    await service.turn(actor, taskId, { clientRequestId: randomUUID(), expectedRevision: 3, prompt: "Fourth question" });
    await settled("released");
    expect(task().failure).toEqual({ code: "SIGN_IN_AGAIN" });
    expect(actor.plan.forget).toHaveBeenCalledTimes(1);

    answer = async res => { res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: "context_length_exceeded", message: "PRIVATE" } })); };
    await vi.waitFor(() => expect(task().canResume).toBe(true), { timeout: 30_000, interval: 200 });
    await service.resume(actor, taskId, 4);
    await service.turn(actor, taskId, { clientRequestId: randomUUID(), expectedRevision: 4, prompt: "Fifth question" });
    await settled("released");
    expect(task().failure).toEqual({ code: "CHAT_TOO_LONG" });
    // Nothing is asked again by itself on a person's plan.
    expect(seen).toHaveLength(5);
    expect(seen.map(request => request.authorization)).toEqual([passes[0], passes[0], passes[1], passes[1], passes[2]].map(pass => "Bearer " + pass));

    expect(passes.some(pass => commandLines.includes(pass) || JSON.stringify([service.poll(actor, taskId), service.list(actor)]).includes(pass))).toBe(false);
    expect([...filesWith(workspace, passes), ...filesWith(process.env.AMC_HOME!, passes)]).toEqual([]);
    expect(filesWith(workspace, ["PRIVATE"])).toEqual([]);
  } finally { await service.close(); server.closeAllConnections(); server.close(); }
}, 120_000);
