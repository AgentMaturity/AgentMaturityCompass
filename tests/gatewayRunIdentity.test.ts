import { createServer, type Server } from "node:http";
import { expect, test, vi } from "vitest";
import { initUsersConfig } from "../src/auth/authApi.js";
import { handleCodexObserveHttp } from "../src/bridge/codexObserveHttp.js";
import { handleSessionHookHttp } from "../src/bridge/sessionObservations.js";
import { getPublicKeyHistory } from "../src/crypto/keys.js";
import { gatewayConfigSchema, initGatewayConfig } from "../src/gateway/config.js";
import { startGateway } from "../src/gateway/server.js";
import { issueSessionLease } from "../src/leases/delegatedLease.js";
import { issueLeaseToken, type IssueLeaseInput } from "../src/leases/leaseSigner.js";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { verifyReceipt } from "../src/receipts/receipt.js";
import { newWorkspace } from "./catalog/l0/workspaces.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local address");
  return `http://127.0.0.1:${address.port}`;
}

function fixture() {
  const workspace = newWorkspace("amc-request-identity-");
  pinWorkspaceMonitor(workspace);
  const { owner } = initUsersConfig({ workspace, username: "operator", password: "local-fixture-password" });
  const input: IssueLeaseInput = { workspace, agentId: "default", ttlMs: 600_000, scopes: ["gateway:llm", "hook:observe"],
    routeAllowlist: ["/test", "/hooks/session/v1", "/hooks/codex/v1"], modelAllowlist: ["*"], maxTokensPerMinute: 100_000,
    maxRequestsPerMinute: 10, maxCostUsdPerDay: null };
  const { token, payload } = issueSessionLease({ ...input, principalKey: `LOCAL_USER:${owner.userId}` });
  const identity = { schema: "amc.run-identity/v1", acting: { agentId: "default", runAs: "default", spiffeId: null },
    triggering: { kind: "human", identityProvider: "LOCAL_USER", subject: owner.userId }, triggeringBasis: "delegation-chain",
    credential: { type: "lease", version: 2, leaseId: payload.leaseId, carrier: "x-amc-lease", delegationChainDigest: payload.delegationChainDigest } };
  return { workspace, input, token, identity };
}

function read(workspace: string) {
  const ledger = openLedger(workspace, { readonly: true });
  try { return ledger.getAllEvents().map(event => ({ type: event.event_type, meta: JSON.parse(event.meta_json) })); }
  finally { ledger.close(); }
}

test("model receipts bind the verified principal on both sides of a request without trusting identifying headers", async () => {
  const { workspace, token, input, identity } = fixture();
  let calls = 0;
  const upstream = createServer((req, res) => {
    req.resume();
    calls++;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model: "fixture", choices: [], ...(calls !== 3 ? { usage: { total_tokens: 7 } } : {}) }));
  });
  const baseUrl = await listen(upstream);
  try {
    initGatewayConfig(workspace, gatewayConfigSchema.parse({
      listen: { host: "127.0.0.1", port: 0 }, redaction: { headerKeysDenylist: ["authorization", "x-api-key"], jsonPathsDenylist: [], textRegexDenylist: [] },
      upstreams: { test: { baseUrl, auth: { type: "none" }, allowLocalhost: true } },
      routes: [{ prefix: "/test", upstream: "test", stripPrefix: true, openaiCompatible: false }]
    }));
    const gateway = await startGateway({ workspace });
    const request = async (lease: string, labels = {}) => {
      const reply = await fetch(`http://${gateway.host}:${gateway.port}/test/v1/chat/completions`, {
        method: "POST", headers: { "content-type": "application/json", "x-amc-agent-id": "default", "x-amc-lease": lease, ...labels },
        body: JSON.stringify({ model: "fixture", usage: { cost_usd: 23 }, messages: [{ role: "user", content: "format one word" }] })
      });
      await reply.text();
      return reply;
    };
    try {
      expect((await request("")).status).toBe(401);
      const past = Date.now() - 900_000;
      const clock = vi.spyOn(Date, "now").mockReturnValue(past);
      let expired: string;
      try { expired = issueLeaseToken(input).token; } finally { clock.mockRestore(); }
      expect((await request(expired)).status).toBe(401);
      expect((await request(issueLeaseToken({ ...input, agentId: "other" }).token)).status).toBe(403);
      const refused = read(workspace);
      expect(refused.filter(r => r.type === "llm_request" || r.meta.runIdentity)).toEqual([]);
      expect(refused.map(r => r.meta.auditType).filter(type => type?.startsWith("LEASE_"))).toEqual([
        "LEASE_INVALID_OR_MISSING", "LEASE_INVALID_OR_MISSING", "LEASE_AGENT_MISMATCH"
      ]);
      const anonymous = issueLeaseToken(input);
      const keys = getPublicKeyHistory(workspace, "monitor");
      for (const response of [await request(token), await request(token, {
        "x-amc-client-process": "other-client", "x-amc-run-id": "other-run", "x-amc-user-id": "other-user"
      }), await request(anonymous.token)]) {
        expect(response.status).toBe(200);
        for (const header of ["x-amc-receipt", "x-amc-request-receipt"]) {
          expect(verifyReceipt(response.headers.get(header)!, keys).ok).toBe(true);
        }
      }
      expect(calls).toBe(3);
      const records = read(workspace);
      for (const type of ["llm_request", "llm_response"]) {
        const rows = records.filter(r => r.type === type);
        expect(rows).toHaveLength(3);
        if (type === "llm_response") {
          expect(rows[0]!.meta).toMatchObject({ usageSource: "upstream-response", usage: { total_tokens: 7 } });
          expect(rows[2]!.meta.usage).toBeUndefined();
          expect(rows[2]!.meta.usageSource).toBe("unreported");
        }
        for (const { meta } of rows.slice(0, 2)) {
          expect(meta).toMatchObject({ agentId: "default", leaseId: identity.credential.leaseId, providerId: "test", model: "fixture", trustTier: "OBSERVED" });
          expect.soft(meta.runIdentity).toEqual(identity);
          if (type === "llm_request") expect.soft(meta.lease_carrier).toBe("x-amc-lease");
          else expect(meta).not.toHaveProperty("lease_carrier");
        }
        expect.soft(rows[2]!.meta.runIdentity).toMatchObject({ triggering: null, triggeringBasis: "none-named" });
      }
    } finally { await gateway.close(); }
  } finally { upstream.closeAllConnections(); upstream.close(); }
  expect(verifyLedgerIntegrity(workspace).ok).toBe(true);
}, 60_000);

test("a supplied but unrecognized session provider cannot be recorded as Claude Code", async () => {
  const { workspace, token } = fixture();
  const server = createServer((req, res) => {
    void handleSessionHookHttp({ workspace, req, res, url: new URL(req.url!, "http://localhost") });
  });
  const base = await listen(server);
  try {
    const reply = await fetch(base + "/bridge/hooks/session/v1", {
      method: "POST", headers: { "x-amc-lease": token, "x-amc-hook-provider": "unknown-provider" },
      body: JSON.stringify({ hook_event_name: "SessionStart", session_id: "s1" })
    });
    expect(reply.status).toBe(400);
    expect(read(workspace).filter(row => row.meta.auditType === "HOOK_SESSION_EVENT")).toHaveLength(0);
  } finally { server.closeAllConnections(); server.close(); }
});

test.each([["session", handleSessionHookHttp, undefined], ["session", handleSessionHookHttp, "codex"], ["codex", handleCodexObserveHttp, undefined]] as const)(
  "the %s hook records the lease holder and keeps the account self-reported [#%#]", async (endpoint, handle, provider) => {
  const { workspace, token, identity } = fixture();
  const server = createServer((req, res) => {
    void handle({ workspace, req, res, url: new URL(req.url!, "http://localhost") });
  });
  const base = await listen(server);
  try {
    const response = await fetch(base + "/hooks/" + endpoint + "/v1", { method: "POST",
      headers: { "x-amc-lease": token, "content-type": "application/json", ...(provider ? { "x-amc-hook-provider": provider } : {}) },
      body: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s1", prompt: "one word", agentId: "other",
        runIdentity: { triggering: "other-user" } }) });
    expect(response.status, await response.text()).toBe(201);
    const record = read(workspace).find(row => row.meta.auditType === "HOOK_SESSION_EVENT")!;
    expect(record.meta).toMatchObject({ claim: "self-reported", trustTier: "SELF_REPORTED", agentId: "default" });
    expect(record.meta.provider).toBe(provider ?? (endpoint === "codex" ? "codex" : "claude-code"));
    expect(record.meta.runIdentity).toEqual(identity);
  } finally { server.closeAllConnections(); server.close(); }
});
