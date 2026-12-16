import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { sha256Hex } from "../utils/hash.js";

export const DISPATCH_HEADER = "x-amc-bridge-dispatch";

type Request = { workspace: string; gatewayPath: string; leaseToken: string; requestBody: Buffer };
type Pending = { match: string; check: () => void };
const pending = new Map<string, Pending>();
const listeners = new Map<string, object>();

function listenerKey(workspace: string, port: number, address: string) {
  return JSON.stringify([resolve(workspace), port, address]);
}

function gatewayAddress(address: string) {
  return address === "0.0.0.0" ? "127.0.0.1" : address === "::" ? "::1" : address;
}

/** Studio's API and the gateway may be listening on different addresses. */
export function gatewayListenerUrl(address: string, port: number) {
  const ip = gatewayAddress(address);
  return `http://${ip.includes(":") ? `[${ip}]` : ip}:${port}`;
}

/** Only relay an operation to the gateway running beside this Bridge. */
export function registerOperationGateway(workspace: string, address: string, port: number) {
  const listener = {};
  const key = listenerKey(workspace, port, gatewayAddress(address));
  listeners.set(key, listener);
  return () => { if (listeners.get(key) === listener) listeners.delete(key); };
}

function binding(input: Request) {
  return JSON.stringify([resolve(input.workspace), input.gatewayPath, sha256Hex(input.leaseToken), sha256Hex(input.requestBody)]);
}

export function beginOperationDispatch(input: Request, gatewayBaseUrl: string, check: () => void) {
  const url = new URL(gatewayBaseUrl);
  const address = url.hostname.replace(/^\[|\]$/g, "");
  const key = listenerKey(input.workspace, Number(url.port || 80), address);
  const listener = listeners.get(key);
  if (!listener || url.protocol !== "http:" || url.username || url.password || url.search || url.hash || url.pathname !== "/")
    throw new Error("Use the gateway in this Studio process for checked operations.");
  const id = randomUUID();
  pending.set(id, { match: binding(input), check: () => {
    if (listeners.get(key) !== listener) throw new Error("The gateway changed.");
    check();
  } });
  return { id, close() { pending.delete(id); } };
}

/** A scoped lease alone cannot replace Bridge policy and firewall admission.
 * Clear the private reference on the first use and on every failed relay. */
export function consumeOperationDispatch(id: unknown, request: Request): boolean {
  if (typeof id !== "string") return false;
  const item = pending.get(id);
  pending.delete(id);
  if (!item || item.match !== binding(request)) return false;
  try { item.check(); return true; } catch { return false; }
}
