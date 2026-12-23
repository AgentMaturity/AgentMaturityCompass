import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { handleStudioApiDelegation } from "../../src/studio/apiDelegation.js";
import { NATIVE_INTENT_VALUE } from "../../src/studio/nativeAdmission.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

const limiter = () => ({ allowed: true, limit: 60, remaining: 59, resetTs: Date.now() + 60_000, retryAfterSeconds: 0 });
async function request(workspace: string, role: string, suffix: string, body?: unknown) {
  const url = "/api/v1/" + suffix;
  const method = body === undefined ? "GET" : "POST";
  const origin = "http://127.0.0.1:48481";
  const proof = "a".repeat(64);
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    url, method, headers: { origin, host: new URL(origin).host, "content-type": "application/json",
      "x-amc-native-intent": NATIVE_INTENT_VALUE, "x-amc-native-csrf": proof }
  }) as unknown as IncomingMessage;
  let status = 0, result = "";
  const res = { setHeader() {}, writeHead(code: number) { status = code; }, end(text: string) { result = text; } } as unknown as ServerResponse;
  await handleStudioApiDelegation({ req, res, workspace, clientIp: "127.0.0.1", token: "", pathname: url.split("?")[0]!, method,
    authenticate: () => ({ roles: new Set([role]), agentId: role === "AGENT" ? "default" : null,
      username: role, userId: role, isAdmin: false, nativeCsrfToken: proof }),
    nativeAllowedOrigins: [origin], nativeExecutionAllowed: () => true,
    requireRoles: ({ roles }) => { if (roles.includes(role)) return true; status = 403; return false; },
    json: (_res, code) => { status = code; }, apiLimiter: limiter, privilegedApiLimiter: limiter, setRateLimitHeaders() {} });
  return { status, data: result ? (JSON.parse(result) as { data?: unknown }).data : undefined };
}

it("admits the five human roles for workspace reads, denies passes and restricts signing to an owner", async () => {
  const ws = stubWorkspace("access-");
  try {
    for (const role of ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER", "AGENT"]) {
      for (const suffix of ["usage", "runtime/now", "console/today", "console/limits-today?agentId=default",
        "agents/default/day?from=0&to=1", "agents/default/counts?since=release", "fleet/inventory?light=1"]) {
        const { status, data } = await request(ws, role, suffix);
        expect(status, role + " " + suffix).toBe(role === "AGENT" ? 403 : suffix.includes("counts") ? 404 : 200);
        if (suffix.includes("inventory") && status === 200) expect(data).not.toHaveProperty("costByOwner");
      }
      const answer = await request(ws, role, "fleet/quiet", { agentId: "default", everyHours: 24 });
      expect(answer.status, role).toBe(role === "OWNER" ? 200 : 403);
    }
    for (const everyHours of [0, 169, 1.5, "1"]) {
      expect((await request(ws, "OWNER", "fleet/quiet", { agentId: "default", everyHours })).status).toBe(400);
    }
  } finally { removeWorkspace(ws); }
}, 120_000);
