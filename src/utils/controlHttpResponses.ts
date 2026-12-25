import type { IncomingMessage, ServerResponse } from "node:http";
import { answerJson } from "./answerJson.js";

/** Shared wire contract for bridge and workspace control responses. */
export function writeControlJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent) {
    // An answer that has begun cannot be replaced. An error handler calls this too, so it ends the connection and never throws.
    if (!res.writableEnded) res.destroy();
    return;
  }
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(answerJson(res, status, payload));
}

/** Keep the existing single-field envelope; policy and fallback selection stay with callers. */
export function writeControlError(res: ServerResponse, status: number, error: unknown): void {
  writeControlJson(res, status, { error });
}

/**
 * The address of a request. A server asks for it before it does anything else, so no later code meets one that cannot be
 * read: that one is answered here, and the result is null. The host in it means nothing: `hostAllowed` checks the Host header.
 */
export function requestUrl(req: IncomingMessage, res: ServerResponse): URL | null {
  try {
    return new URL(req.url ?? "/", "http://amc.invalid");
  } catch {
    writeControlError(res, 400, "AMC cannot read this address. Check it and try again.");
    return null;
  }
}
