import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gatewayConfigSchema, initGatewayConfig } from "../src/gateway/config.js";
import { startGateway } from "../src/gateway/server.js";
import { agentRulesPath, type AgentRules } from "../src/governor/agentRules.js";
import { saveAgentRules } from "../src/governor/agentRulesSave.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { recordPathIdentity } from "../src/session/ledgerHeadAnchor.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initWorkspace } from "../src/workspace.js";

/** The stricter rules of one agent at AMC's gateway: its questions to an AI company, and what else goes through the proxy. */
let dir: string, service: Server, received: string[];
const portOf = (server: Server): Promise<number> => new Promise((done) => { server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)); });
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-agent-gateway-")));
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  received = [];
  service = createServer((incoming, response) => { received.push(incoming.url ?? ""); incoming.resume(); incoming.on("end", () => response.writeHead(200, { "content-type": "application/json" }).end("{}")); });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await new Promise((done) => { service.close(done); });
  rmSync(dir, { recursive: true, force: true });
});

const save = (wish: Partial<Pick<AgentRules, "actions" | "dailyLimits" | "folder">>): Promise<string> =>
  saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, wish: { agentId: "default", actions: {}, dailyLimits: {}, folder: null, ...wish }, expected: null });

/** One question to the AI company, one plain request through the proxy and one tunnel, as the agent sends them. */
async function threeWays(): Promise<{ readonly question: { status: number; body: string }; readonly proxy: { status: number; body: string }; readonly tunnel: { status: number; body: string } }> {
  const port = await portOf(service), free = createServer(), proxyPort = await portOf(free);
  await new Promise((done) => { free.close(done); });
  initGatewayConfig(dir, gatewayConfigSchema.parse({
    listen: { host: "127.0.0.1", port: 0 }, redaction: { headerKeysDenylist: ["authorization"], jsonPathsDenylist: [], textRegexDenylist: [] },
    upstreams: { plain: { baseUrl: `http://127.0.0.1:${port}`, auth: { type: "none" }, allowLocalhost: true } },
    routes: [{ prefix: "/plain", upstream: "plain", stripPrefix: true, openaiCompatible: false }],
    proxy: { enabled: true, port: proxyPort, denyByDefault: true, allowlistHosts: ["127.0.0.1"] },
  }));
  const gateway = await startGateway({ workspace: dir, logger: { log: () => undefined, error: () => undefined } });
  const lease = issueLeaseForCli({ workspace: dir, agentId: "default", ttl: "60m", scopes: "gateway:llm,proxy:connect", routes: "/plain", models: "*", rpm: 1000, tpm: 1_000_000, maxCostUsdPerDay: null }).token;
  const send = (to: number, method: string, path: string, body = ""): Promise<{ status: number; body: string }> => new Promise((done, fail) => {
    const sent = request({ host: "127.0.0.1", port: to, method, path, agent: false, headers: { "content-type": "application/json", "x-amc-agent-id": "default", "x-amc-lease": lease } }, (response) => {
      let text = "";
      response.on("data", (chunk: Buffer) => { text += chunk.toString("utf8"); });
      response.on("end", () => done({ status: response.statusCode ?? 0, body: text }));
    });
    sent.on("connect", (response, socket, head) => {
      const status = response.statusCode ?? 0;
      if (status === 200) { socket.destroy(); done({ status, body: "" }); return; }
      let body = head.toString("utf8");
      socket.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
      socket.on("end", () => done({ status, body }));
      socket.on("error", fail);
    });
    sent.on("error", fail);
    sent.end(body);
  });
  try {
    return { question: await send(gateway.port, "POST", "/plain/v1/chat/completions", JSON.stringify({ model: "gpt-4o" })),
      proxy: await send(proxyPort, "GET", `http://127.0.0.1:${port}/letters`), tunnel: await send(proxyPort, "CONNECT", `127.0.0.1:${port}`) };
  } finally { await gateway.close(); }
}
const refusals = (): Record<string, unknown>[] => {
  const ledger = openLedger(dir, { readonly: true });
  try { return ledger.getAllEvents().map((event) => JSON.parse(event.meta_json) as Record<string, unknown>).filter((meta) => meta.auditType === "AGENT_RULES_REFUSED"); } finally { ledger.close(); }
};

it("an agent whose rules are about something else goes through as before", async () => {
  await save({ actions: { WRITE_LOW: "NEVER" }, dailyLimits: { WRITE_HIGH: 1 } });
  expect(await threeWays()).toMatchObject({ question: { status: 200 }, proxy: { status: 200 }, tunnel: { status: 200 } });
  expect(received).toEqual(["/v1/chat/completions", "/letters"]);
  expect(refusals()).toEqual([]);
}, 60_000);

it.each([
  ["never", { actions: { NETWORK_EXTERNAL: "NEVER" } }, "The rules of this agent say never to this kind of action (NETWORK_EXTERNAL)."],
  ["asks first", { actions: { NETWORK_EXTERNAL: "ASK_FIRST" } }, "The rules of this agent ask a person before it uses the network. AMC cannot ask one in its proxy, so nothing passes there."],
  ["a number a day", { dailyLimits: { NETWORK_EXTERNAL: 3 } }, "The rules of this agent allow only some uses of the network a day. AMC cannot count them in its proxy, so nothing passes there."],
] as const)("%s for the network closes the proxy for this agent, and its questions to an AI company go on", async (_what, wish, reason) => {
  await save(wish);
  expect(await threeWays()).toEqual({ question: { status: 200, body: "{}" }, proxy: { status: 403, body: reason }, tunnel: { status: 403, body: reason } });
  expect(received, "nothing else left").toEqual(["/v1/chat/completions"]);
  expect(refusals()).toEqual([1, 2].map(() => expect.objectContaining({ agentId: "default", severity: "HIGH", proxyMode: true, reason })));
}, 60_000);

it("a list that AMC cannot check stops the questions to an AI company too", async () => {
  await save({});
  appendFileSync(agentRulesPath(dir, "default"), "# changed\n");
  const reason = "Nothing runs for this agent. AMC could not check the rules of this agent: the file was changed after an owner signed it. An owner has to save them again.";
  expect(await threeWays()).toEqual({ question: { status: 403, body: JSON.stringify({ error: reason }) }, proxy: { status: 403, body: reason }, tunnel: { status: 403, body: reason } });
  expect(received).toEqual([]);
  expect(refusals()).toHaveLength(3);
}, 60_000);

it("an incomplete store gives the same terminal recovery step on all three paths", async () => {
  await save({});
  expect(recordPathIdentity(dir, "1".repeat(64))).toBe(true);
  const answers = await threeWays();
  for (const response of Object.values(answers)) {
    expect(response.status).toBe(403);
    expect(response.body).toContain("amc session accept-head --reason");
    expect(response.body).toContain("vault passphrase or an owner sign-in");
  }
  expect(received).toEqual([]);
}, 60_000);
