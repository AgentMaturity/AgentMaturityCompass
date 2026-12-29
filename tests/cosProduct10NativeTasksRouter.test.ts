import { createServer, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { handleStudioApiDelegation, type StudioApiAuthContext } from "../src/studio/apiDelegation.js";
import { nativeCsrfTokenForSession, NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../src/studio/nativeAdmission.js";
import { nativeTaskInputCapabilities } from "../src/studio/nativeTaskInput.js";
import { nativeTaskSchemas } from "../src/studio/nativeTaskOpenapi.js";
import { initWorkspace } from "../src/workspace.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { view as readRules } from "./helpers/aiRules.js";
import { studioExtensionPaths, studioExtensionSchemas } from "../src/studio/openapiExtensions.js";
import { NativeTaskServiceError, type NativeTaskConfiguration, type NativeTaskService, type NativeTaskView } from "../src/studio/nativeTaskTypes.js";
import { IMAGE_PNG_BASE64 } from "./fixtures/nativeAcpImageRuntime.js";
import { wavBytes } from "./fixtures/nativeSignedAudio.js";

// Actual HTTP, authentication delegation, CSRF and parsing; process service is a
// dispatch double. Original-byte validation and signed projection have separate regressions.
const proof = nativeCsrfTokenForSession({ nonce: "p10-tracked-session-nonce" });
const requestId = "0ebd57dd-e8c0-48d0-99af-b888d5141001", taskId = "task-p10-route";
const human: StudioApiAuthContext = { isAdmin: false, agentId: null, username: "p10-display-name", userId: "p10-stable-user",
  roles: new Set(["OPERATOR"]), nativeCsrfToken: proof, sessionAuthSource: "LOCAL_USER" };
const view: NativeTaskView = { taskId, sessionId: "route-unit-session", agentId: "default", title: "A chat", revision: 1,
  clientRequestId: requestId, lastClientRequestId: requestId, provider: "gemini-audio", model: "fixture-model", tools: "none", toolsDigest: null,
  maxSteps: 2, maxTokens: 64, state: "idle", archived: false, createdAt: 1, updatedAt: 2, turnEndReason: null, error: null,
  validationSelection: null, validationOutputs: [], validation: { status: "not-requested", turn: null, configSha256: null, checks: [] },
  verification: "not-verified", verificationScope: null, approvals: [], approvalError: null, nextCursor: 0, firstCursor: 1, droppedEvents: 0, canResume: false,
  resumeBlockedReason: null, runtimeStopsAt: null, history: { status: "not-started", backend: null, headEventHash: null, eventCount: 0, message: "Synthetic routing fixture" }, execution: null, delegation: null };
const configuration: NativeTaskConfiguration = { schemaVersion: "2026-09-08", agentId: "default", demo: false,
  providers: [{ id: "gemini-audio", local: false, model: "required", credential: { ref: "GEMINI_API_KEY", configured: false, source: null }, input: nativeTaskInputCapabilities("gemini-audio") }],
  validation: { ready: false, configSha256: null, checks: [], message: "No operator checks configured." },
  scope: { ready: false, digest: null, approvalRequired: true, tools: [], message: "Review signed tools first." },
  limits: { maxActive: 4, maxMessages: 100, maxSteps: 256, steps: 64, maxTokens: 1024, turnTimeoutMs: 120000, idleTimeoutMs: 900000, lifetimeMs: 3600000,
    maxEvents: 512, maxEventBytes: 2097152, maxPromptBytes: 16384 }, boundary: "No model contacted in routing fixture." };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function fakeService() {
  return {
    configuration: vi.fn<NativeTaskService["configuration"]>(async () => configuration), list: vi.fn<NativeTaskService["list"]>(() => [view]),
    openKeyStore: vi.fn<NativeTaskService["openKeyStore"]>(), describeKeys: vi.fn<NativeTaskService["describeKeys"]>(),
    start: vi.fn<NativeTaskService["start"]>(async () => view), turn: vi.fn<NativeTaskService["turn"]>(async () => view),
    steer: vi.fn<NativeTaskService["steer"]>(async () => ({ status: "not-consumed", turn: null, reason: "No live turn." })),
    poll: vi.fn<NativeTaskService["poll"]>(() => ({ task: view, events: [], truncated: false })),
    live: vi.fn<NativeTaskService["live"]>(() => ({ read: () => [], release: () => {} })),
    cancel: vi.fn<NativeTaskService["cancel"]>(() => view), release: vi.fn<NativeTaskService["release"]>(async () => view),
    resume: vi.fn<NativeTaskService["resume"]>(async () => view), verify: vi.fn<NativeTaskService["verify"]>(async () => view),
    archive: vi.fn<NativeTaskService["archive"]>(() => view), title: vi.fn<NativeTaskService["title"]>(() => ({ ...view, title: "Garden" })), fork: vi.fn<NativeTaskService["fork"]>(async () => view),
    fromTerminal: vi.fn<NativeTaskService["fromTerminal"]>(async () => view), stopHelper: vi.fn<NativeTaskService["stopHelper"]>(), close: vi.fn<NativeTaskService["close"]>(async () => {}),
    background: vi.fn<NativeTaskService["background"]>(async () => null),
    goPast: vi.fn<NativeTaskService["goPast"]>(async () => view), shorten: vi.fn<NativeTaskService["shorten"]>(async () => view)
  } satisfies NativeTaskService;
}
async function fixture(auth: StudioApiAuthContext | null = human) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-p10-http-"))), service = fakeService();
  let origin = "", executionAllowed = true;
  const json = (res: ServerResponse, status: number, value: unknown) => { res.statusCode = status; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(value)); };
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://fixture.invalid").pathname;
    void handleStudioApiDelegation({ pathname, method: req.method ?? "GET", req, res, workspace, token: "p10-fixture-admin",
      clientIp: "127.0.0.1", authenticate: () => auth,
      requireRoles: ({ auth: actor, roles, res: response }) => {
        if (actor.isAdmin || roles.some(role => actor.roles.has(role))) return true;
        json(response, 403, { error: "requires role" }); return false;
      }, json, apiLimiter: () => ({ allowed: true, limit: 240, remaining: 239, resetTs: 1, retryAfterSeconds: 0 }),
      privilegedApiLimiter: () => ({ allowed: true, limit: 600, remaining: 599, resetTs: 1, retryAfterSeconds: 0 }),
      setRateLimitHeaders: () => {}, nativeTaskService: service, nativeAllowedOrigins: [origin], nativeExecutionAllowed: () => executionAllowed
    }).then(handled => { if (!handled) json(res, 404, { error: "not found" }); }).catch(() => json(res, 500, { error: "routing fixture failure" }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing fixture port");
  origin = `http://127.0.0.1:${address.port}`;
  cleanups.push(async () => {
    server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    rmSync(workspace, { recursive: true, force: true });
  });
  const rawPost = (path: string, body: string, overrides: Record<string, string | undefined> = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json", origin, [NATIVE_CSRF_HEADER]: proof, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE };
    for (const [name, value] of Object.entries(overrides)) { if (value === undefined) delete headers[name]; else headers[name] = value; }
    return fetch(origin + path, { method: "POST", headers, body });
  };
  return { origin, workspace, service, rawPost, post: (path: string, body: unknown, headers?: Record<string, string | undefined>) => rawPost(path, JSON.stringify(body), headers),
    readOnly: () => { executionAllowed = false; } };
}
const start = () => ({ clientRequestId: requestId, agentId: "default", provider: "gemini-audio", model: "fixture-model", tools: "none",
  input: { format: "amc-audio-input@1", parts: [{ type: "audio", mimeType: "audio/wav", data: wavBytes().toString("base64") },
    { type: "text", text: "" }, { type: "image", mimeType: "image/png", data: IMAGE_PNG_BASE64 }, { type: "text", text: " after  " }] } });

describe("P10 native media HTTP admission", () => {
  test.each(["TASK_CHANGED", "NATIVE_TASK_CHANGED"])("the timeline returns one native prefix for %s", async code => {
    const f = await fixture();
    const message = "Another window changed this chat. Open it again.";
    f.service.poll.mockImplementationOnce(() => { throw new NativeTaskServiceError(code, 409, message); });
    const reply = await fetch(f.origin + `/api/v1/native-tasks/${taskId}/timeline?agentId=default`);
    expect(reply.status).toBe(409);
    expect(await reply.json()).toEqual({ ok: false, code: "NATIVE_TASK_CHANGED", error: message });
  });

  test("the timeline requires the task owner, refuses extra selectors and never returns unauthenticated history", async () => {
    const f = await fixture();
    const path = `/api/v1/native-tasks/${taskId}/timeline?agentId=default`;
    expect((await fetch(f.origin + path + "&sessionId=other")).status).toBe(400);
    expect(f.service.poll).not.toHaveBeenCalled();
    const reply = await fetch(f.origin + path);
    expect(reply.status).toBe(409);
    expect(f.service.poll).toHaveBeenCalledWith({ principalId: "session:LOCAL_USER:p10-stable-user", agentId: "default", demo: false }, taskId);
    f.service.poll.mockReturnValueOnce({ task: { ...view, sessionId: null }, events: [], truncated: false });
    const waiting = await fetch(f.origin + path);
    expect(waiting.status).toBe(200);
    expect(await waiting.json()).toMatchObject({ data: { taskId, eventCount: 0, events: [], review: "not-started" } });
    const anonymous = await fixture(null);
    expect([401, 403]).toContain((await fetch(anonymous.origin + path)).status);
    expect(anonymous.service.poll).not.toHaveBeenCalled();
  });

  test("strict create/turn routes carry exact ordered input and the authenticated principal", async () => {
    const f = await fixture(), body = start();
    expect((await f.post("/api/v1/native-tasks", body)).status).toBe(202);
    expect(f.service.start).toHaveBeenCalledWith({ principalId: "session:LOCAL_USER:p10-stable-user", agentId: "default", demo: false, pageChat: true }, body);
    const turn = { clientRequestId: requestId, expectedRevision: 1, input: body.input };
    expect((await f.post(`/api/v1/native-tasks/${taskId}/turn?agentId=default`, turn)).status).toBe(202);
    expect(f.service.turn).toHaveBeenCalledWith(expect.anything(), taskId, turn);
    expect(f.service.turn.mock.calls[0]![2].input?.parts).toEqual(body.input.parts);
  });

  test("a message has 12 MB of room, every other request keeps 1 MB, and nobody without a sign-in sends either", async () => {
    const f = await fixture(), data = "A".repeat(3 * 1024 * 1024), turn = `/api/v1/native-tasks/${taskId}/turn?agentId=default`;
    const words = { clientRequestId: requestId, expectedRevision: 1, prompt: "a".repeat(200_000) };
    expect((await f.post(turn, words)).status).toBe(202);
    expect(f.service.turn).toHaveBeenLastCalledWith(expect.anything(), taskId, words);
    const long = await f.post(turn, { ...words, prompt: "a".repeat(340 * 1024) });
    expect([long.status, await long.json()]).toEqual([413, { ok: false, code: "NATIVE_INPUT_TOO_LARGE",
      error: "This message has 340 KB of words. Up to 256 KB fit. Send the rest in a second message." }]);
    // Three megabytes are read here and refused for what they are, not for their size.
    const other = await f.post(turn, { ...words, padding: data });
    expect([other.status, await other.text()]).toEqual([400, expect.stringContaining("AMC did not understand this request")]);
    expect((await f.post("/api/v1/native-tasks", { padding: data })).status).toBe(400);
    expect((await f.post(turn, { padding: data.repeat(5) })).status).toBe(413);
    for (const action of ["steer", "fork", "title", "release"]) expect((await f.post(`/api/v1/native-tasks/${taskId}/${action}`, { padding: data })).status, action).toBe(413);
    expect(f.service.turn).toHaveBeenCalledTimes(1);
    const anonymous = await fixture(null);
    expect([401, 403]).toContain((await anonymous.post(turn, words)).status);
    expect(anonymous.service.turn).not.toHaveBeenCalled();
  });

  test("only somebody who signed in on this computer can start a private chat", async () => {
    const body = { clientRequestId: requestId, agentId: "default", provider: "anthropic", model: "fixture-model", tools: "none", prompt: "The secret garden", settings: { "chat.private": true } };
    const away = await fixture({ ...human, sessionAuthSource: "WORKSPACE_ROUTER" }), refused = await away.post("/api/v1/native-tasks", body);
    expect([refused.status, await refused.json()]).toEqual([403, expect.objectContaining({ code: "CHAT_PRIVATE", error: "Sign in on this computer to start a private chat. Only there AMC can end it." })]);
    expect(away.service.start).not.toHaveBeenCalled();
    const here = await fixture();
    expect((await here.post("/api/v1/native-tasks", body)).status).toBe(202);
    expect(here.service.start).toHaveBeenCalledOnce();
  });

  test("a chat gets its name from its own person, with the checks of every other change", async () => {
    const f = await fixture(), path = `/api/v1/native-tasks/${taskId}/title`;
    const named = await f.post(`${path}?agentId=default`, { title: "Garden" });
    expect(named.status).toBe(200);
    expect(await named.json()).toMatchObject({ ok: true, data: { taskId, title: "Garden" } });
    expect(f.service.title).toHaveBeenCalledExactlyOnceWith({ principalId: "session:LOCAL_USER:p10-stable-user", agentId: "default", demo: false }, taskId, { title: "Garden" });
    expect((await f.post(path, { title: "Garden" }, { [NATIVE_CSRF_HEADER]: undefined })).status).toBe(403);
    expect((await f.post(path, { title: "Garden" }, { origin: "https://attacker.invalid" })).status).toBe(403);
    expect((await fetch(f.origin + path)).status).toBe(405);
    expect(f.service.title).toHaveBeenCalledTimes(1);
  });

  test("a stale permission action cannot be mistaken for a normal release or a resume", async () => {
    const f = await fixture();
    const cleanup = { expectedRevision: 1, intent: "end-permission" };
    expect((await f.post(`/api/v1/native-tasks/${taskId}/release`, cleanup)).status).toBe(200);
    expect(f.service.release).toHaveBeenCalledWith(expect.anything(), taskId, 1, "end-permission");
    expect((await f.post(`/api/v1/native-tasks/${taskId}/release`, { ...cleanup, intent: "other" })).status).toBe(400);
    expect((await f.post(`/api/v1/native-tasks/${taskId}/resume`, cleanup)).status).toBe(400);
    expect(f.service.resume).not.toHaveBeenCalled();
    expect(f.service.release).toHaveBeenCalledTimes(1);
  });

  test("structured media retains existing intent, cookie proof and origin requirements", async () => {
    const f = await fixture();
    for (const headers of [{ [NATIVE_INTENT_HEADER]: undefined }, { [NATIVE_CSRF_HEADER]: undefined },
      { [NATIVE_CSRF_HEADER]: "0".repeat(64) }, { origin: undefined }, { origin: "https://attacker.invalid" }]) {
      expect((await f.post("/api/v1/native-tasks", start(), headers)).status).toBe(403);
    }
    expect(f.service.start).not.toHaveBeenCalled();
  });

  test("unknown input fields and unsafe JSON keys are rejected, never sanitized into a different signed request", async () => {
    const f = await fixture(), body = start();
    const invalid = [
      { ...body, prompt: "not prepended" }, { ...body, principalId: "forged" },
      { ...body, input: { ...body.input, parts: [{ ...body.input.parts[0], uri: "https://unowned.invalid/a.wav" }] } },
      { ...body, input: { ...body.input, parts: [{ ...body.input.parts[0], filename: "local.wav" }] } },
      { ...body, input: { ...body.input, parts: [{ ...body.input.parts[0], sha256: "a".repeat(64) }] } },
      { ...body, input: { ...body.input, parts: [{ type: "resource_link", uri: "file:///private" }] } },
      { ...body, input: { ...body.input, format: "amc-audio-input@2" } }
    ];
    for (const value of invalid) expect((await f.post("/api/v1/native-tasks", value)).status).toBe(400);
    const raw = JSON.stringify(body).replace('"input":{', '"input":{"constructor":"must not vanish",');
    expect((await f.rawPost("/api/v1/native-tasks", raw)).status).toBe(400);
    expect((await f.rawPost("/api/v1/native-tasks", JSON.stringify(body).slice(0, -1))).status).toBe(400);
    expect(f.service.start).not.toHaveBeenCalled();
  });

  test("P0-14: no request body, query string or header can enable the live verification scope", async () => {
    const f = await fixture(), path = `/api/v1/native-tasks/${taskId}/verify?agentId=default`;
    for (const body of [{ expectedRevision: 1, allowLiveLegacySessions: true }, { expectedRevision: 1, scope: "verified-prefix" },
      { expectedRevision: 1, options: { allowLiveLegacySessions: true } }]) {
      expect((await f.post(path, body)).status).toBe(400);
    }
    expect(f.service.verify).not.toHaveBeenCalled();
    const flagged = await f.post(`${path}&allowLiveLegacySessions=true`, { expectedRevision: 1 }, { "x-amc-allow-live-legacy-sessions": "true" });
    if (flagged.status === 200) {
      // Accepted only with the flag ignored: the service receives exactly the actor, the task and the revision.
      expect(f.service.verify).toHaveBeenCalledTimes(1);
      expect(f.service.verify.mock.calls[0]).toHaveLength(3);
      expect(f.service.verify.mock.calls[0]!.slice(1)).toEqual([taskId, 1]);
    } else {
      expect(flagged.status).toBe(400);
      expect(f.service.verify).not.toHaveBeenCalled();
    }
  });

  test("P2-13: fork is a CSRF-guarded mutation with a strict body, refused read-only, and reaches the service with the authenticated owner", async () => {
    const f = await fixture(), path = `/api/v1/native-tasks/${taskId}/fork?agentId=default`, fork = { clientRequestId: requestId, expectedRevision: 1 };
    for (const headers of [{ [NATIVE_INTENT_HEADER]: undefined }, { [NATIVE_CSRF_HEADER]: undefined }, { origin: "https://attacker.invalid" }]) {
      expect((await f.post(path, fork, headers)).status).toBe(403);
    }
    for (const body of [{ ...fork, sessionId: "another-parent" }, { ...fork, principalId: "forged" }, { expectedRevision: 1 }, { ...fork, clientRequestId: "not-a-uuid" },
      { ...fork, upTo: 1 }, { ...fork, provider: "openai", model: "a-model" }, { ...fork, words: true, provider: "nobody" }]) {
      expect((await f.post(path, body)).status).toBe(400);
    }
    expect(f.service.fork).not.toHaveBeenCalled();
    expect((await f.post(path, fork)).status).toBe(202);
    expect(f.service.fork).toHaveBeenCalledWith({ principalId: "session:LOCAL_USER:p10-stable-user", agentId: "default", demo: false }, taskId, fork);
    f.readOnly();
    expect((await f.post(path, { ...fork, clientRequestId: "0ebd57dd-e8c0-48d0-99af-b888d5141002" })).status).toBe(403);
    expect(f.service.fork).toHaveBeenCalledTimes(1);
  });

  test("a chat that goes on with another AI needs the right to use that AI, not the old one", async () => {
    const f = await fixture({ ...human, userId: "local-demo", roles: new Set(["VIEWER"]) }), path = `/api/v1/native-tasks/${taskId}/fork?agentId=default`;
    f.service.poll.mockReturnValue({ task: { ...view, provider: "stub", model: null }, events: [], truncated: false });
    const words = { clientRequestId: requestId, expectedRevision: 1, words: true };
    const refused = await f.post(path, { ...words, provider: "openai", model: "a-model" });
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([403, "NATIVE_DEMO_EXECUTION_DENIED"]);
    expect(f.service.fork).not.toHaveBeenCalled();
    expect((await f.post(path, words)).status).toBe(202);
    expect(f.service.fork).toHaveBeenCalledWith(expect.objectContaining({ demo: true }), taskId, words);
  });

  test("follow-ups cannot mutate validation, model or authority, and require an exact revision", async () => {
    const f = await fixture(), path = `/api/v1/native-tasks/${taskId}/turn?agentId=default`;
    const turn = { clientRequestId: requestId, expectedRevision: 1, input: start().input };
    for (const body of [{ ...turn, expectedRevision: 0 }, { ...turn, expectedRevision: 1.5 }, { ...turn, model: "other" },
      { ...turn, validation: { configSha256: "a".repeat(64), checkIds: ["new-check"] } }, { ...turn, workspace: "/other" }]) {
      expect((await f.post(path, body)).status).toBe(400);
    }
    expect(f.service.turn).not.toHaveBeenCalled();
    expect((await f.post("/api/v1/native-tasks?agentId=default", start())).status).toBe(400);
    expect((await f.post(path + "&agentId=other", turn)).status).toBe(400);
  });

  test("read-only mode refuses new media execution but keeps revision-bound cancellation and cleanup", async () => {
    const f = await fixture(); f.readOnly();
    expect((await f.post("/api/v1/native-tasks", start())).status).toBe(403);
    expect((await f.post(`/api/v1/native-tasks/${taskId}/turn`, { clientRequestId: requestId, expectedRevision: 1, input: start().input })).status).toBe(403);
    expect((await f.post(`/api/v1/native-tasks/${taskId}/resume`, { expectedRevision: 1 })).status).toBe(403);
    expect((await f.post(`/api/v1/native-tasks/${taskId}/cancel`, { expectedRevision: 1 })).status).toBe(202);
    expect((await f.post(`/api/v1/native-tasks/${taskId}/release`, { expectedRevision: 1 })).status).toBe(200);
    expect(f.service.start).not.toHaveBeenCalled(); expect(f.service.turn).not.toHaveBeenCalled(); expect(f.service.resume).not.toHaveBeenCalled();
  });

  test("demo cannot acquire the live audio provider through create or follow-up", async () => {
    const f = await fixture({ ...human, userId: "p10-demo", roles: new Set(["VIEWER"]), sessionAuthSource: "WORKSPACE_ROUTER" });
    expect((await f.post("/api/v1/native-tasks", start())).status).toBe(403);
    expect((await f.post(`/api/v1/native-tasks/${taskId}/turn`, { clientRequestId: requestId, expectedRevision: 1, input: start().input })).status).toBe(403);
    expect(f.service.start).not.toHaveBeenCalled(); expect(f.service.turn).not.toHaveBeenCalled();
  });

  test("the chat options and rules page describe the same earlier folder to an operator", async () => {
    const { workspace, origin } = await fixture();
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const read = async () => (await (await fetch(origin + "/api/v1/native-tasks/options")).json()).data;
    const off = await read();
    expect(off.earlier).toBe("The AI cannot use tools here.");
    expect(await readRules(workspace)).toMatchObject({ earlier: off.earlier });
    writeRuntimeFirewallPolicy({ workspace, mode: "warn" });
    const on = await read();
    expect(on).toMatchObject({ earlier: "The AI can read files only in ./workspace/. AMC only tries out file changes.", earlierPaths: true });
    expect(await readRules(workspace)).toMatchObject({ earlier: on.earlier });
    // Regulated work is strict on purpose: the page says what counts there and offers no review.
    mkdirSync(join(workspace, "amc-control-plans", "regulated-starter"), { recursive: true });
    const strict = await read();
    expect(strict).toMatchObject({ stricter: on.earlier });
    for (const answer of [strict, await readRules(workspace)]) for (const name of ["earlier", "earlierPaths"]) expect(answer).not.toHaveProperty(name);
    const described = nativeTaskSchemas().NativeTaskOptions as { properties: object; required: string[] };
    for (const name of ["earlier", "earlierPaths", "stricter"]) expect([name in described.properties, described.required.includes(name)], name).toEqual([true, false]);
  });

  test("options and OpenAPI discover media without contacting a provider or inventing model support", async () => {
    const f = await fixture(), response = await fetch(`${f.origin}/api/v1/native-tasks/options?agentId=default`);
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ data: { nativeCsrfToken: proof, providers: [{
      input: { formats: ["text", "amc-image-input@2", "amc-audio-input@1"], modelSupport: "not-probed", maxPromptFrameBytes: 12_582_912 }
    }] } });
    const schemas = nativeTaskSchemas();
    expect(schemas.NativeTaskStart).toMatchObject({ properties: { input: { $ref: "#/components/schemas/NativeTaskStructuredInput" } } });
    expect(schemas.NativeTaskTurn).toMatchObject({ oneOf: [{ required: ["prompt"] }, { required: ["input"] }] });
    expect(schemas.NativeTaskEvent).toMatchObject({ properties: { attachment: { properties: { sha256: expect.anything(), byteLength: expect.anything() } } } });
    expect(f.service.start).not.toHaveBeenCalled(); expect(f.service.turn).not.toHaveBeenCalled();
  });
});

test("continuing past a limit and shortening a chat both require a revision and writable records", async () => {
  const f = await fixture(), path = "/api/v1/native-tasks/" + taskId;
  const more = { expectedRevision: 1, how: "more" }, short = { expectedRevision: 1, message: 4 };
  expect((await f.post(path + "/go-past", { how: "more" })).status).toBe(400);
  expect((await f.post(path + "/shorten", { ...short, message: 0 })).status).toBe(400);
  expect((await f.post(path + "/go-past", more)).status).toBe(200);
  expect((await f.post(path + "/shorten", short)).status).toBe(200);
  expect(f.service.goPast).toHaveBeenCalledWith(expect.objectContaining({ agentId: "default" }), taskId, more);
  expect(f.service.shorten).toHaveBeenCalledWith(expect.objectContaining({ agentId: "default" }), taskId, short);
  f.readOnly();
  expect((await f.post(path + "/go-past", more)).status).toBe(403);
  expect((await f.post(path + "/shorten", short)).status).toBe(403);
  expect(f.service.goPast).toHaveBeenCalledOnce();
  expect(f.service.shorten).toHaveBeenCalledOnce();
});

test("history cursors are exclusive and earlier messages use a positive position", async () => {
  const f = await fixture(), path = f.origin + "/api/v1/native-tasks/" + taskId;
  for (const query of ["before=0", "before=2&cursor=1", "limit=257", "pageCursor=", "pageCursor=a&cursor=2", "cursor=-1"]) {
    expect((await fetch(path + "?" + query)).status).toBe(400);
  }
  expect(f.service.poll).not.toHaveBeenCalled();
  expect((await fetch(path + "?before=4")).status).toBe(200);
  expect(f.service.poll).toHaveBeenLastCalledWith(expect.anything(), taskId, { before: 4 });
  expect((await fetch(path + "?pageCursor=abc&limit=12")).status).toBe(200);
  expect(f.service.poll).toHaveBeenLastCalledWith(expect.anything(), taskId, { cursor: "abc", limit: 12 });
});

test("memory and tool results use the chat's session and reject unrelated selectors", async () => {
  const f = await fixture(), path = f.origin + "/api/v1/native-tasks/" + taskId;
  const get = (action: string) => fetch(path + "/" + action);
  expect((await get("memory?sessionId=other")).status).toBe(400);
  expect((await get("memory?short=x")).status).toBe(400);
  f.service.poll.mockReturnValueOnce({ task: { ...view, sessionId: null }, events: [], truncated: false });
  expect((await get("memory")).status).toBe(409);
  expect((await get("memory?short=missing-row")).status).toBe(409);
  expect((await get("output?locator=unknown")).status).toBe(400);
  const locator = "amc-spill:v1:" + "a".repeat(64) + ":" + "b".repeat(32) + "-result";
  f.service.poll.mockReturnValueOnce({ task: { ...view, sessionId: null }, events: [], truncated: false });
  expect((await get("output?locator=" + locator)).status).toBe(404);
  const read = vi.spyOn(await import("../src/studio/chatReads.js"), "restOfResult");
  const output = () => get("output?locator=" + locator);
  for (const [status, code] of [["gone", 410], ["large", 413], ["binary", 415]] as const) {
    read.mockReturnValueOnce({ status });
    expect((await output()).status).toBe(code);
  }
  read.mockImplementationOnce(() => { throw new Error("private reason"); });
  const refused = await output();
  expect(refused.status).toBe(409);
  expect(await refused.text()).not.toContain("private reason");
  read.mockReturnValueOnce({ status: "ok", text: "Whole result", bytes: 12 });
  expect(await (await output()).json()).toMatchObject({ data: { text: "Whole result", bytes: 12 } });
  expect(read).toHaveBeenLastCalledWith(expect.any(String), view.sessionId, locator);
  expect((await get("background")).status).toBe(200);
  expect((await f.post("/api/v1/native-tasks/" + taskId + "/background/stop", { command: "finished" })).status).toBe(409);
  expect(f.service.background).toHaveBeenLastCalledWith(expect.anything(), taskId, "finished");
});

test("files and saved drafts need a direct sign-in and name only the person's chat", async () => {
  const f = await fixture(), path = f.origin + "/api/v1/native-tasks";
  const draft = await import("../src/studio/chatDraft.js");
  const here = vi.spyOn(draft, "directChatPerson").mockReturnValue(false);
  const files = vi.spyOn(await import("../src/studio/chatReads.js"), "folderFiles").mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ files: ["guide.md"], more: false });
  for (const address of ["/files", "/" + taskId + "/draft", "/" + taskId + "/next"])
    expect((await fetch(path + address)).status).toBe(403);
  expect(files).not.toHaveBeenCalled();
  here.mockReturnValue(true);
  expect((await fetch(path + "/files")).status).toBe(503);
  expect(await (await fetch(path + "/files")).json()).toMatchObject({ data: { files: ["guide.md"], more: false } });
  const mine = vi.spyOn(draft, "personalChat").mockReturnValue(null);
  expect((await fetch(path + "/" + taskId + "/draft")).status).toBe(404);
  expect(mine).toHaveBeenCalledWith(expect.any(String), taskId, expect.objectContaining({ agentId: "default" }));
  expect((await fetch(path + "/" + taskId + "/next")).status).toBe(404);
});

test("a read-only workspace refuses page reads and steering while keeping the timeline available", async () => {
  const f = await fixture(), prefix = "/api/v1/native-tasks", path = prefix + "/" + taskId;
  f.readOnly();
  expect((await f.post(prefix + "/open-page", { address: "https://example.invalid" })).status).toBe(403);
  expect((await f.post(path + "/steer", { expectedRevision: 1, text: "Pause" })).status).toBe(403);
  expect(f.service.steer).not.toHaveBeenCalled();
  const timeline = f.origin + path + "/timeline";
  expect((await fetch(timeline + "?answer=other")).status).toBe(400);
  f.service.poll.mockReturnValueOnce({ task: { ...view, sessionId: null }, events: [], truncated: false });
  expect(await (await fetch(timeline)).json()).toMatchObject({ data: { review: "not-started", events: [] } });
});

test("the page API describes a chat's copy on start, on reload and beside the files", () => {
  const paths = studioExtensionPaths(), schemas = studioExtensionSchemas();
  const name = { type: "string", pattern: expect.stringContaining("[a-z0-9]") };
  for (const key of ["NativeTaskStart", "NativeTask"]) expect(schemas).toHaveProperty([key, "properties", "folderCopy"], expect.objectContaining(name));
  for (const path of ["changes", "changes/git", "changes/files"]) {
    expect(paths).toHaveProperty(["/api/v1/" + path, "get", "responses", "200", "content", "application/json", "schema",
      "properties", "data", "properties", "folderCopy", "type"], ["string", "null"]);
  }
  for (const step of ["take-over", "remove"]) {
    expect(paths).toHaveProperty(["/api/v1/copies/" + step, "post", "requestBody", "content", "application/json", "schema", "required"],
      expect.arrayContaining(["chat", "password"]));
  }
});

test("a signed plan opts into reading the folder and can leave that choice out", () => {
  const paths = studioExtensionPaths();
  const body = ["/api/v1/schedules", "post", "requestBody", "content", "application/json", "schema"];
  expect(paths).toHaveProperty([...body, "properties", "readsFolder", "const"], true);
  expect(paths).toHaveProperty([...body, "required"], expect.not.arrayContaining(["readsFolder"]));
});

test("the command list names the commands that gave way for their owner", async () => {
  const f = await fixture();
  const command = { id: "one", command: "node server.js", state: "ended" as const, startedAt: 1, endedAt: 2, ended: "stopped" as const, output: "ready", cut: false };
  f.service.background.mockResolvedValueOnce({ commands: [command], gaveWay: [command.command], stopped: false });
  const list = () => fetch(f.origin + "/api/v1/native-tasks/" + taskId + "/background?agentId=default");
  expect(await (await list()).json()).toMatchObject({ data: { commands: [command], gaveWay: [command.command] } });
  expect(f.service.background).toHaveBeenCalledWith(expect.objectContaining({ principalId: "session:LOCAL_USER:" + human.userId }), taskId, undefined);
  f.service.background.mockRejectedValueOnce(new NativeTaskServiceError("TASK_NOT_FOUND", 404, "No such chat."));
  const hidden = await list();
  expect(hidden.status).toBe(404);
  expect(await hidden.text()).not.toContain(command.command);
});

describe("PDF reading for one message", () => {
  const path = "/api/v1/native-tasks/pdf-words";
  const bytes = Buffer.from("%PDF-1.7\n%%EOF"), body = { agentId: "default", data: bytes.toString("base64") };

  test("a chat on this computer can request words only at the named POST address", async () => {
    const { isNativeProtectedPath, isThisComputerRoute, nativeAllowedBrowserOrigins } = await import("../src/studio/nativeAdmission.js");
    const f = await fixture();
    const origins = nativeAllowedBrowserOrigins("127.0.0.1", Number(new URL(f.origin).port));
    expect(origins).toContain(f.origin);
    expect(isNativeProtectedPath(path, "POST")).toBe(true);
    expect(isThisComputerRoute(path, "POST", path)).toBe(true);
    expect(isThisComputerRoute(path, "GET", path)).toBe(false);
    expect(isThisComputerRoute(path, "POST", path + "/other")).toBe(false);
    expect((await f.post(path, body, { origin: "https://elsewhere.invalid" })).status).toBe(403);
  });

  test("an interrupted PDF upload stops before any words can be read", async () => {
    const { IncomingMessage } = await import("node:http");
    const { Socket } = await import("node:net");
    const { bodyJsonSchema } = await import("../src/api/nativeTasksRouter.js");
    const { pdfWordsSchema } = await import("../src/documents/pdfForPage.js");
    const message = new IncomingMessage(new Socket());
    try {
      const reading = bodyJsonSchema(message, pdfWordsSchema);
      message.emit("data", Buffer.from('{"data":"JVBER'));
      message.emit("aborted");
      await expect(reading).rejects.toMatchObject({ message: "Native request body was interrupted." });
    } finally { message.destroy(); }
  });

  test("requires a session, proof for this session, an operator and a writable workspace", async () => {
    const reader = await import("../src/documents/pdfWords.js");
    vi.spyOn(reader, "readsPdfHere").mockReturnValue(true);
    const read = vi.spyOn(reader, "pdfWords").mockResolvedValue({ text: "Grüße", pages: 1, read: 1 });
    const anonymous = await fixture(null), viewer = await fixture({ ...human, roles: new Set(["VIEWER"]) }), operator = await fixture();
    expect((await anonymous.post(path, body)).status).toBe(401);
    expect((await operator.post(path, body, { [NATIVE_CSRF_HEADER]: undefined })).status).toBe(403);
    expect((await viewer.post(path, body)).status).toBe(403);
    operator.readOnly();
    const response = await operator.post(path, body);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "NATIVE_READ_ONLY" });
    expect(read).not.toHaveBeenCalled();
  });

  test("refuses a body over the message limit before reading", async () => {
    const { NATIVE_MESSAGE_BYTES } = await import("../src/studio/nativeTaskInput.js");
    const f = await fixture();
    expect((await f.post(path, { data: "A".repeat(NATIVE_MESSAGE_BYTES) })).status).toBe(413);
  });

  test("options say when this computer can read a PDF", async () => {
    const reader = await import("../src/documents/pdfWords.js");
    const available = vi.spyOn(reader, "readsPdfHere").mockReturnValue(false), f = await fixture();
    const options = async () => (await fetch(f.origin + "/api/v1/native-tasks/options?agentId=default")).json();
    expect(await options()).toMatchObject({ data: { pdfWords: false } });
    const response = await f.post(path, body);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "NATIVE_PDF_NO_READER" });
    available.mockReturnValue(true);
    expect(await options()).toMatchObject({ data: { pdfWords: true } });
    const words = { text: "Grüße", pages: 1, read: 1 };
    const read = vi.spyOn(reader, "pdfWords").mockResolvedValue(words);
    const ok = await f.post(path, body);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ data: words });
    expect(read).toHaveBeenCalledWith(bytes);
    expect(f.service.start).not.toHaveBeenCalled();
  });

  test("gives a reason in words and offers a scan as pictures only when asked", async () => {
    const reader = await import("../src/documents/pdfWords.js"), f = await fixture();
    vi.spyOn(reader, "readsPdfHere").mockReturnValue(true);
    const invalid = await f.post(path, { data: Buffer.from("letter").toString("base64") });
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ code: "NATIVE_PDF_UNREADABLE", error: "This file is not a PDF." });
    const error = "This PDF holds no words.", pages = { pages: 2, read: 1, pictures: ["AQID"] };
    vi.spyOn(reader, "pdfWords").mockRejectedValue(new reader.PdfProblem(error, true));
    const images = vi.spyOn(reader, "pdfPages").mockResolvedValue(pages);
    const scan = await f.post(path, body);
    expect(scan.status).toBe(422);
    expect(await scan.json()).toMatchObject({ code: "NATIVE_PDF_NO_WORDS", error });
    expect(images).not.toHaveBeenCalled();
    const asPictures = await f.post(path, { ...body, pictures: true });
    expect(asPictures.status).toBe(200);
    expect(await asPictures.json()).toMatchObject({ data: pages });
    expect(images).toHaveBeenCalledWith(bytes);
    images.mockRejectedValueOnce(new Error("no picture"));
    expect(await (await f.post(path, { ...body, pictures: true })).json()).toMatchObject({ code: "NATIVE_PDF_NO_WORDS", error });
  });
});

test("the memory of a chat gives the same advice as the terminal for its own local AI", async () => {
  const memory = await import("../src/studio/nativeTaskMemory.js");
  const { littleRoom, rememberOne } = await import("../src/llm/modelAbilities.js");
  const f = await fixture(), path = f.origin + "/api/v1/native-tasks/" + taskId + "/memory";
  const parts = { told: 10, mine: 1, answers: 2, tools: 0, pictures: 0 };
  const read = vi.spyOn(memory, "readChatMemory").mockReturnValue({ parts });
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-room-")));
  vi.stubEnv("AMC_HOME", home);
  try {
    rememberOne("lmstudio", "local", { levels: null, usual: null, longest: null, stops: null, reads: 4096 });
    const advice = littleRoom("lmstudio", "local");
    expect(advice).toContain("4,096 tokens");
    for (const model of ["local", "other"]) {
      f.service.poll.mockReturnValueOnce({ task: { ...view, provider: "lmstudio", model }, events: [], truncated: false });
      expect(await (await fetch(path)).json()).toEqual({ ok: true, data: { parts, ...(model === "local" && { littleRoom: advice }) } });
    }
    expect(read).toHaveBeenCalledWith(expect.any(String), view.sessionId, "default", null);
  } finally { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); }
});
