import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { vi } from "vitest";

/** One request that AMC sent to the model. The test writes the answer, piece by piece and when it wants. */
export interface ModelRequest {
  readonly body: { readonly messages: readonly { readonly role: string; readonly content: unknown }[]; readonly [key: string]: unknown };
  write(text: string): void;
  /** The end of the answer, after an optional last piece. */
  finish(text?: string): void;
  /** The model breaks off in the middle. */
  breakOff(): void;
}

/**
 * A model server on this machine at the fixed address of the local provider "lmstudio". It answers only when the test
 * says so. Two test files that run at the same time share the address, so the second one waits until the first is done.
 */
export async function lmStudioStandIn() {
  const asked: ModelRequest[] = [];
  const frame = (res: ServerResponse, value: object): void => { res.write(`data: ${JSON.stringify({ model: "fixture", ...value })}\n\n`); };
  const server = createServer((req, res) => {
    if (req.method !== "POST") { res.writeHead(404).end(); return; } // some program on this machine looks whether LM Studio runs
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk)).on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const write = (content: string): void => { frame(res, { choices: [{ index: 0, delta: { content } }] }); };
      asked.push({ body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as ModelRequest["body"], write, breakOff: () => { res.destroy(); },
        finish: text => {
          if (text !== undefined) write(text);
          frame(res, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
          frame(res, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
          res.end("data: [DONE]\n\n");
        } });
    });
  });
  for (const deadline = Date.now() + 5 * 60_000; !server.listening;) {
    server.listen({ host: "127.0.0.1", port: 1234, exclusive: true });
    try { await once(server, "listening"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || Date.now() > deadline) throw error;
      await new Promise(done => setTimeout(done, 1_000));
    }
  }
  return {
    asked,
    /** The next request to the model. Call it before the step that causes the request. */
    next: async (): Promise<ModelRequest> => {
      const before = asked.length;
      return vi.waitFor(() => { const request = asked[before]; if (!request) throw new Error("The model was not asked yet"); return request; }, { timeout: 60_000, interval: 20 });
    },
    close: (): void => { server.closeAllConnections(); server.close(); }
  };
}
