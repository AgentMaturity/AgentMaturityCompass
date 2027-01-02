import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";
import { gatewayConfigSchema, initGatewayConfig } from "../src/gateway/config.js";
import * as gatewaySettings from "../src/gateway/config.js";
import { startGateway } from "../src/gateway/server.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import YAML from "yaml";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { openLedger } from "../src/ledger/ledger.js";
import * as audit from "../src/studio/studioAudit.js";
import { issueAgentToken } from "../src/studio/studioState.js";
import { addUser, createSession, initUsersConfig, usersConfigSigPath } from "../src/auth/authApi.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import { inspectLeaseToken, verifyLeaseToken } from "../src/leases/leaseVerifier.js";
import { revokedLeaseIdSet } from "../src/leases/leaseStore.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";

const admin = randomUUID();
const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-access-contract-")));
const workspace = join(root, "workspace");
const spec = generateFullOpenApiSpec();
let server: Awaited<ReturnType<typeof startStudioApiServer>>;

beforeAll(async () => {
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  initUsersConfig({ workspace, username: "test-owner", password: randomUUID() });
  server = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: admin });
}, 60_000);

afterAll(async () => {
  try { await server?.close(); } finally { vi.unstubAllEnvs(); }
});

function request(path: string, input?: unknown, authenticated = true) {
  return fetch(server.url + path, {
    headers: { ...(authenticated ? { "x-amc-admin-token": admin } : {}), "Content-Type": "application/json" },
    ...(input === undefined ? {} : { method: "POST", body: typeof input === "string" ? input : JSON.stringify(input) })
  });
}

async function fromContract(path: string, input?: unknown, template?: string) {
  const name = template ?? path.split("?")[0]!.replace("/default/", "/{agentId}/");
  const operation = spec.paths[name]![input === undefined ? "get" : "post"] as {
    responses: Record<string, { content: Record<string, { schema: object }> }>;
  };
  const reply = await request(path, input);
  expect(reply.status, path).toBe(200);
  const body = await reply.json();
  const schema = operation.responses["200"]!.content["application/json"]!.schema;
  const validate = new Ajv2020({ strict: false, validateFormats: false }).compile({ components: spec.components, ...schema });
  expect(validate(body), path + " " + JSON.stringify(validate.errors)).toBe(true);
  return body;
}

it("delivers the CLI document to an authenticated Studio reader", async () => {
  expect((await request("/openapi.yaml", undefined, false)).status).toBe(401);
  const agentToken = issueAgentToken(workspace, "default").token;
  const denied = await fetch(server.url + "/openapi.yaml", { headers: { "x-amc-agent-token": agentToken } });
  expect(denied.status).toBe(403);
  const viewer = createSession({ workspace, user: addUser({ workspace, username: "reader", password: randomUUID(), roles: ["VIEWER"] }) });
  const reader = await fetch(server.url + "/openapi.yaml", { headers: { cookie: "amc_session=" + viewer.token } });
  expect(reader.status).toBe(200);
  expect(await reader.text()).toContain("/approvals/{id}/approve");
  const reply = await request("/openapi.yaml");
  expect(reply.status).toBe(200);
  expect(reply.headers.get("content-type")).toContain("yaml");
  expect(YAML.parse(await reply.text())).toEqual(JSON.parse(JSON.stringify(spec)));
}, 20_000);

it("describes responses on standalone paths without an invented API prefix", async () => {
  for (const path of ["/agents", "/agents/default/status", "/leases", "/leases/status", "/assurance/runs", "/cgx/graph/latest", "/plugins/installed"]) {
    await fromContract(path);
  }
}, 30_000);

it("limits the assessment history to signed-in workspace readers and an exact agent ID", async () => {
  const path = "/agents/default/status?view=assessment";
  expect((await request(path, undefined, false)).status).toBe(401);
  const token = issueAgentToken(workspace, "default").token;
  const denied = await fetch(server.url + path, { headers: { "x-amc-agent-token": token } });
  expect(denied.status).toBe(403);
  for (const invalid of ["DEFAULT", "---", "%GG", "%2F", "%20", "a".repeat(129)]) {
    expect.soft((await request("/agents/" + invalid + "/status?view=assessment")).status, invalid).toBe(400);
  }
  expect((await request("/agents/unbuilt/status?view=assessment")).status).toBe(200);
  const viewer = createSession({ workspace, user: addUser({ workspace, username: "assessment-reader", password: randomUUID(), roles: ["VIEWER"] }) });
  const read = await fetch(server.url + path, { headers: { cookie: "amc_session=" + viewer.token } });
  expect(read.status).toBe(200);
  expect(await read.json()).toEqual({ agentId: "default", state: "empty", latest: null, comparison: null });
  expect(await fromContract(path, undefined, "/agents/{agentId}/status")).toMatchObject({ state: "empty" });
  expect(await (await request("/agents/default/status")).json()).toEqual({ agentId: "default", latestRun: null });
});

it("distinguishes owner setup, public pages and a human-only lifecycle change from a token read", async () => {
  for (const page of ["/console", "/console/dashboard", "/console/dashboard.html", "/console/score"]) {
    const response = await fetch(server.url + page, { redirect: "manual" });
    expect(response.status, page).toBe(308);
    expect(spec.paths[page]?.get).toMatchObject({ security: [], responses: { "308": {} } });
  }
  for (const page of ["/console/", "/health", "/auth/first-owner"]) {
    expect((await request(page, undefined, false)).status, page).toBe(200);
    expect(spec.paths[page]?.get).toMatchObject({ security: [], responses: { "200": {} } });
  }
  expect((await request("/auth/first-owner", {}, false)).status).toBe(403);
  expect(spec.paths["/auth/first-owner"]?.get).toMatchObject({ responses: { "200": { content: { "application/json": { schema: {
    properties: { setup: { enum: expect.arrayContaining(["closed", "terminal-code", "command", "creating", "desktop-restart"]) } }
  } } } } } });
  expect(spec.paths["/auth/first-owner"]?.post).toMatchObject({ requestBody: { required: true }, responses: { "403": {} } });
  const path = "/api/v1/lifecycle/agents/default";
  await fromContract(path, undefined, "/api/v1/lifecycle/agents/{agentId}");
  expect((await request(path + "/transition", { to: "suspended", note: "Local authorization test" })).status).toBe(403);
  expect(spec.paths["/api/v1/lifecycle/agents/{agentId}/transition"]?.post).toMatchObject({
    security: [{ sessionCookie: [] }], "x-amc-roles": ["OWNER"], requestBody: { required: true }, responses: { "201": {}, "403": {} }
  });
});

it("describes local OTLP formats and verifies the receiver refuses unauthenticated submissions", async () => {
  for (const signal of ["logs", "metrics", "traces"]) {
    const path = "/v1/" + signal;
    const response = await request(path, {}, false);
    expect(response.status, path).toBe(401);
    const post = spec.paths[path]?.post as { requestBody: { content: object } };
    expect(post).toMatchObject({ security: [{ leaseToken: [] }], requestBody: { required: true } });
    expect(Object.keys(post.requestBody.content).sort()).toEqual(signal === "traces" ?
      ["application/json", "application/x-protobuf"] : ["application/json"]);
  }
});

it("protects vault read responses from caches and looks up catalog ratings by name", async () => {
  const key = "test-reference-" + randomUUID();
  const saved = await request("/api/v1/vault/secret/set", { key, value: randomUUID() });
  expect(saved.status).toBe(200);
  await fromContract("/api/v1/vault/secret/" + key, undefined, "/api/v1/vault/secret/{key}");
  const value = await request("/api/v1/vault/secret/" + key);
  expect(value.status).toBe(200);
  expect(value.headers.get("cache-control")).toContain("no-store");
  expect(spec.paths["/api/v1/vault/secret/{key}"]?.get).toMatchObject({ "x-amc-roles": ["OWNER"] });
  for (const tail of ["catalog", "search?limit=1&order=asc", "packs/example/ratings"]) {
    const path = "/api/v1/marketplace/" + tail;
    expect((await request(path, undefined, false)).status).toBe(401);
    await fromContract(path, undefined, tail.includes("ratings") ? "/api/v1/marketplace/packs/{name}/ratings" : undefined);
  }
}, 30_000);

it("matches the runtime and evidence access checks for stop, release and export", async () => {
  const stop = "/api/v1/runtime/kill-switch";
  await fromContract(stop);
  const release = stop + "/release";
  expect(spec.paths[stop]?.post).toMatchObject({ "x-amc-roles": ["OWNER"], responses: { "201": {} } });
  expect(spec.paths[release]?.post).toMatchObject({ security: [{ sessionCookie: [] }], "x-amc-roles": ["OWNER"] });
  expect((await request(release, { incidentId: "i", killId: "k" })).status).toBe(403);
  const exportPath = "/api/v1/evidence/sessions/{sessionId}/export";
  expect(spec.paths[exportPath]?.get).toMatchObject({ "x-amc-roles": ["AUDITOR", "OWNER"],
    responses: { "200": { content: { "application/json": {}, "text/html": {} } }, "409": {} } });
  expect((await request(exportPath.replace("{sessionId}", "missing-session") + "?format=other")).status).toBe(400);
  for (const path of ["/api/v1/lifecycle/surfaces", "/api/v1/lifecycle/runs", "/api/v1/org/roles",
    "/api/v1/evidence/episodes", "/api/v1/evidence/decisions", "/api/v1/assurance/fp", "/api/v1/assurance/policy/default"]) {
    expect((await request(path, undefined, false)).status, path).toBe(401);
    await fromContract(path);
  }
}, 30_000);

const exact = { ttl: "5m", scopes: "gateway:inference", routes: "/local/v1/chat/completions", models: "example-local-model", rpm: 2, tpm: 4096 };
it.each([
  ["audio/speech", "audio", { input: "Test", voice: "fixture" }],
  ["images/generations", "images", { prompt: "A pine tree" }],
  ["embeddings", "embeddings", { input: "Pine tree" }]
] as const)("grants one new OpenAI operation for %s, never via an older lease", async (suffix, operation, fields) => {
  const routes = "/openai/v1/" + suffix, path = "/agents/default/lease";
  const profile = { ...exact, routes };
  const { lease, leaseId } = await fromContract(path, profile);
  const input = () => ({ workspace, token: lease, expectedAgentId: "default", expectedWorkspaceId: workspaceIdFromDirectory(workspace),
    revokedLeaseIds: revokedLeaseIdSet(workspace), requiredScope: "gateway:llm" as const, requestMethod: "POST",
    routePath: routes, model: exact.models, textRequest: { target: routes, contentType: "application/json",
      body: Buffer.from(JSON.stringify({ model: exact.models, ...fields })) } });
  const granted = verifyLeaseToken(input());
  expect(granted.ok, granted.error).toBe(true);
  expect(granted.payload).toMatchObject({ inferenceOperation: operation, scopes: ["gateway:inference"] });
  const { sign } = await import("node:crypto");
  const { getSigningKey } = await import("../src/crypto/keys.js");
  const { canonicalize } = await import("../src/utils/json.js");
  // Model the signed form of an older, unsupported grant. It must stay unusable.
  const legacy = Buffer.from(canonicalize({ ...granted.payload!, inferenceOperation: undefined }));
  const signed = legacy.toString("base64url") + "." + sign(null, legacy, getSigningKey(workspace, "lease")).toString("base64url");
  expect(inspectLeaseToken({ ...input(), token: signed, requiredScope: undefined }).ok).toBe(true);
  expect(verifyLeaseToken({ ...input(), token: signed }).ok).toBe(false);
  for (const change of [
    { requestMethod: "GET" }, { model: "different" }, { model: null }, { routePath: "/openai/v1/chat/completions" },
    { requiredScope: "bridge:report" as const }, { textRequest: { ...input().textRequest, target: routes + "?option=1" } },
    { textRequest: { ...input().textRequest, body: Buffer.from(JSON.stringify({ model: "another", ...fields })) } },
    { textRequest: { ...input().textRequest, body: Buffer.from(JSON.stringify({ model: exact.models, ...fields, stream: true })) } },
    { textRequest: { ...input().textRequest, body: Buffer.from(JSON.stringify({ model: exact.models, ...fields, tools: [] })) } }
  ]) expect(verifyLeaseToken({ ...input(), ...change }).ok).toBe(false);
  for (const change of [{ scopes: "gateway:text", destinationSha256: "0".repeat(64) },
    { scopes: "gateway:inference,bridge:report" }, { routes: routes + ",/openai/v1/chat/completions" }, { models: "*" }])
    expect((await request(path, { ...profile, ...change })).status).toBe(400);
  await fromContract("/leases/revoke", { leaseId });
  expect(verifyLeaseToken(input()).ok).toBe(false);
});

it.each(["/leases/issue", "/agents/default/lease"])("only grants one model and returns a working revocation ID on %s", async path => {
  const input = path === "/leases/issue" ? { ...exact, agentId: "default" } : exact;
  expect((await request(path, input, false)).status).toBe(401);
  const { lease, leaseId } = await fromContract(path, input);
  const validate = () => ({ workspace, token: lease, expectedAgentId: "default", expectedWorkspaceId: workspaceIdFromDirectory(workspace),
    revokedLeaseIds: revokedLeaseIdSet(workspace) });
  const inference = { requiredScope: "gateway:llm", requestMethod: "POST", routePath: exact.routes, model: exact.models } as const;
  const permitted = verifyLeaseToken({ ...validate(), ...inference });
  expect(permitted.ok, permitted.error).toBe(true);
  expect(permitted.payload!.expiresTs - permitted.payload!.issuedTs).toBe(300_000);
  expect(permitted.payload!.leaseId).toBe(leaseId);
  expect(permitted.payload!.scopes).toEqual(["gateway:inference"]);
  expect(verifyLeaseToken({ ...validate(), ...inference, model: "other" }).ok).toBe(false);
  expect(verifyLeaseToken({ ...validate(), ...inference, routePath: "/other" }).ok).toBe(false);
  for (const requiredScope of ["toolhub:execute", "bridge:report", "proxy:connect"] as const) {
    expect(verifyLeaseToken({ ...validate(), requiredScope }).ok).toBe(false);
  }
  expect((await request("/leases/revoke", { leaseId }, false)).status).toBe(401);
  expect(await fromContract("/leases/revoke", { leaseId })).toEqual({ leaseId });
  expect(verifyLeaseToken({ ...validate(), ...inference }).ok).toBe(false);
  const ledger = openLedger(workspace);
  try {
    const records = ledger.getAllEvents().filter(e => e.event_type === "audit" && e.meta_json.includes(leaseId));
    expect(records.map(r => JSON.parse(r.meta_json))).toEqual([
      expect.objectContaining({ auditType: "CONSOLE_LEASE_ISSUED", actor: "bootstrap-admin", leaseId, scopes: ["gateway:inference"] }),
      expect.objectContaining({ auditType: "CONSOLE_LEASE_REVOKED", actor: "bootstrap-admin", leaseId })
    ]);
    expect(JSON.stringify(records).includes(lease)).toBe(false);
  } finally { ledger.close(); }
});

it("does not turn mistakes or an omitted scope into wider access", async () => {
  const input = { ...exact, agentId: "default" };
  for (const fields of [{}, { ...input, durationSec: 90 }, { ...input, ttl: "5s" }, { ...input, scopes: undefined },
    { ...input, scopes: ["gateway:inference"] }, { ...input, models: "*" }, { ...input, routes: "/local" },
    { ...input, models: "sk-" + "z".repeat(25) }, { ...input, rpm: "1" }, { ...input, scopes: "gateway:inference,toolhub:execute" },
    '{"ttl":"5m","ttl":"60m","agentId":"default","scopes":"gateway:llm"}']) {
    const response = await request("/leases/issue", fields);
    expect(response.status).toBe(400);
    expect(await response.json()).not.toHaveProperty("lease");
  }
  expect((await request("/agents/default/lease", { ...input, agentId: "other" })).status).toBe(400);
  expect((await request("/leases/revoke", { leaseId: "not-a-lease-id" })).status).toBe(400);
  expect((await request("/leases/revoke", { leaseId: "lease_" + "a".repeat(32), reason: "sk-" + "z".repeat(25) })).status).toBe(400);
});

it("reports a missing revocation receipt without re-enabling the lease", async () => {
  const { leaseId } = await fromContract("/agents/default/lease", exact);
  const outage = vi.spyOn(audit, "writeStudioAuditEvent").mockImplementationOnce(() => { throw Error("private cause"); });
  try {
    expect(await fromContract("/leases/revoke", { leaseId })).toEqual({ leaseId, auditWarning: "RECEIPT_UNAVAILABLE" });
    expect(revokedLeaseIdSet(workspace).has(leaseId)).toBe(true);
  } finally { outage.mockRestore(); }
});

it("blocks new grants even for the bootstrap admin while the user signature is invalid", async () => {
  const file = usersConfigSigPath(workspace), sig = readFileSync(file);
  try {
    writeFileSync(file, "{}");
    expect((await request("/agents/default/lease", exact)).status).toBe(403);
    expect((await request("/leases/issue", { ...exact, agentId: "default" })).status).toBe(403);
  } finally { writeFileSync(file, sig); }
});

it("enforces Studio's text-only grant at a running gateway and checks revocation at the next call", async () => {
  const upstreamCalls: { url: string; headers: IncomingHttpHeaders; body: string }[] = [];
  const upstream = createServer(async (req, res) => {
    const pieces: Buffer[] = [];
    for await (const chunk of req) pieces.push(chunk);
    upstreamCalls.push({ url: req.url!, headers: req.headers, body: Buffer.concat(pieces).toString() });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model: exact.models, choices: [{ message: { role: "assistant", content: "local example" } }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
  try {
    const addr = upstream.address();
    if (typeof addr !== "object" || addr === null) throw Error("Loopback fixture did not start");
    const config = gatewayConfigSchema.parse({
      listen: { host: "127.0.0.1", port: 0 },
      redaction: { headerKeysDenylist: ["authorization"], jsonPathsDenylist: [], textRegexDenylist: [] },
      upstreams: { local: { baseUrl: `http://127.0.0.1:${addr.port}`, auth: { type: "none" }, allowLocalhost: true } },
      routes: ["/local", "/openai", "/anthropic", "/gemini"].map(prefix => ({
        prefix, upstream: "local", stripPrefix: true, openaiCompatible: ["/local", "/openai"].includes(prefix)
      }))
    });
    initGatewayConfig(workspace, config);
    gateway = await startGateway({ workspace, logger: { log() {}, error() {} } });
    const plain = { model: exact.models, messages: [{ role: "user", content: "Hello" }] };
    const serviceCases = [
      [exact.routes, plain],
      ["/openai/v1/chat/completions", plain],
      ["/anthropic/v1/messages", { ...plain, system: "Reply briefly", max_tokens: 50 }],
      [`/gemini/v1beta/models/${exact.models}:generateContent`, { contents: [{ parts: [{ text: "Hello" }] }] }]
    ] as const;
    const { textDestinations } = await fromContract("/leases/status") as {
      textDestinations: Array<{ prefix: string; origin: string; digest: string }>;
    };
    expect(textDestinations).toHaveLength(4);
    for (const [routes, prompt] of serviceCases) {
      const reviewed = textDestinations.find(d => routes.startsWith(d.prefix + "/"))!;
      // All protocols are intentionally remapped to this test server. The prefix is not the destination.
      expect(reviewed.origin).toBe(`http://127.0.0.1:${addr.port}`);
      expect(reviewed.digest).toMatch(/^[a-f0-9]{64}$/);
      const profile = { ...exact, scopes: "gateway:text", routes, rpm: 15, destinationSha256: reviewed.digest };
      const { lease, leaseId } = await fromContract("/agents/default/lease", profile);
      const send = async (body: unknown, path = routes as string, method = "POST", mime = "application/json") => {
        const reply = await fetch(`http://127.0.0.1:${gateway!.port}${path}`, { method,
          headers: { "x-amc-agent-id": "default", "x-amc-lease": lease, "content-type": mime, "x-unreviewed-option": "ignored" },
          body: typeof body === "string" ? body : JSON.stringify(body) });
        await reply.text();
        return reply.status;
      };
      const prior = upstreamCalls.length;
      const context = { workspace, token: lease, requestMethod: "POST", routePath: routes, model: exact.models };
      for (const requiredScope of [undefined, "gateway:llm", "toolhub:execute", "bridge:report", "gateway:text"] as const) {
        expect(verifyLeaseToken({ ...context, requiredScope }).ok).toBe(false);
      }
      expect(await send({ ...prompt, temperature: 1 })).toBe(403);
      expect(await send({ ...prompt, stream: true })).toBe(403);
      expect(await send({ ...prompt, generationConfig: { topP: 1 } })).toBe(403);
      expect(await send({ ...prompt, tools: [{ name: "example" }] })).toBe(403);
      expect(await send({ ...prompt, model: "another" })).toBe(403);
      expect(await send(prompt, routes, "PUT")).toBe(403);
      expect(await send(prompt, routes, "POST", "application/octet-stream")).toBe(403);
      expect(await send(prompt, routes + "?extra=1")).toBe(403);
      if (routes === exact.routes) {
        expect(await send(prompt, "/openai/v1/chat/completions")).toBe(403);
        expect(await send({ ...prompt, messages: [{ role: "user", content: [{ type: "file", url: "local" }] }] })).toBe(403);
        expect(await send('{"model":"first",' + JSON.stringify(prompt).slice(1))).toBe(403);
      }
      expect(upstreamCalls).toHaveLength(prior);
      expect(await send(prompt)).toBe(200);
      expect(upstreamCalls).toHaveLength(prior + 1);
      const received = upstreamCalls[prior]!;
      expect(JSON.parse(received.body)).toEqual(prompt);
      expect(received.headers["x-amc-lease"]).toBeUndefined();
      expect(received.headers["x-unreviewed-option"]).toBeUndefined();
      if (routes.startsWith("/anthropic")) expect(received.headers["anthropic-version"]).toBeTruthy();
      await fromContract("/leases/revoke", { leaseId });
      expect([401, 403]).toContain(await send(prompt));
      expect(upstreamCalls).toHaveLength(prior + 1);
      if (routes.startsWith("/gemini/")) {
        const second = await fromContract("/agents/default/lease", profile);
        await gateway.close();
        gateway = undefined;
        const earlier = structuredClone(config);
        config.upstreams.local!.baseUrl += "/replaced";
        initGatewayConfig(workspace, config);
        expect((await request("/agents/default/lease", profile)).status).toBe(409);
        // Simulate a stale preliminary read. The signature covers only the newly published pair.
        const previousRead = vi.spyOn(gatewaySettings, "loadGatewayConfig").mockReturnValueOnce(earlier);
        try { gateway = await startGateway({ workspace, logger: { log() {}, error() {} } }); }
        finally { previousRead.mockRestore(); }
        const changed = await fetch(`http://127.0.0.1:${gateway.port}${routes}`, { method: "POST",
          headers: { "x-amc-agent-id": "default", "x-amc-lease": second.lease, "content-type": "application/json" },
          body: JSON.stringify(prompt) });
        expect(changed.status).toBe(403);
        expect(upstreamCalls).toHaveLength(prior + 1);
        await fromContract("/leases/revoke", { leaseId: second.leaseId });
      }
    }
  } finally {
    try { await gateway?.close(); }
    finally { await new Promise<void>(resolve => upstream.close(() => resolve())); }
  }
}, 60_000);

it("keeps an existing AMC token out of a new lease and the audit log", async () => {
  const { lease, leaseId } = await fromContract("/agents/default/lease", exact);
  try {
    for (const fields of [{ models: "sample," + lease }, { routes: "/local,/" + lease }, { models: "sample-" + lease }]) {
      const reply = await request("/agents/default/lease", { ttl: "5m", scopes: "gateway:llm", ...fields });
      expect(reply.status).toBe(400);
      expect((await reply.text()).includes(lease)).toBe(false);
    }
    const ledger = openLedger(workspace);
    try { expect(ledger.getAllEvents().some(event => JSON.stringify(event).includes(lease))).toBe(false); }
    finally { ledger.close(); }
  } finally { await fromContract("/leases/revoke", { leaseId }); }
});

it("directs a CLI text grant to owner review before signing", () => {
  const result = spawnSync(process.execPath, [join(process.cwd(), "dist/cli.js"), "lease", "issue",
    "--agent", "default", "--scopes", "gateway:text", "--models", exact.models, "--routes", exact.routes],
    { cwd: workspace, encoding: "utf8", env: { HOME: join(root, "home"), PATH: process.env.PATH,
      AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE, AMC_CONTROL_CHECKPOINT_DIR: join(root, "checkpoints") } });
  expect(result.status).toBe(1);
  expect(result.stdout + result.stderr).toMatch(/Studio.+Workspace settings.+Leases/);
  expect(result.stdout).not.toMatch(/eyJ[A-Za-z0-9_-]{120,}/);
}, 30_000);



it("checks permissions, exact models and routes in the published text grant request schema", async () => {
  for (const path of ["/agents/default/lease", "/leases/issue"]) {
    const input = { ...exact, scopes: "gateway:text", destinationSha256: "d".repeat(64), ...(path === "/leases/issue" ? { agentId: "default" } : {}) };
    const op = spec.paths[path.replace("/default/", "/{agentId}/")]!.post as { requestBody: { content: Record<string, { schema: object }> } };
    const schema = op.requestBody.content["application/json"]!.schema;
    const check = new Ajv2020({ strict: false, validateFormats: false }).compile(schema);
    expect(check(input)).toBe(true);
    for (const fields of [{ models: "*" }, { models: "one,two" }, { routes: "/local" }, { routes: "/other/v1/chat/completions" },
      { routes: "/local/v1/chat/completions,/openai/v1/chat/completions" }, { scopes: "gateway:text,toolhub:intent", destinationSha256: undefined },
      { scopes: "gateway:llm,gateway:text", destinationSha256: undefined }]) {
      const broken = { ...input, ...fields };
      expect(check(broken), JSON.stringify(fields)).toBe(false);
      expect((await request(path, broken)).status).toBe(400);
    }
    const scoped = { ...exact, ...(path === "/leases/issue" ? { agentId: "default" } : {}) };
    for (const scopes of ["gateway:inference", "bridge:report", "gateway:inference,bridge:report", "bridge:report, gateway:inference"]) {
      expect(check({ ...scoped, scopes }), scopes).toBe(true);
    }
    for (const scopes of ["gateway:inference,toolhub:execute", "gateway:llm,bridge:report", "gateway:inference, gateway:inference",
      "gateway:llm,gateway:llm", "gateway:llm,toolhub:execute, gateway:llm ",
      "workflow:trigger", "not-a-permission", "gateway:inference,"]) {
      const broken = { ...scoped, scopes };
      expect(check(broken), scopes).toBe(false);
      expect((await request(path, broken)).status).toBe(400);
    }
    const gemini = { ...scoped, routes: "/gemini/v1beta/models/other:generateContent" };
    expect((await request(path, gemini)).status).toBe(400);
    expect(JSON.stringify(schema)).toContain("same model ID");
    for (const absent of ["routes", "models", "destinationSha256"]) {
      const broken = Object.fromEntries(Object.entries(input).filter(([key]) => key !== absent));
      expect(check(broken), absent).toBe(false);
      expect((await request(path, broken)).status).toBe(400);
    }
  }
});

it("blocks grants when the user file exists without its signature", async () => {
  const file = usersConfigSigPath(workspace);
  renameSync(file, file + ".held");
  try {
    expect((await request("/agents/default/lease", exact)).status).toBe(403);
    expect((await request("/leases/issue", { ...exact, agentId: "default" })).status).toBe(403);
  } finally { renameSync(file + ".held", file); }
});

it("exposes free packs for all seven stations and distinguishes answers from practice through the Studio API", async () => {
  const list = spec.paths["/industry-packs/list"]?.get as { parameters: { name: string; schema: { enum: string[] } }[] };
  expect(list).toBeDefined();
  const stations = list.parameters.find(param => param.name === "station")!.schema.enum;
  expect(stations).toEqual(["education", "environment", "health", "wealth", "technology", "mobility", "governance"]);
  const catalog = await fromContract("/industry-packs/list");
  const packed = new Set<string>();
  for (const station of stations) {
    const result = await fromContract("/industry-packs/list?station=" + station);
    expect(result.packs.length).toBeGreaterThan(0);
    for (const item of result.packs) {
      expect(item).toMatchObject({ domain: station, locked: false, claim: { statusDimensions: { result: "not_evaluated" } } });
      packed.add(item.packId);
    }
  }
  expect(packed.size).toBe(catalog.packs.length);
  expect((await fromContract("/industry-packs/access")).entitlement.source).toBe("free");
  for (const body of [undefined, {}]) expect(await fromContract("/industry-packs/checkout", body)).toMatchObject({ checkoutUrl: null });
  const path = "/industry-packs/weave-to-wear", template = "/industry-packs/{packId}";
  const view = await fromContract(path, undefined, template);
  expect(view.pack.id).toBe("weave-to-wear");
  const unanswered = await fromContract(path + "/score", { responses: {} }, template + "/score");
  expect(unanswered).toMatchObject({ percentage: null, eligibleLevel: null });
  const answers = Object.fromEntries(view.pack.questions.map((question: { id: string }) => [question.id, 5]));
  const scored = await fromContract(path + "/score", { responses: answers }, template + "/score");
  expect(scored).toMatchObject({ claimKind: "self_reported", eligibleLevel: 1 });
  const practice = await fromContract(path + "/test", { agentId: "default", executedAttempts: 1 }, template + "/test");
  expect(practice).toMatchObject({ status: "not_evaluated", regulatedEligible: false, executedQuestionIds: [] });
  expect(spec.paths["/industry-packs/activate"]?.post).toMatchObject({ deprecated: true, "x-amc-roles": ["OWNER"] });
  expect(spec.paths["/industry-packs/license/verify"]?.post).toMatchObject({ deprecated: true });
  expect(spec.paths[template + "/test"]?.post).toMatchObject({ "x-amc-roles": ["OPERATOR", "OWNER"] });
  expect((await request("/industry-packs/activate", { licenseKey: "fixture", expiresAt: "tomorrow" })).status).toBe(400);
  expect((await request("/industry-packs/license/verify", { licenseKey: "fixture" })).status).toBe(422);
}, 60_000);

it("checks each protected Bridge operation before accepting a model call or self-report", async () => {
  const { lease, leaseId } = await fromContract("/agents/default/lease", {
    ttl: "5m", scopes: "toolhub:intent", routes: "/", models: "*"
  });
  const paths = Object.keys(spec.paths).filter(k => k.startsWith("/bridge/") && !["/bridge/health", "/bridge/lease/verify"].includes(k));
  expect(paths.length).toBeGreaterThanOrEqual(19);
  try {
    for (const path of paths) {
      expect(spec.paths[path]?.post, path).toMatchObject({ security: [{ leaseToken: [] }] });
      for (const value of [null, lease]) {
        const response = await fetch(server.url + path.replace("{model}", exact.models), {
          method: "POST", headers: {
            "content-type": "application/json", "x-amc-hook-provider": "claude-code", ...(value ? { "x-amc-lease": value } : {})
          }, body: JSON.stringify({ model: exact.models, messages: [] })
        });
        await response.arrayBuffer();
        if (value === null) expect(response.status, path).toBe(401);
        else expect([401, 403], path).toContain(response.status);
      }
    }
  } finally { await fromContract("/leases/revoke", { leaseId }); }
}, 30_000);

it.each(["*", exact.models])("verifies only the lease in the Bridge request and protects private inputs for %s", async (models) => {
  const { lease, leaseId } = await fromContract("/agents/default/lease", { ...exact, scopes: "gateway:llm", models });
  try {
    const verify = async (body: string) => {
      const reply = await fetch(server.url + "/bridge/lease/verify", { method: "POST",
        headers: { "content-type": "application/json", "x-amc-lease": lease }, body });
      const result = await reply.text();
      expect(result.includes(lease)).toBe(false);
      return { status: reply.status, body: JSON.parse(result) };
    };
    expect(await verify(JSON.stringify({ token: lease }))).toMatchObject({ status: 200, body: { valid: true, payload: { leaseId } } });
    expect(await verify(JSON.stringify({ token: "unavailable" }))).toMatchObject({ status: 401, body: { valid: false } });
    expect((await verify(`{"token":"a","token":"${lease}"}`)).status).toBe(400);
    const malformed = await verify(`{"token": "${lease}" ${lease}}`);
    expect(malformed.status).toBe(400);
    expect(malformed.body).toEqual({ error: "invalid lease request" });
  } finally { await fromContract("/leases/revoke", { leaseId }); }
  const revoked = await fetch(server.url + "/bridge/lease/verify", { method: "POST", body: JSON.stringify({ token: lease }) });
  expect(revoked.status).toBe(401);
  expect(await revoked.json()).toEqual({ ok: false, valid: false, error: "invalid lease" });
}, 30_000);
