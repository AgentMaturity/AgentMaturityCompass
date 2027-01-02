/**
 * A stand-in for the AI companies: one small server on this computer. Every address AMC asks is answered here, so no test
 * reaches a real company or a model server that happens to run on the developer's computer.
 */
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { vi } from "vitest";

const ORIGIN = "x-stand-in-origin";
export interface Asked { readonly origin: string; readonly method: string; readonly path: string; readonly headers: IncomingHttpHeaders; readonly body: string }
type Answer = { readonly status?: number; readonly body?: unknown; readonly text?: string } | "offline";

export interface CompanyStandIn {
  /** Every request AMC made, in order. */
  readonly asked: Asked[];
  /** Replaces what the companies answer from now on. */
  answer: (asked: Asked) => Answer | Promise<Answer>;
  /** The untouched network function, for what the person's own browser does. */
  readonly browser: typeof fetch;
  close(): Promise<void>;
}

/** `studio`: the address of a real Studio of the same test; requests to it are left alone. */
export async function companyStandIn(answer: CompanyStandIn["answer"] = () => ({ status: 401 }), studio?: string): Promise<CompanyStandIn> {
  const browser = globalThis.fetch;
  const asked: Asked[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => { chunks.push(chunk); });
    req.on("end", () => {
      const { [ORIGIN]: origin, ...headers } = req.headers;
      const question: Asked = { origin: String(origin), method: req.method ?? "", path: req.url ?? "", headers, body: Buffer.concat(chunks).toString("utf8") };
      asked.push(question);
      void Promise.resolve(standIn.answer(question)).then((reply) => {
        if (reply === "offline") { req.socket.destroy(); return; }
        res.writeHead(reply.status ?? 200, { "content-type": "application/json" });
        res.end(reply.text ?? JSON.stringify(reply.body ?? {}));
      });
    });
  });
  await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); });
  const here = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubGlobal("fetch", (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);
    if (url.origin === studio) return browser(url, init);
    const headers = new Headers(init.headers);
    headers.set(ORIGIN, url.origin);
    return browser(here + url.pathname + url.search, { ...init, headers });
  });
  const standIn: CompanyStandIn = { asked, answer, browser,
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => { done(); }); }) };
  return standIn;
}
