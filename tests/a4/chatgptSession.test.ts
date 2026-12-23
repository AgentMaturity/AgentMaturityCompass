import { randomUUID, createHash, generateKeyPairSync, sign } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import * as oidc from "../../src/identity/oidc/jwtVerify.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { AMCNativeClient } from "../../src/sdk/nativeAgentClient.js";
import { a4, A4Project, aspireAnswers, a4Workspace, serviceFor, type A4Workspace } from "./a4Harness.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); cleanupGovernanceFixtures(); });

const path = "/api/v1/a4/connections/chatgpt";
const request = (f: A4Workspace, action: string) => a4(f.workspace, f.owner, "POST", path, { action }, { local: true });
const callbackFor = (auth: URL, values: Record<string, string>) => {
  const callback = new URL(auth.searchParams.get("redirect_uri")!);
  callback.search = new URLSearchParams({ state: auth.searchParams.get("state")!, ...values }).toString();
  return callback;
};
const begin = async (f: A4Workspace, action = "begin") => {
  const result = await request(f, action);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return new URL(String(result.body.data!.authorizeUrl));
};

test("ChatGPT registration is an explicit loopback owner action and a denied callback consumes no credential", async () => {
  const f = a4Workspace();
  const exchange = vi.spyOn(oidc, "oidcFetchJson").mockRejectedValue(new Error("no traffic expected"));
  expect((await a4(f.workspace, f.owner, "POST", path, { action: "begin" })).status).toBe(403);
  expect((await a4(f.workspace, "demo", "POST", path, { action: "begin" }, { local:true })).status).toBe(403);
  expect((await a4(f.workspace, f.owner, "POST", path, { action: "begin", redirectUri: "https://example.org/" }, { local:true })).status).toBe(400);
  const auth = await begin(f);
  expect(auth.origin + auth.pathname).toBe("https://auth.openai.com/api/accounts/authorize");
  expect(Object.fromEntries(auth.searchParams)).toMatchObject({
    response_type: "code", client_id: "dynamic_agent_client", agent_name_hint: "Agent Maturity Compass", code_challenge_method: "S256",
    ext_agent_host_id: expect.stringMatching(/^urn:uuid:/), resource: "https://api.openai.com/v1",
    scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
    redirect_uri: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
  });
  expect(auth.searchParams.get("nonce")).not.toBe(auth.searchParams.get("state"));
  const wrong = await fetch(callbackFor(auth, { state: "unrelated", code: "wrong" }));
  expect(wrong.status).toBe(400);
  expect((await request(f,"status")).body.data?.state).toBe("waiting");
  const other = await a4(f.workspace, f.alice, "POST", path, { action: "status" }, { local:true });
  expect(other.body.data?.state).toBe("disconnected");
  const denied = await fetch(callbackFor(auth, { error: "access_denied" }));
  expect(denied.headers.get("cache-control")).toContain("no-store");
  expect((await request(f,"status")).body.data?.state).toBe("denied");
  expect(exchange).not.toHaveBeenCalled();
  await request(f, "disconnect");
});

// The OAuth token and model endpoints are test doubles. ID tokens go through AMC's real OpenID signature and nonce verifier.
test("the local owner verifies ChatGPT authorization, sees only selectable models, and revokes without saving bearer secrets", async () => {
  const f = a4Workspace({ solo: true });
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(process.env.AMC_HOME!, "trial-keys"));
  const realFetch = globalThis.fetch;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const keys = createServer((_req, res) => { res.setHeader("Content-Type","application/json"); res.end(JSON.stringify({
    keys: [{ ...publicKey.export({ format: "jwk" }), use: "sig", alg: "RS256", kid: "local" }]
  })); });
  await new Promise<void>(resolve => keys.listen(0, "127.0.0.1", resolve));
  const port = (keys.address() as { port: number }).port;
  vi.stubEnv("AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK","1");
  const verify = oidc.verifyJwtIdToken;
  vi.spyOn(oidc, "verifyJwtIdToken").mockImplementation(params => {
    expect(params.jwksUri).toBe("https://auth.openai.com/.well-known/jwks.json");
    return verify({ ...params, jwksUri: `http://127.0.0.1:${port}/keys` });
  });
  let client = "oaiapp_test-amc";
  let expiry = 3600, refreshCount = 0, scopeWithdrawn = false, revokeStatus = 200, expectedToken = "access-example-987";
  let sub = "fictional-owner", nonce = "", granted = "openid resource.invoke chatgpt.tokens.use.direct", revoked = "";
  const encode = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
  const exchange = vi.spyOn(oidc, "oidcFetchJson").mockImplementation(async (url, options) => {
    expect(url).toBe("https://auth.openai.com/api/accounts/oauth/token");
    const now = Math.floor(Date.now() / 1000);
    const payload = { iss: "https://auth.openai.com", aud: client, sub, nonce, iat: now, exp: now + 3600 };
    const input = encode({ alg: "RS256", kid: "local" }) + "." + encode(payload);
    expect(options?.form?.get("client_id")).toBe(client);
    if (options?.form?.get("grant_type") === "refresh_token") {
      refreshCount++;
      expect(options.form.get("refresh_token")).toBe("refresh-example-987");
      expect(options.form.has("scope")).toBe(false);
      expectedToken = "rotated-access-" + refreshCount;
      return { access_token: expectedToken, refresh_token: "rotated-refresh-" + refreshCount, expires_in: 3600, token_type: "Bearer",
        ...(scopeWithdrawn ? { scope: "openid" } : {}) };
    }
    expectedToken = "access-example-987";
    return { access_token: expectedToken, expires_in: expiry, token_type: "Bearer", refresh_token: "refresh-example-987",
      scope: granted, id_token: input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url") };
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string, opts: RequestInit) => {
    expect(opts.redirect).toBe("error");
    if (url === "https://auth.openai.com/api/accounts/oauth/revoke") {
      revoked = String(opts.body);
      return new Response(null, { status: revokeStatus });
    }
    expect(url).toBe("https://api.openai.com/v1/models");
    expect(new Headers(opts.headers).get("authorization")).toBe("Bearer " + expectedToken);
    return Response.json({ models: [{ slug: "gpt-test", display_name: "Test model", visibility: "list" },
      { slug: "gpt-other", display_name: "Hidden model", visibility: "hide" }] });
  }));
  const approve = async (auth: URL, id = client, match = true) => {
    nonce = match ? auth.searchParams.get("nonce")! : "unexpected";
    const callback = await realFetch(callbackFor(auth,{ code:"code-private", ...(id ? { client_id: id } : {}) }));
    expect((await callback.text())).not.toMatch(/code-private|access-example|refresh-example/);
    return request(f,"status");
  };
  try {
    const auth = await begin(f);
    const result = await approve(auth);
    expect(result.body.data).toMatchObject({ state: "connected" });
    const form = exchange.mock.calls[0]![1]!.form!;
    expect(Object.fromEntries(form)).toMatchObject({ client_id: client, resource: "https://api.openai.com/v1",
      grant_type: "authorization_code", code: "code-private", redirect_uri: auth.searchParams.get("redirect_uri") });
    expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(auth.searchParams.get("code_challenge"));
    const catalog = await request(f,"models");
    expect(catalog.body.data?.models).toEqual([{ id: "gpt-test", name: "Test model" }]);
    const project = await A4Project.create(f.workspace, f.owner);
    await project.ok(f.owner, "/stages/aspire/answers", { answers: aspireAnswers() });
    const body = { expectedHeadSeq: project.head, clientRequestId: randomUUID(), provider: "chatgpt",
      connection: "chatgpt", model: "gpt-test", example: "Fictional support case." };
    const send = (action: string, changes: object) => a4(f.workspace, f.owner, "POST", project.path + "/trial/" + action,
      { ...body, ...changes }, { local: true });
    expect((await send("review", { model: "gpt-other" })).body.code).toBe("A4_CHATGPT_RECONNECT");
    const review = await send("review", {});
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    const launch = vi.spyOn(AMCNativeClient, "start").mockRejectedValue(new Error("Stop in the local fixture before provider dispatch"));
    const confirmation = { confirmed: true, reviewDigest: review.body.data!.reviewDigest };
    expect((await send("run", { ...confirmation, apiKey: "do-not-combine" })).status).toBe(400);
    expect(launch).not.toHaveBeenCalled();
    const task = await send("run", confirmation);
    expect(task.status, JSON.stringify(task.body)).toBe(200);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch.mock.calls[0]![0]).toMatchObject({ provider: "chatgpt", model: "gpt-test", maxSteps: 1, maxRetries: 0,
      tools: "none", credentialsMode: "operator-only", env: { AMC_CHATGPT_ACCESS_TOKEN: "access-example-987" } });
    expect(JSON.stringify([review, task])).not.toMatch(/access-example|refresh-example/);
    const home = join(process.env.AMC_HOME!, "chatgpt");
    const stored = readdirSync(home).map(file => readFileSync(join(home,file),"utf8")).join("");
    expect(stored).toContain(client);
    expect(stored + JSON.stringify([catalog,result])).not.toMatch(/code-private|access-example|refresh-example|fictional-owner|code_verifier/);
    expect((await request(f, "disconnect")).body.data).toEqual({ state: "disconnected", revoked: true });
    expect(Object.fromEntries(new URLSearchParams(revoked))).toEqual({ token: "refresh-example-987", token_type_hint: "refresh_token", client_id: client });
    const again = await begin(f);
    expect(again.searchParams.get("client_id")).toBe(client);
    expect(again.searchParams.has("agent_name_hint")).toBe(false);
    expect(again.searchParams.get("ext_agent_host_id")).toBe(auth.searchParams.get("ext_agent_host_id"));
    expect(again.searchParams.get("state")).not.toBe(auth.searchParams.get("state"));
    expect((await approve(again, "different")).body.data?.state).toBe("failed");
    expect(exchange).toHaveBeenCalledTimes(1);
    expect((await approve(await begin(f), "", false)).body.data?.state).toBe("failed");
    sub = "different-owner";
    expect((await approve(await begin(f))).body.data?.state).toBe("failed");
    sub = "fictional-owner";
    granted = "openid profile";
    client = "oaiapp_ineligible";
    expect((await approve(await begin(f, "different"))).body.data?.state).toBe("unavailable");
    client = "oaiapp_test-amc";
    expect((await begin(f)).searchParams.get("client_id")).toBe(client);
    granted += " chatgpt.tokens.use.direct";
    expect((await approve(await begin(f), "")).body.data?.state).toBe("connected");
    await request(f,"models");
    expect((await send("run", confirmation)).body.code).toBe("A4_REVIEW_CHANGED");
    expect(launch).toHaveBeenCalledTimes(1);
    await request(f,"disconnect");
    expiry = 40;
    expect((await approve(await begin(f))).body.data?.state).toBe("connected");
    const lists = await Promise.all([request(f,"models"), request(f,"models")]);
    expect(lists.map(x => x.body.data?.state)).toEqual(["connected", "connected"]);
    expect(refreshCount).toBe(1);
    expect((await request(f,"disconnect")).body.data?.revoked).toBe(true);
    expect(new URLSearchParams(revoked).get("token")).toBe("rotated-refresh-1");
    expect((await approve(await begin(f))).body.data?.state).toBe("connected");
    scopeWithdrawn = true;
    revokeStatus = 503;
    expect((await request(f,"models")).body.data).toEqual({ state: "disconnected", revoked: false });
    expect(new URLSearchParams(revoked).get("token")).toBe("rotated-refresh-2");
    expect((await request(f,"status")).body.data?.state).toBe("disconnected");
  } finally {
    await request(f, "disconnect");
    keys.closeAllConnections();
    keys.close();
  }
}, 45_000);

test("a chosen sign-in survives restart, stays personal, and disconnect removes it", async () => {
  const f = a4Workspace();
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(process.env.AMC_HOME!, "plan-keys"));
  const { endChatGPTConnections } = await import("../../src/identity/chatgpt/session.js");
  const realFetch = fetch;
  const access = randomUUID(), renewal = randomUUID();
  vi.spyOn(oidc, "verifyJwtIdToken").mockResolvedValue({ ok: true, claims: { sub: "one" } });
  const exchange = vi.spyOn(oidc, "oidcFetchJson").mockImplementation(async (_url, options) => ({
    access_token: access, expires_in: 3600, token_type: "Bearer",
    refresh_token: options?.form?.get("grant_type") === "refresh_token" ? randomUUID() : renewal,
    scope: "chatgpt.tokens.use.direct", id_token: randomUUID()
  }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/models")
    ? Response.json({ models: [{ slug: "model", display_name: "Model", visibility: "list" }] }) : new Response(null)));
  const connect = await a4(f.workspace, f.owner, "POST", path, { action: "connect", keep: true }, { local: true });
  const auth = new URL(String(connect.body.data?.authorizeUrl));
  await realFetch(callbackFor(auth, { code: randomUUID(), client_id: "issued" }));
  const status = await request(f, "status");
  expect(status.body.data).toMatchObject({ state: "connected", renews: true, expiresAt: expect.any(Number) });
  expect(JSON.stringify(status).includes(access) || JSON.stringify(status).includes(renewal)).toBe(false);
  await endChatGPTConnections(f.workspace);
  expect((await request(f, "status")).body.data?.renews).toBe(true);
  expect(exchange).toHaveBeenCalledTimes(1);
  expect((await a4(f.workspace, f.alice, "POST", path, { action: "status" }, { local: true })).body.data?.state).toBe("disconnected");
  expect((await request(f, "models")).body.data?.models).toHaveLength(1);
  expect(exchange).toHaveBeenCalledTimes(2);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now - 86400_000);
  await request(f, "models");
  clock.mockReturnValue(now + 86400_000);
  await request(f, "models");
  clock.mockRestore();
  expect(exchange).toHaveBeenCalledTimes(4);
  const ended = vi.spyOn(serviceFor(f.workspace) as Required<ReturnType<typeof serviceFor>>, "endPlanChats").mockResolvedValue();
  await request(f, "disconnect");
  expect(ended.mock.calls).toEqual([["session:LOCAL_USER:" + f.owner.userId]]);
  await endChatGPTConnections(f.workspace);
  expect((await request(f, "status")).body.data?.state).toBe("disconnected");
}, 60_000);
