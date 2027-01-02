/** The page through Studio's own entrance: sign-in, roles, the browser checks, and whose file opens. */
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setApiLogSink } from "../../src/api/requestContext.js";
import { handleStudioApiDelegation, type StudioApiAuthContext } from "../../src/studio/apiDelegation.js";
import { NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE, nativeCsrfTokenForSession } from "../../src/studio/nativeAdmission.js";
import type { NativeTaskService } from "../../src/studio/nativeTaskTypes.js";
import { PERSON } from "../helpers/aboutYouChat.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

const proof = nativeCsrfTokenForSession({ nonce: "about-you-session" });
const someone = (userId: string, role: string): StudioApiAuthContext =>
  ({ isAdmin: false, agentId: null, username: "asha", userId, roles: new Set([role]), nativeCsrfToken: proof, sessionAuthSource: "LOCAL_USER" });
const viewer = someone(PERSON, "VIEWER"), owner = someone("9b2f4c1e-0a55-4d0e-8a77-2f6f6f0f9a10", "OWNER");
const admin: StudioApiAuthContext = { isAdmin: true, agentId: null, username: "admin", roles: new Set(["OWNER"]) };

let project = "", home = "", origin = "", who: StudioApiAuthContext | null = viewer;
const unlimited = () => ({ allowed: true, limit: 240, remaining: 239, resetTs: 1, retryAfterSeconds: 0 });
const json = (res: ServerResponse, status: number, value: unknown) => { res.statusCode = status; res.end(JSON.stringify(value)); };
const server = createServer((req, res) => void handleStudioApiDelegation({
  pathname: new URL(req.url ?? "/", "http://studio.invalid").pathname, method: req.method ?? "GET", req, res, workspace: project, token: "about-you-admin",
  clientIp: "127.0.0.1", authenticate: () => who, json, apiLimiter: unlimited, privilegedApiLimiter: unlimited, setRateLimitHeaders: () => {},
  requireRoles: ({ auth, roles }) => { if (auth.isAdmin || roles.some(role => auth.roles.has(role))) return true; json(res, 403, { error: "role" }); return false; },
  nativeTaskService: {} as NativeTaskService, nativeAllowedOrigins: [origin], nativeExecutionAllowed: () => true
}).then(handled => { if (!handled) json(res, 404, { error: "no route" }); }));

beforeEach(async () => {
  who = viewer;
  setApiLogSink(() => {});
  clearAgentMarkersForTest();
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-home-")));
  vi.stubEnv("AMC_HOME", home);
  project = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-project-")));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  setApiLogSink(null); vi.unstubAllEnvs();
  for (const dir of [project, home]) rmSync(dir, { recursive: true, force: true });
});

const page = { [NATIVE_CSRF_HEADER]: proof, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE };
const send = async (method: string, path = "", body?: unknown, headers: Record<string, string> = { ...page, origin }) => {
  const response = await fetch(`${origin}/api/v1/about-you${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const answer = await response.json() as { data?: { lines: { text: string; id: string }[]; allowed: boolean; ask?: unknown }; code?: string };
  return { status: response.status, code: answer.code, data: answer.data, lines: answer.data?.lines?.map(line => line.text) };
};
const saved = () => existsSync(join(home, "state", "about-you"));

describe("the page through Studio's entrance", () => {
  test("the smallest role reads, writes and deletes its own lines, and an owner does not see them", async () => {
    const kept = await send("POST", "/lines", { kind: "answers", text: "Short answers first." });
    expect([kept.status, kept.lines]).toEqual([200, ["Short answers first."]]);
    const id = kept.data!.lines[0]!.id;
    expect((await send("PATCH", `/lines/${id}`, { on: false })).status).toBe(200);
    expect((await send("PATCH", "", { on: false })).status).toBe(200);
    who = owner;
    expect((await send("GET")).lines).toEqual([]);
    expect((await send("DELETE", `/lines/${id}`, {})).code).toBe("LINE_NOT_FOUND");
    who = viewer;
    expect((await send("DELETE", `/lines/${id}`, {})).lines).toEqual([]);
    expect((await send("DELETE", "", { confirmed: true })).status).toBe(200);
  });

  test("a write that did not come from the open page keeps nothing", async () => {
    const line = { kind: "work", text: "I run a bakery." };
    const elsewhere: Record<string, string>[] = [{}, { origin }, { origin, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE }, { ...page, origin: "http://evil.example" }];
    for (const headers of elsewhere) expect((await send("POST", "/lines", line, headers)).status).toBe(403);
    expect(saved()).toBe(false);
  });

  test("nobody without a sign-in gets in, and no program with an agent's key", async () => {
    who = null;
    expect((await send("GET")).status).toBe(401);
    who = { ...viewer, agentId: "default" };
    expect((await send("GET")).status).toBe(403);
  });

  test("the administrator key and the demo are no person, so AMC keeps nothing for them", async () => {
    for (const nobody of [admin, someone("local-demo", "VIEWER")]) {
      who = nobody;
      expect(await send("GET")).toMatchObject({ status: 200, lines: [], data: { allowed: false } });
      expect(await send("POST", "/lines", { kind: "work", text: "I run a bakery." })).toMatchObject({ status: 403, code: "NO_PERSON" });
      expect(await send("POST", "/signals", { signal: "answers.shorter", chat: "task-1" })).toMatchObject({ status: 200, data: { ask: null } });
    }
    expect(saved()).toBe(false);
  });
});
