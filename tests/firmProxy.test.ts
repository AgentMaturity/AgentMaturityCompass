/** The proxy of a firm: which names count, what a person reads, and what never goes out. */
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { endedBadly, failCard } from "../src/console/assets/chat/fails.js";
import { AMCNativeClient } from "../src/sdk/nativeAgentClient.js";
import { nodeTakesProxy } from "../src/net/companyNetwork.js";
import { chatProxyEnv, firmProxy, proxyProblem, studioProxyProblem, withFirmProxy } from "../src/studio/firmProxy.js";
import { createNativeTaskService } from "../src/studio/nativeTaskService.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

const text = (card: unknown): string => String(card);
const OPEN: Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  await Promise.all(OPEN.splice(0).map(server => { server.closeAllConnections(); return new Promise(done => server.close(done)); }));
});
const NAMES = ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS", "NODE_USE_ENV_PROXY", "AMC_PROXY_PORT"].flatMap(name => [name, name.toLowerCase()]);
const seen = (environment: NodeJS.ProcessEnv, ports: number[] = [], version = "22.23.1") => firmProxy(environment, ports, version);

test("the names of the shell count, the small letters first, and a program on this computer stays direct", () => {
  const { env, through, problem, words } = seen({ HTTPS_PROXY: "http://old.example.org:1", https_proxy: "http://ann:secret@proxy.example.org:8080", NO_PROXY: "intranet.example.org localhost" });
  expect(env).toEqual({ HTTPS_PROXY: "http://ann:secret@proxy.example.org:8080", https_proxy: "http://ann:secret@proxy.example.org:8080",
    HTTP_PROXY: "http://ann:secret@proxy.example.org:8080", http_proxy: "http://ann:secret@proxy.example.org:8080",
    NO_PROXY: "intranet.example.org,localhost,127.0.0.1,::1,[::1]", no_proxy: "intranet.example.org,localhost,127.0.0.1,::1,[::1]", NODE_USE_ENV_PROXY: "1" });
  expect([through, problem, words]).toEqual(["proxy.example.org:8080", null, "Requests to AI companies go through proxy.example.org:8080, except to the names in NO_PROXY."]);
  expect(seen({ HTTP_PROXY: "proxy.example.org:3128" })).toMatchObject({ through: "proxy.example.org:3128", env: { HTTPS_PROXY: "http://proxy.example.org:3128" } });
});

test("without a proxy nothing changes, and a certificate is named", () => {
  for (const environment of [{}, { HTTPS_PROXY: " " }, { HTTPS_PROXY: "http://proxy.example.org", NO_PROXY: "*" }])
    expect(seen(environment)).toEqual({ env: {}, through: null, problem: null, words: null });
  expect(seen({ NODE_EXTRA_CA_CERTS: "/firm.pem", NODE_TLS_REJECT_UNAUTHORIZED: "0" })).toEqual({ env: { NODE_EXTRA_CA_CERTS: "/firm.pem" }, through: null, problem: null,
    words: "AMC also trusts the certificates that this computer names. Your firm may be able to read what goes out." });
});

test("a proxy that AMC cannot use stops the question, and the words name no password", () => {
  for (const [address, version, words] of [
    ["socks5://ann:secret@proxy.example.org:1080", "22.23.1", "AMC cannot use this kind of proxy (SOCKS). Name an HTTP proxy."],
    ["http://", "22.23.1", "HTTPS_PROXY does not hold an address that AMC can read."],
    ["http://ann:secret@proxy.example.org:8080", "20.19.0", "The proxy of your company needs Node 22.21 or newer."]
  ] as const) {
    const proxy = seen({ HTTPS_PROXY: address }, [], version);
    expect(proxy).toMatchObject({ env: {}, through: null, problem: expect.stringMatching(/ Nothing was sent\.$/) });
    expect(proxy.words).toContain(words);
    expect(JSON.stringify(proxy)).not.toContain("secret");
  }
  expect(["20.19.0", "22.20.0", "22.21.0", "23.11.0", "24.0.0", "26.1.0"].map(nodeTakesProxy)).toEqual([false, false, true, false, true, true]);
});

test("AMC never asks its own gateway for other programs, and says so", () => {
  expect(seen({ HTTPS_PROXY: "http://127.0.0.1:3211" }, [3211])).toMatchObject({ env: {}, through: null, problem: null, words: expect.stringMatching(/^Your shell names AMC's own gateway/) });
  expect(seen({ HTTPS_PROXY: "http://127.0.0.1:3212" }, [3211]).through).toBe("127.0.0.1:3212");
  const root = mkdtempSync(join(tmpdir(), "firm-proxy-")), environment = { HTTPS_PROXY: "http://localhost:4555", AMC_PROXY_PORT: "4555", NODE_USE_ENV_PROXY: "1" };
  expect(withFirmProxy(root, environment).NODE_USE_ENV_PROXY).toBeUndefined();
  expect(withFirmProxy(root, { HTTPS_PROXY: "http://proxy.example.org" })).toMatchObject({ NODE_USE_ENV_PROXY: "1" });
});

test("Studio asks no company itself when it began without the proxy", () => {
  const root = mkdtempSync(join(tmpdir(), "firm-proxy-")), named = { HTTPS_PROXY: "http://ann:secret@proxy.example.org:8080" };
  const problem = studioProxyProblem(root, named, "anthropic");
  expect(problem).toMatch(/^AMC runs without the proxy proxy\.example\.org:8080 .* Nothing was sent\.$/);
  expect([studioProxyProblem(root, { ...named, NODE_USE_ENV_PROXY: "1" }, "anthropic"), studioProxyProblem(root, named, "ollama"), studioProxyProblem(root, {}, "anthropic")]).toEqual([null, null, null]);
});

test("only an AI that is asked over the internet meets the proxy", () => {
  const root = mkdtempSync(join(tmpdir(), "firm-proxy-")), named = { HTTPS_PROXY: "http://proxy.example.org" }, socks = { HTTPS_PROXY: "socks5://proxy.example.org" };
  for (const provider of ["ollama", "lmstudio", "vllm", "llamacpp", "stub", "ondevice"])
    expect([chatProxyEnv(root, named, provider), proxyProblem(root, socks, provider)]).toEqual([{}, null]);
  for (const provider of ["anthropic", "openai-responses", "chatgpt"]) {
    expect(chatProxyEnv(root, named, provider).HTTPS_PROXY).toBe("http://proxy.example.org");
    expect(proxyProblem(root, socks, provider)).toContain("Nothing was sent.");
  }
});

/** A proxy on this computer that notes who is asked for, and lets nothing through. */
async function standIn(): Promise<{ readonly port: number; readonly asked: string[] }> {
  const asked: string[] = [], server = createServer((_, response) => { asked.push("plain"); response.writeHead(502).end(); });
  server.on("connect", (request, socket) => { asked.push(`${request.url} ${request.headers["proxy-authorization"] ? "with a password" : ""}`); socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); });
  OPEN.push(server);
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  return { port: (server.address() as AddressInfo).port, asked };
}

test("a chat asks through the proxy, a program on this computer does not, and nothing goes around it", async () => {
  clearAgentMarkersForTest();
  const root = mkdtempSync(join(tmpdir(), "firm-proxy-")), workspace = join(root, "workspace"), proxy = await standIn();
  for (const name of NAMES) vi.stubEnv(name, undefined);
  for (const [name, value] of Object.entries({ HOME: root, AMC_HOME: root, AMC_CREDENTIALS_FILE: join(root, "credentials.yaml"), AMC_SESSION_STORE: "sqlite",
    AMC_TRUST_WORKSPACE: "1", AMC_VAULT_PASSPHRASE: randomUUID(), ANTHROPIC_API_KEY: randomUUID() })) vi.stubEnv(name, value);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", actionPolicy: false });
  // Whatever this test finds, no real company is asked: the name of a host outside this computer has no address here.
  const fence = join(root, "fence.mjs");
  writeFileSync(fence, `import dns from "node:dns"; const real = dns.lookup;
    dns.lookup = (host, options, done) => ["127.0.0.1", "localhost"].includes(host) ? real(host, options, done)
      : (typeof options === "function" ? options : done)(Object.assign(new Error("fenced"), { code: "ENOTFOUND" }));`);
  const start = AMCNativeClient.start.bind(AMCNativeClient);
  vi.spyOn(AMCNativeClient, "start").mockImplementation(options => start(Object.assign(options, { command: [process.execPath, "--import", fence, resolve("dist/cli.js")] })));
  const actor = { principalId: "session:LOCAL_USER:owner", agentId: "default", demo: false };
  const ask = async (environment: NodeJS.ProcessEnv, provider: "anthropic" | "vllm") => {
    const service = createNativeTaskService({ workspace, environment: { ...process.env, ...environment } });
    try {
      const { proxy: said } = await service.configuration(actor);
      const { taskId } = await service.start(actor, { provider, model: "made-up", tools: "none", prompt: "Hello", agentId: "default", clientRequestId: randomUUID() });
      const read = () => service.poll(actor, taskId).task;
      await vi.waitFor(() => expect(["idle", "failed", "released"]).toContain(read().state), { timeout: 40_000, interval: 150 });
      return { said, task: read() };
    } finally { await service.close(); }
  };
  const HTTPS_PROXY = `http://ann:secret-word@127.0.0.1:${proxy.port}`;
  const { said, task } = await ask({ HTTPS_PROXY }, "anthropic");
  expect(said).toEqual({ through: `127.0.0.1:${proxy.port}`, words: `Requests to AI companies go through 127.0.0.1:${proxy.port}.` });
  expect(new Set(proxy.asked)).toEqual(new Set(["api.anthropic.com:443 with a password"]));
  expect(task).toMatchObject({ state: "failed", failure: { code: "NO_CONTACT" } });
  expect(JSON.stringify(task)).not.toContain("secret-word");

  proxy.asked.length = 0;
  await ask({ HTTPS_PROXY }, "vllm").catch(() => undefined); // no vLLM is needed: only the way of the question counts
  expect(proxy.asked).toEqual([]);

  const { task: refused } = await ask({ HTTPS_PROXY: "socks5://ann:secret-word@127.0.0.1:1080" }, "anthropic");
  expect(refused).toMatchObject({ state: "failed", sessionId: null, error: "AMC cannot use this kind of proxy (SOCKS). Name an HTTP proxy. Nothing was sent." });
  expect(endedBadly(refused)).toBe("proxy");
  const ai = { provider: "anthropic", model: "made-up" }, card = (fail: object) => text(failCard({ ai, ...fail } as Parameters<typeof failCard>[0]));
  expect(card({ kind: "proxy", why: refused.error })).toContain("AMC cannot use this kind of proxy (SOCKS).");
  expect(card({ kind: "away", through: "proxy.example.org" })).toContain("AMC asks through the proxy proxy.example.org.");
  expect(card({ kind: "away", through: "proxy.example.org", next: { name: "Ollama", online: false, sentence: "It gets your messages." } })).toMatch(/It gets your messages\..*AMC asked Anthropic through the proxy proxy\.example\.org\./su);
  expect(card({ kind: "away" })).toContain("Check the internet connection of this computer.");
}, 180_000);
