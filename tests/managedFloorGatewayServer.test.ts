/**
 * HP-22 phase 2: the gateway's call site for the organisation floor's `models.allow`. A request the floor refuses is
 * answered 403 with an audit row and never reaches the upstream; an allowed one is forwarded; a refused floor refuses.
 * In-process gateway and a loopback upstream; the folder path and owner test are replaced (tests/helpers/managedLayer.ts).
 */
import { createServer, request as httpRequest, type Server } from "node:http";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { gatewayConfigSchema, initGatewayConfig } from "../src/gateway/config.js";
import { startGateway } from "../src/gateway/server.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initWorkspace } from "../src/workspace.js";
import { installLayer, layer, removeLayer } from "./helpers/managedLayer.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  removeLayer();
  while (servers.length > 0) await new Promise<void>((done) => servers.pop()!.close(() => done()));
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

async function setup(proxy?: { port: number; allowlistHosts: string[] }) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-gateway-")));
  roots.push(workspace);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const received: string[] = [];
  const headers: Record<string, unknown>[] = [];
  const upstream = createServer((req, res) => {
    headers.push(req.headers);
    let body = "";
    req.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
    req.on("end", () => { received.push(`${req.url} ${body}`); res.writeHead(200, { "content-type": "application/json" }).end("{}"); });
  });
  servers.push(upstream);
  const port = await new Promise<number>((done) => upstream.listen(0, "127.0.0.1", () => done((upstream.address() as { port: number }).port)));
  initGatewayConfig(workspace, gatewayConfigSchema.parse({
    listen: { host: "127.0.0.1", port: 0 },
    redaction: { headerKeysDenylist: ["authorization"], jsonPathsDenylist: [], textRegexDenylist: [] },
    upstreams: { plain: { baseUrl: `http://127.0.0.1:${port}`, auth: { type: "none" }, allowLocalhost: true } },
    routes: [{ prefix: "/plain", upstream: "plain", stripPrefix: true, openaiCompatible: false }],
    ...(proxy === undefined ? {} : { proxy: { enabled: true, denyByDefault: true, ...proxy } })
  }));
  const errors: string[] = [];
  const gateway = await startGateway({ workspace, logger: { log: () => undefined, error: (message) => errors.push(String(message)) } });
  const lease = issueLeaseForCli({ workspace, agentId: "default", ttl: "60m", scopes: "gateway:llm,proxy:connect", routes: "/plain",
    models: "*", rpm: 1000, tpm: 1_000_000, maxCostUsdPerDay: null }).token;
  return { workspace, gateway, lease, received, headers, errors, origin: `http://127.0.0.1:${port}` };
}

function post(port: number, path: string, lease: string, body: string, extra: Record<string, string> = {}, method = "POST"): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    // A fresh socket each time: a CONNECT on a kept-alive socket the previous request used is not what is tested here.
    const req = httpRequest({ host: "127.0.0.1", port, path, method, agent: false,
      headers: { "content-type": "application/json", "x-amc-agent-id": "default", "x-amc-lease": lease, ...extra } }, (res) => {
      let text = "";
      res.on("data", (chunk: Buffer) => { text += chunk.toString("utf8"); });
      res.on("end", () => resolvePromise({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("connect", (res, socket) => { resolvePromise({ status: res.statusCode ?? 0, body: "" }); socket.destroy(); });
    req.on("error", rejectPromise);
    req.end(body);
  });
}

function auditRows(workspace: string): Record<string, unknown>[] {
  const ledger = openLedger(workspace);
  try {
    return ledger.getAllEvents().map(event => JSON.parse(event.meta_json ?? "{}") as Record<string, unknown>).filter(meta => meta.auditType === "MANAGED_MODEL_REFUSED");
  } finally {
    ledger.close();
  }
}

describe("gateway forwarding under models.allow", () => {
  test("a disallowed model is answered 403 with an audit row and never sent; an allowed one is forwarded", async () => {
    // MUTATION: delete the managedGatewayModelRefusal call in src/gateway/server.ts and the disallowed request is sent.
    const { workspace, gateway, lease, received, origin } = await setup();
    installLayer({ models: { allow: [{ provider: "plain", origins: [origin], models: ["gpt-4o"] }] } });
    try {
      const refused = await post(gateway.port, "/plain/v1/chat/completions", lease, JSON.stringify({ model: "gpt-3.5-turbo" }));
      expect(refused.status).toBe(403);
      expect(JSON.parse(refused.body)).toEqual({ error: `managed-floor: models.allow does not list plain/gpt-3.5-turbo at ${origin} (acme-eng #7)` });
      expect(received).toEqual([]);
      const allowed = await post(gateway.port, "/plain/v1/chat/completions", lease, JSON.stringify({ model: "gpt-4o" }));
      expect(allowed.status).toBe(200);
      expect(received).toEqual(['/v1/chat/completions {"model":"gpt-4o"}']);
      const header = await post(gateway.port, "/plain/v1/chat/completions", lease, JSON.stringify({ model: "gpt-4o" }), { "x-model": "gpt-3.5-turbo" });
      expect(header.status).toBe(403);
      expect(received).toHaveLength(1);
    } finally {
      await gateway.close();
    }
    expect(auditRows(workspace)).toEqual([expect.objectContaining({ severity: "HIGH", providerId: "plain", agentId: "default" }), expect.objectContaining({ providerId: "plain" })]);
  });

  test("a refused floor refuses every forwarded request", async () => {
    const { gateway, lease, received, errors } = await setup();
    installLayer({});
    const roots = join(layer.dir!, "managed-roots.json");
    const trustedRoots = readFileSync(roots);
    rmSync(roots);
    try {
      const refused = await post(gateway.port, "/plain/v1/chat/completions", lease, JSON.stringify({ model: "gpt-4o" }));
      expect(refused.status).toBe(403);
      // The storage admission guard sees the refused floor before model selection can audit it.
      expect(JSON.parse(refused.body)).toMatchObject({ code: "AMC_RESIDENCY_EGRESS_BLOCKED",
        error: expect.stringMatching(/managed_floor_refused.*managed-floor: the organisation floor installed on this machine cannot be used/) });
      expect(received).toEqual([]);
      expect(errors).toContainEqual(expect.stringContaining("could not record request refusal"));
    } finally {
      writeFileSync(roots, trustedRoots); // Restore the floor before writing the session seal.
      await gateway.close();
    }
  });
});

describe("gateway forwarding under models.allow: endpoints, body keys, headers and the proxy (review M4)", () => {
  test("a fallback list, an uncovered endpoint and a router header are refused at the call site; hop-by-hop headers are dropped", async () => {
    const { gateway, lease, received, headers, origin } = await setup();
    installLayer({ models: { allow: [{ provider: "plain", origins: [origin], models: ["gpt-4o"] }] } });
    try {
      expect((await post(gateway.port, "/plain/v1/chat/completions", lease, JSON.stringify({ model: "gpt-4o", models: ["gpt-5"] }))).status).toBe(403);
      const batch = await post(gateway.port, "/plain/v1/batches", lease, JSON.stringify({ model: "gpt-4o" }));
      expect(JSON.parse(batch.body)).toEqual({ error: "managed-floor: models.allow is set (acme-eng #7), and this endpoint is not covered by the organisation's model list, so it is not sent" });
      expect((await post(gateway.port, "/plain/v1/chat/completions", lease, JSON.stringify({ model: "gpt-4o" }), { "x-portkey-config": "{}" })).status).toBe(403);
      // The client's own request path is held to plain form too, though the gateway's parser would resolve the dot segment.
      const dotted = await post(gateway.port, "/plain/v1/x/../chat/completions", lease, JSON.stringify({ model: "gpt-4o" }));
      expect(JSON.parse(dotted.body).error).toMatch(/is not in the plain form the organisation floor accepts/);
      expect(received).toEqual([]);
      expect((await post(gateway.port, "/plain/v1/chat/completions", lease, JSON.stringify({ model: "gpt-4o" }), { te: "trailers" })).status).toBe(200);
      expect(received).toEqual(['/v1/chat/completions {"model":"gpt-4o"}']);
      expect(headers[0]!.te).toBeUndefined();
    } finally {
      await gateway.close();
    }
  });

  test("the forward proxy and CONNECT refuse a model provider's host before any lookup, with an audit row", async () => {
    // MUTATION: drop the proxyFloorRefused call in onConnect and the tunnel request reaches the egress check instead.
    const free = createServer();
    const proxyPort = await new Promise<number>((done) => free.listen(0, "127.0.0.1", () => done((free.address() as { port: number }).port)));
    await new Promise<void>((done) => free.close(() => done()));
    const { workspace, gateway, lease, origin } = await setup({ port: proxyPort, allowlistHosts: ["api.openai.com"] });
    installLayer({ models: { allow: [{ provider: "plain", origins: [origin], models: ["gpt-4o"] }] } });
    try {
      expect((await post(proxyPort, "http://api.openai.com/v1/chat/completions", lease, "{}", {}, "GET")).status).toBe(403);
      expect((await post(proxyPort, "api.openai.com:443", lease, "", {}, "CONNECT")).status).toBe(403);
    } finally {
      await gateway.close();
    }
    const ledger = openLedger(workspace);
    try {
      const rows = ledger.getAllEvents().map(event => JSON.parse(event.meta_json ?? "{}") as Record<string, unknown>);
      expect(rows.filter(meta => meta.auditType === "MANAGED_MODEL_REFUSED").map(meta => meta.host)).toEqual(["api.openai.com", "api.openai.com"]);
      expect(rows.filter(meta => meta.auditType === "NETWORK_EGRESS_BLOCKED")).toEqual([]);
    } finally {
      ledger.close();
    }
  });
});
