/// <reference types="node" />
import { createServer } from "node:http";
import { expect, test } from "vitest";
import { startDemoUpstream } from "../src/demo/demoRun.js";
import { startFakeOpenAiServer } from "../src/e2e/smokeSteps.js";

async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await new Promise<number>((done) => probe.listen(0, "127.0.0.1", () => done((probe.address() as { port: number }).port)));
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
}

const standIns: Readonly<Record<string, { model: string; start: () => Promise<{ baseUrl: string; close: () => Promise<void> }> }>> = {
  "The demo's stand-in for an AI": { model: "gpt-4o-demo", start: async () => startDemoUpstream("127.0.0.1", await freePort()) },
  "The self-test's stand-in for an AI": { model: "gpt-test", start: () => startFakeOpenAiServer() }
};

test.each(Object.keys(standIns))("%s answers 400 to a question that is no JSON, and then the next question", async (name) => {
  const { model, start } = standIns[name]!, server = await start();
  const ask = (body: string): Promise<Response> => fetch(`${server.baseUrl}/v1/chat/completions`, { method: "POST", body, signal: AbortSignal.timeout(5_000) });
  try {
    for (const body of ["{", "", "[]", "7", "{\"model\":7}"]) expect((await ask(body)).status, JSON.stringify(body)).toBe(400);
    const named = await ask(JSON.stringify({ model: "mine", messages: [] }));
    expect([named.status, (await named.json() as { model: string }).model]).toEqual([200, "mine"]);
    expect((await (await ask("{}")).json() as { model: string }).model).toBe(model);
    expect(await (await fetch(`${server.baseUrl}/v1/models`)).json()).toEqual({ object: "list", data: [{ id: model }] });
    expect((await fetch(`${server.baseUrl}/v1/chat/completions`)).status).toBe(404);
  } finally { await server.close(); }
});
