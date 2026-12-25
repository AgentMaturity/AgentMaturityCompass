import type { IncomingMessage } from "node:http";
import type { SessionPayload } from "./sessionTokens.js";

export type SessionAuthority = (payload: SessionPayload) => boolean;
const hosted = new WeakMap<IncomingMessage, SessionAuthority>();

/** Re-evaluate the originating host on every read, including after an asynchronous signing operation. */
export function bindSessionAuthority(req: IncomingMessage, check: SessionAuthority): void {
  hosted.set(req, check);
}

export function currentRequestSession<T extends { ok: boolean; payload: SessionPayload | null }>(req: IncomingMessage, result: T) {
  const check = hosted.get(req);
  if (!check || !result.ok || !result.payload) return result;
  try { if (check(result.payload)) return result; } catch { /* unreadable host authority */ }
  return { ok: false, payload: null, error: "workspace session authority changed" };
}
