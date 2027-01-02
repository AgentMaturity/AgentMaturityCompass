/** What only the workspace owner may change, asked through Studio's own entrance with a real session and a real password. */
import { once } from "node:events";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setApiLogSink } from "../../src/api/requestContext.js";
import { sessionFromRequest } from "../../src/auth/authApi.js";
import { loadReasoningMemoryItem } from "../../src/learning/reasoningMemory.js";
import { handleStudioApiDelegation, type StudioApiAuthContext, type StudioApiDelegationParams } from "../../src/studio/apiDelegation.js";
import { createSigningThrottle } from "../../src/studio/loginThrottle.js";
import { nativeCsrfTokenForSession } from "../../src/studio/nativeAdmission.js";
import type { NativeTaskService } from "../../src/studio/nativeTaskTypes.js";
import { lockVault } from "../../src/vault/vault.js";
import { makeFixture, OWNER_PASSWORD, type EsignFixture } from "../esign/esignHarness.js";
import { writeLesson } from "../helpers/reasoningMemoryFixture.js";

const LOADED_MS = 120_000;
const proof = nativeCsrfTokenForSession({ nonce: "owner-decision-session" });
let fx: EsignFixture, server: Server, origin: string, change: Partial<StudioApiDelegationParams>, signedIn: Partial<StudioApiAuthContext>;

const json = (res: ServerResponse, status: number, value: unknown): void => { res.statusCode = status; res.end(JSON.stringify(value)); };
const unlimited = () => ({ allowed: true, limit: 240, remaining: 239, resetTs: 1, retryAfterSeconds: 0 });

beforeEach(async () => {
  fx = makeFixture();
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(fx.root, "credentials"));
  change = {};
  signedIn = {};
  setApiLogSink(() => {});
  server = createServer((req, res) => void handleStudioApiDelegation({
    pathname: new URL(req.url ?? "/", origin).pathname, method: req.method ?? "GET", req, res, workspace: fx.workspace, token: "",
    clientIp: "127.0.0.1", json, apiLimiter: unlimited, privilegedApiLimiter: unlimited, setRateLimitHeaders: () => {},
    // The session itself is checked as Studio does it. Only its page proof and what a test changes come from here.
    authenticate: request => {
      const { ok, payload } = sessionFromRequest({ workspace: fx.workspace, req: request });
      return ok && payload ? { isAdmin: false, agentId: null, userId: payload.userId, username: payload.username, roles: new Set(payload.roles),
        nativeCsrfToken: proof, sessionAuthSource: "LOCAL_USER", ...signedIn } : null;
    },
    requireRoles: ({ auth, roles, res: response }) => {
      if (roles.some(role => auth.roles.has(role))) return true;
      json(response, 403, { error: "This needs another role." });
      return false;
    },
    nativeAllowedOrigins: [origin], nativeExecutionAllowed: () => true,
    signing: { signingThrottle: createSigningThrottle(), trustForwarded: false }, ...change
  }).then(handled => { if (!handled) json(res, 404, { error: "no route" }); }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, LOADED_MS);

afterEach(async () => {
  server.closeAllConnections();
  await new Promise(done => { server.close(done); });
  setApiLogSink(null);
  lockVault(fx.workspace);
  vi.unstubAllEnvs();
  fx.cleanup();
}, LOADED_MS);

async function ask(path: string, body?: object, method = body ? "POST" : "GET", token = fx.owner.token) {
  const answer = await fetch(origin + path, { method, ...(body ? { body: JSON.stringify(body) } : {}),
    headers: { cookie: `amc_session=${token}`, ...(method === "GET" ? {} : { origin, "content-type": "application/json",
      "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": proof }) } });
  return { status: answer.status, body: await answer.json() as { error?: string; code?: string; data?: Record<string, unknown> } };
}

test("the owner's password signs the reviewed note, and nobody else's session or a wrong password does", async () => {
  const note = writeLesson(fx.workspace, "owner-decision");
  const decision = { agentId: "default", memoryId: note.memoryId, itemSha256: note.itemSha256, decision: "accept", password: OWNER_PASSWORD };
  const status = () => loadReasoningMemoryItem({ workspace: fx.workspace, agentId: "default", selector: note.memoryId })?.status;
  const review = (body: object = decision, token?: string) => ask("/api/v1/memory/review", body, "POST", token);

  expect((await review(decision, "no-session")).status).toBe(401);
  expect((await review(decision, fx.approver.token)).status).toBe(403);
  expect(await review({ ...decision, password: "not-the-password" })).toMatchObject({ status: 403, body: { code: "PASSWORD_REFUSED" } });
  expect(await review({ ...decision, itemSha256: "0".repeat(64) })).toMatchObject({ status: 409, body: { code: "MEMORY_CHANGED" } });
  change = { signing: undefined };
  expect(await review()).toMatchObject({ status: 403, body: { code: "OWNER_REQUIRED" } });
  change = { nativeExecutionAllowed: () => false };
  expect(await review()).toMatchObject({ status: 403, body: { error: "This workspace does not allow owner setup changes." } });
  signedIn = { userId: "local-demo" };
  expect(await review()).toMatchObject({ status: 403, body: { error: "Sign in as a workspace owner to make this change." } });
  expect(status()).toBe("pending");

  change = {};
  signedIn = {};
  expect(await review()).toMatchObject({ status: 200, body: { data: { memoryId: note.memoryId, decision: "accept", auditEventId: expect.any(String) } } });
  expect(status()).toBe("active");
  expect(await review()).toMatchObject({ status: 409, body: { code: "MEMORY_CHANGED" } });
}, LOADED_MS);

test("a chat never starts where Studio did not say that this workspace may be written", async () => {
  const start = vi.fn<NativeTaskService["start"]>();
  change = { nativeTaskService: { start } as unknown as NativeTaskService, nativeExecutionAllowed: undefined };
  const chat = { clientRequestId: "0ebd57dd-e8c0-48d0-99af-b888d5141001", agentId: "default", provider: "stub", tools: "none",
    prompt: "Describe the fictional orchard.", maxTokens: 64, maxSteps: 1 };
  expect(await ask("/api/v1/native-tasks", chat)).toMatchObject({ status: 403, body: { code: "NATIVE_READ_ONLY" } });
  expect(start).not.toHaveBeenCalled();
  signedIn = { userId: null };
  expect((await ask("/api/v1/native-tasks")).status).toBe(401);
}, LOADED_MS);

test("the owner's things on this computer open only on this computer, and only while chats can run", async () => {
  expect(await ask("/api/v1/skills")).toMatchObject({ status: 503, body: { error: "Native task service is unavailable." } });
  change = { nativeTaskService: {} as NativeTaskService, clientIp: "192.0.2.7" };
  for (const path of ["/api/v1/skills", "/api/v1/bring"])
    expect(await ask(path)).toMatchObject({ status: 403, body: { code: "ACCOUNT_NEEDED" } });
}, LOADED_MS);
