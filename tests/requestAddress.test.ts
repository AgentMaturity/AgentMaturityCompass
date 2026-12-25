/// <reference types="node" />
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, ServerResponse } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { initBenchRegistry, serveBenchRegistry } from "../src/bench/benchRegistryServer.js";
import { startBridgeServer } from "../src/bridge/bridgeServer.js";
import { serveDashboard } from "../src/dashboard/serve.js";
import { startDemoUpstream } from "../src/demo/demoRun.js";
import { startFakeOpenAiServer } from "../src/e2e/smokeSteps.js";
import { gatewayConfigSchema, initGatewayConfig } from "../src/gateway/config.js";
import { startGateway } from "../src/gateway/server.js";
import { oneTimeReturn } from "../src/identity/oneTimeReturn.js";
import { notaryInitCli } from "../src/notary/notaryCli.js";
import { loadNotaryConfig, saveNotaryConfig } from "../src/notary/notaryConfigStore.js";
import { startNotaryServer } from "../src/notary/notaryServer.js";
import { startMetricsServer } from "../src/ops/metrics/metricsServer.js";
import { FileSystemPackRegistryStorage, PackRegistryServer } from "../src/packs/packRegistry.js";
import { initPluginRegistry, servePluginRegistry } from "../src/plugins/pluginRegistry.js";
import { startShellEgressProxy } from "../src/sandbox/egress/shellEgressProxy.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { requestUrl } from "../src/utils/controlHttpResponses.js";
import { initWorkspace } from "../src/workspace.js";
import { createWorkspaceRecord, initHostDb } from "../src/workspaces/hostDb.js";
import { hostWorkspaceDir } from "../src/workspaces/workspacePaths.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";

vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
const closers: Array<() => unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const close of closers.splice(0).reverse()) await close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "amc-request-address-"));
  roots.push(path);
  return path;
}
function workspace(): string {
  const path = folder();
  initWorkspace({ workspacePath: path, trustBoundaryMode: "isolated" });
  return path;
}
async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await new Promise<number>((done) => probe.listen(0, "127.0.0.1", () => done((probe.address() as { port: number }).port)));
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
}
const portOf = (url: string): number => Number(new URL(url).port);

type Sent = { host?: string; headers?: readonly string[]; address?: string };
/** The status of the answer to one request line, sent exactly as it is written. Null: no answer, or one that does not end. */
function ask(port: number, line: string, sent: Sent = {}): Promise<number | null> {
  return new Promise((resolve) => {
    let text = "";
    const head = [line, `Host: ${sent.host ?? `127.0.0.1:${port}`}`, "Connection: close", ...(sent.headers ?? [])];
    const socket = connect(port, sent.address ?? "127.0.0.1", () => socket.write(`${head.join("\r\n")}\r\n\r\n`));
    socket.setTimeout(3_000, () => { text = ""; socket.destroy(); });
    socket.on("data", (chunk: Buffer) => { text += chunk.toString("utf8"); });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => resolve(text === "" ? null : Number(text.split(" ")[1])));
  });
}

const UNREADABLE = ["GET // HTTP/1.1", "GET //[ HTTP/1.1", "GET http://[ HTTP/1.1"];
async function unreadable(port: number, sent: Sent = {}): Promise<Array<number | null>> {
  const statuses: Array<number | null> = [];
  for (const line of UNREADABLE) statuses.push(await ask(port, line, sent));
  return statuses;
}

async function studio(host = "127.0.0.1"): Promise<number> {
  const api = await startStudioApiServer({ workspace: workspace(), host, port: 0, token: "request-address-admin" });
  closers.push(() => api.close());
  return api.port;
}
async function router(): Promise<number> {
  const hostDir = folder();
  initHostDb(hostDir);
  createWorkspaceRecord({ hostDir, workspaceId: "demo", name: "Demo" });
  initWorkspace({ workspacePath: hostWorkspaceDir(hostDir, "demo"), trustBoundaryMode: "isolated" });
  const started = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: 0, defaultWorkspaceId: "demo" });
  closers.push(() => started.close());
  return started.port;
}
async function notary(): Promise<number> {
  vi.stubEnv("AMC_NOTARY_PASSPHRASE", "request-address-notary");
  vi.stubEnv("AMC_NOTARY_AUTH_SECRET", "request-address-secret");
  const notaryDir = folder();
  await notaryInitCli({ notaryDir });
  const config = loadNotaryConfig(notaryDir);
  saveNotaryConfig(notaryDir, { ...config, notary: { ...config.notary, bindHost: "127.0.0.1", port: await freePort() } });
  const started = await startNotaryServer({ notaryDir });
  closers.push(() => started.close());
  return portOf(started.url);
}
async function gateway(): Promise<{ port: number; proxyPort: number }> {
  const path = workspace(), proxyPort = await freePort();
  initGatewayConfig(path, gatewayConfigSchema.parse({
    listen: { host: "127.0.0.1", port: 0 },
    redaction: { headerKeysDenylist: ["authorization"], jsonPathsDenylist: [], textRegexDenylist: [] },
    upstreams: { test: { baseUrl: "http://127.0.0.1:1", auth: { type: "none" }, allowLocalhost: true } },
    routes: [{ prefix: "/test", upstream: "test", stripPrefix: true, openaiCompatible: false }],
    proxy: { enabled: true, port: proxyPort, allowlistHosts: ["127.0.0.1"], denyByDefault: true }
  }));
  const started = await startGateway({ workspace: path, logger: { log: () => undefined, error: () => undefined } });
  closers.push(() => started.close());
  return { port: started.port, proxyPort };
}

type Running = Sent & { port: number; path: string; answers?: number };
/** Each server that reads the parts of an address, with a path that it knows. */
const readers: Record<string, () => Promise<Running>> = {
  "Studio": async () => ({ port: await studio(), path: "/healthz" }),
  "The host router": async () => ({ port: await router(), path: "/host/healthz" }),
  "The bridge": async () => {
    const started = await startBridgeServer({ workspace: workspace(), host: "127.0.0.1", port: 0, gatewayBaseUrl: "http://127.0.0.1:1" });
    closers.push(() => started.close());
    return { port: (started.server.address() as { port: number }).port, path: "/bridge/health" };
  },
  "The notary": async () => ({ port: await notary(), path: "/healthz" }),
  "The gateway": async () => ({ port: (await gateway()).port, path: "/__amc/health" }),
  "The gateway's proxy": async () => ({ port: (await gateway()).proxyPort, path: "http://127.0.0.1:1/", answers: 401 }),
  "The dashboard": async () => {
    const path = folder();
    mkdirSync(join(path, "out"));
    writeFileSync(join(path, "out", "index.html"), "<!doctype html>");
    const started = await serveDashboard({ workspace: path, port: 0, outDir: join(path, "out") });
    closers.push(() => started.close());
    return { port: started.port, path: "/" };
  },
  "The demo's stand-in for an AI": async () => {
    const started = await startDemoUpstream("127.0.0.1", await freePort());
    closers.push(() => started.close());
    return { port: portOf(started.baseUrl), path: "/v1/models" };
  },
  "The self-test's stand-in for an AI": async () => {
    const started = await startFakeOpenAiServer();
    closers.push(() => started.close());
    return { port: portOf(started.baseUrl), path: "/v1/models" };
  },
  "The proxy of a shell command": async () => {
    const started = await startShellEgressProxy({ workspace: workspace(), agentId: "default", allowHosts: [], record: () => undefined });
    closers.push(() => started.close());
    const known = `Proxy-Authorization: Basic ${Buffer.from(`amc:${started.token}`).toString("base64")}`;
    return { port: started.port!, path: "http://127.0.0.1:1/", headers: [known], answers: 403 };
  }
};

test.each(Object.keys(readers))("%s answers 400 to an address that it cannot read, and then the next request", async (name) => {
  const { port, path, answers, ...sent } = await readers[name]!();
  expect(await unreadable(port, sent)).toEqual([400, 400, 400]);
  expect(await ask(port, `GET ${path} HTTP/1.1`, sent)).toBe(answers ?? 200);
});

/** These compare the address as plain text with what they serve, so there is none that they cannot read. */
const comparers: Record<string, () => Promise<Running & { refuses: number }>> = {
  "The pack registry": async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const server = new PackRegistryServer(new FileSystemPackRegistryStorage(folder()), { port: 0 });
    const { port } = await server.start();
    closers.push(() => server.stop());
    return { port, path: "/", refuses: 403 };
  },
  "The plugin registry": async () => {
    const dir = folder();
    initPluginRegistry({ dir, registryName: "test" });
    const { port, close } = await servePluginRegistry({ dir, port: 0 });
    closers.push(close);
    return { port, path: "/index.json", refuses: 404 };
  },
  "The bench registry": async () => {
    const dir = folder();
    initBenchRegistry({ dir, registryName: "test" });
    const { port, close } = await serveBenchRegistry({ dir, port: 0 });
    closers.push(close);
    return { port, path: "/index.json", refuses: 404 };
  },
  "The metrics server": async () => {
    const { port, close } = await startMetricsServer({ workspace: workspace(), host: "127.0.0.1", port: 0 });
    closers.push(close);
    return { port, path: "/health", refuses: 404 };
  },
  "The page a sign-in returns to": async () => {
    const back = await oneTimeReturn({ host: "127.0.0.1", path: "/callback", done: "Done.", accept: (code) => code });
    closers.push(back.close);
    return { port: portOf(back.address), path: `/callback?code=a&state=${encodeURIComponent(back.state)}`, refuses: 400 };
  }
};

test.each(Object.keys(comparers))("%s refuses such an address too, and answers the next request", async (name) => {
  const { port, path, refuses } = await comparers[name]!();
  expect(await unreadable(port)).toEqual([refuses, refuses, refuses]);
  expect(await ask(port, `GET ${path} HTTP/1.1`)).toBe(200);
});

test("Studio reads the address before it looks at where the request comes from", async () => {
  const port = await studio();
  expect(await unreadable(port, { headers: [`Origin: http://127.0.0.1:${port}`] })).toEqual([400, 400, 400]);
  expect(await unreadable(port, { headers: ["Origin: https://elsewhere.invalid"] })).toEqual([400, 400, 400]);
  expect(await ask(port, "GET /healthz HTTP/1.1")).toBe(200);
});

test("the Host header does not change how an address is read", async () => {
  const strange = { host: "127.0.0.1:99999" }, admin = ["x-amc-admin-token: request-address-admin"];
  const port = await studio();
  expect(await ask(port, "GET /status HTTP/1.1", strange)).toBe(401);
  expect(await ask(port, "GET /api/v1/marketplace/search?q=a HTTP/1.1", { ...strange, headers: admin })).toBe(200);
  expect(await ask((await gateway()).port, "GET /__amc/health HTTP/1.1", strange)).toBe(200);
});

test("Studio answers on the IPv6 address of this computer", async () => {
  const port = await studio("::1"), sent = { address: "::1", host: `[::1]:${port}` };
  expect(await ask(port, "GET /healthz HTTP/1.1", sent)).toBe(200);
  expect(await unreadable(port, sent)).toEqual([400, 400, 400]);
});

test.each([["The host router", router, "/host/healthz"], ["The notary", notary, "/healthz"]] as const)(
  "%s ends only that connection when an answer that has begun fails", async (_name, start, path) => {
    const port = await start();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(ServerResponse.prototype, "end").mockImplementationOnce(function (this: ServerResponse) {
      this.flushHeaders();
      throw new Error("the disk is full");
    });
    expect(await ask(port, `GET ${path} HTTP/1.1`), "the start of the answer, then the end of the connection").toBe(200);
    expect(await ask(port, `GET ${path} HTTP/1.1`)).toBe(200);
  });

test("an address is read the same way for every server", async () => {
  const server = createServer((req, res) => {
    const url = requestUrl(req, res);
    if (url) res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify([url.pathname, url.search]));
  });
  closers.push(() => new Promise((done) => { server.close(done); server.closeAllConnections(); }));
  const port = await new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as { port: number }).port)));
  expect(await (await fetch(`http://127.0.0.1:${port}/a/b?c=d`)).json()).toEqual(["/a/b", "?c=d"]);
  expect(await ask(port, "OPTIONS * HTTP/1.1")).toBe(200);
  expect(await ask(port, "GET http://127.0.0.1/a HTTP/1.1")).toBe(200);
  expect(await unreadable(port)).toEqual([400, 400, 400]);
});
