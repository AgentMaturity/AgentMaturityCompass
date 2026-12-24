/** /api/v1/chats through Studio's entrance: who signed in, and one request as the page sends it. */
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { handleStudioApiDelegation, type StudioApiAuthContext } from "../../src/studio/apiDelegation.js";
import { NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE, nativeCsrfTokenForSession } from "../../src/studio/nativeAdmission.js";
import type { NativeTaskService } from "../../src/studio/nativeTaskTypes.js";

const proof = nativeCsrfTokenForSession({ nonce: "chats-session" });
export const someone = (userId: string, role = "OWNER"): StudioApiAuthContext =>
  ({ isAdmin: false, agentId: null, username: "asha", userId, roles: new Set([role]), nativeCsrfToken: proof, sessionAuthSource: "LOCAL_USER" });

export interface ChatsEntrance {
  who: StudioApiAuthContext | null;
  readonly origin: string;
  readonly page: Record<string, string>;
  send(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; code?: string; error?: string; data?: any }>;
  close(): Promise<void>;
}
export async function chatsEntrance(workspace: string, who: StudioApiAuthContext, service: Partial<NativeTaskService> = {}): Promise<ChatsEntrance> {
  const unlimited = () => ({ allowed: true, limit: 240, remaining: 239, resetTs: 1, retryAfterSeconds: 0 });
  const json = (res: ServerResponse, status: number, value: unknown) => { res.statusCode = status; res.end(JSON.stringify(value)); };
  const server = createServer((req, res) => void handleStudioApiDelegation({
    pathname: new URL(req.url ?? "/", "http://studio.invalid").pathname, method: req.method ?? "GET", req, res, workspace, token: "chats-admin",
    clientIp: "127.0.0.1", authenticate: () => studio.who, json, apiLimiter: unlimited, privilegedApiLimiter: unlimited, setRateLimitHeaders: () => {},
    requireRoles: ({ auth, roles }) => { if (auth.isAdmin || roles.some(role => auth.roles.has(role))) return true; json(res, 403, { error: "role" }); return false; },
    nativeTaskService: service as NativeTaskService, nativeAllowedOrigins: [studio.origin], nativeExecutionAllowed: () => true
  }).then(handled => { if (!handled) json(res, 404, { error: "no route" }); }));
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const studio: ChatsEntrance = {
    who, origin, page: { [NATIVE_CSRF_HEADER]: proof, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE, origin },
    async send(method, path, body, headers = studio.page) {
      const response = await fetch(`${origin}/api/v1/chats${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, ...await response.json() as object };
    },
    async close() { server.closeAllConnections(); await new Promise(resolve => { server.close(resolve); }); }
  };
  return studio;
}
