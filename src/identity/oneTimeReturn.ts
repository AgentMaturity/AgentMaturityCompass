/**
 * The way back from a sign-in in the browser: a listener on this computer, on a port of its own, that takes one answer
 * and closes after five minutes. It keeps a code, never a key. A fresh request of the signed-in owner redeems the code.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const LIFETIME_MS = 5 * 60_000;

type ReturnOutcome<Grant> = { readonly state: "waiting" | "denied" | "expired" | "failed" } | { readonly state: "received"; readonly grant: Grant };

export interface OneTimeReturn<Grant> {
  /** Where the company's page sends the browser back to. */
  readonly address: string;
  /** Comes back unchanged with the answer; an answer without it is a stranger's. */
  readonly state: string;
  readonly expiresAt: number;
  close(): void;
  /** What came back so far. Anything but "waiting" is told once. */
  take(): ReturnOutcome<Grant>;
}

export async function oneTimeReturn<Grant>(input: {
  /** The listener is always on 127.0.0.1. This is the name the company allows for it. */
  readonly host: "127.0.0.1" | "localhost";
  readonly path: string;
  /** What the person reads in the browser when it worked. */
  readonly done: string;
  /** What to keep of a well-formed answer; null refuses it. */
  readonly accept: (code: string, query: URLSearchParams, address: string) => Grant | null;
}): Promise<OneTimeReturn<Grant>> {
  const state = randomBytes(32).toString("base64url"), expiresAt = Date.now() + LIFETIME_MS;
  let outcome: ReturnOutcome<Grant> = { state: "waiting" };
  let address: URL;
  const server = createServer({ requestTimeout: 5_000, headersTimeout: 5_000, keepAliveTimeout: 1_000 }, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Connection", "close");
    const reject = () => { res.statusCode = 400; res.end("This sign-in link is invalid or expired. Return to AMC and try again."); };
    if (outcome.state !== "waiting" || Date.now() >= expiresAt || req.method !== "GET" || req.socket.remoteAddress !== "127.0.0.1" ||
        req.headers.host !== address.host || !req.url?.startsWith(input.path + "?") || req.url.length > 8192) return reject();
    const query = new URLSearchParams(req.url.slice(input.path.length + 1));
    const returned = Buffer.from(query.get("state") ?? "");
    if (query.getAll("state").length !== 1 || returned.length !== state.length || !timingSafeEqual(Buffer.from(state), returned)) return reject();
    // A matching state is consumed on success, provider denial or malformed response.
    outcome = { state: "failed" };
    server.close();
    if (query.has("error")) {
      if (query.get("error") === "access_denied") outcome = { state: "denied" };
      res.end("Sign-in was cancelled. Return to AMC to choose another connection.");
      return;
    }
    const code = query.get("code");
    const grant = code !== null && /^[!-~]{1,4096}$/.test(code) && query.getAll("code").length === 1 ? input.accept(code, query, address.href) : null;
    if (grant === null) return reject();
    outcome = { state: "received", grant };
    res.end(input.done);
  });
  server.maxConnections = 8;
  server.unref();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  address = new URL(`http://${input.host}:${(server.address() as AddressInfo).port}${input.path}`);
  const close = () => {
    clearTimeout(timer);
    outcome = { state: "expired" };
    if (server.listening) server.close();
    server.closeAllConnections();
  };
  const timer = setTimeout(close, LIFETIME_MS).unref();
  return { address: address.href, state, expiresAt, close, take() {
    if (Date.now() >= expiresAt) close();
    const current = outcome;
    if (current.state !== "waiting") {
      clearTimeout(timer);
      outcome = { state: "expired" };
    }
    return current;
  } };
}
