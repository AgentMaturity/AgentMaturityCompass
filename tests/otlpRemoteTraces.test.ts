import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { ensureLeaseRevocationStore, issueLeaseForCli, revokeLeaseForCli, verifyLeaseForCli } from "../src/leases/leaseCli.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { OTLP_LIMITS } from "../src/watch/otlpReceiver.js";
import { writeTraceLease } from "../src/watch/otlpSetup.js";
import { listProjectedSpans, projectionLeaseRoute } from "../src/watch/traceProjection.js";

describe("Studio remote trace admission", () => {
  let workspace: string;
  let lease: string;
  const agentId = "reports-agent";
  const projectId = "reports-demo";
  const secure = { "x-forwarded-for": "192.0.2.35", "x-forwarded-proto": "https" };
  const peer = "127.0.0.1/32";
  const route = "/hooks/otlp/v1/traces";
  const routes = route + "," + projectionLeaseRoute(projectId);
  const base = { host: "127.0.0.1", port: 0, token: "test-token", allowedCidrs: [peer, "192.0.2.0/24"] };
  const proxy = { trustedProxyHops: 1, trustedProxyCidrs: [peer] };
  const body = JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [
    { traceId: "1".repeat(32), spanId: "2".repeat(16), name: "private-summary" }
  ] }] }] });
  const issue = (bind = routes, scopes = "hook:observe", ttl = "10m") =>
    issueLeaseForCli({ workspace, agentId, ttl, scopes, routes: bind, models: "*", rpm: 60, tpm: 1 }).token;
  async function post(url: string, headers: Record<string, string>, credential = lease, path = "/v1/traces", payload = body) {
    const res = await fetch(url + path, {
      method: "POST", headers: { "content-type": "application/json", ...headers,
        ...(credential ? { "x-amc-lease": credential } : {}) }, body: payload
    });
    await res.arrayBuffer();
    return res.status;
  }
  const rows = () => listProjectedSpans(workspace, { agentId, projectId }).spans;
  beforeAll(() => {
    workspace = mkdtempSync(join(tmpdir(), "amc-remote-traces-"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "test-project-trace-fixture");
    vi.stubEnv("AMC_OTLP_RECEIVER_REGION", undefined);
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    ensureLeaseRevocationStore(workspace);
    const path = join(workspace, "trace.lease");
    writeTraceLease({ workspace, agent: agentId, project: projectId }, path, true);
    lease = readFileSync(path, "utf8").trim();
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
  });

  it("keeps a proxy on the same machine closed by default, including if the environment changes later", async () => {
    vi.stubEnv("AMC_OTLP_REMOTE_TRACES", undefined);
    const api = await startStudioApiServer({ ...base, ...proxy, workspace });
    try {
      vi.stubEnv("AMC_OTLP_REMOTE_TRACES", "1");
      expect(await post(api.url, secure)).toBe(403);
      expect(await post(api.url, {})).toBe(403);
      expect(rows()).toHaveLength(0);
    } finally { await api.close(); }
  });

  it("admits a single project through the named TLS proxy only with a dedicated valid lease", async () => {
    vi.stubEnv("AMC_OTLP_REMOTE_TRACES", "1");
    const api = await startStudioApiServer({ ...base, ...proxy, workspace });
    try {
      const invalidHeaders: Record<string, string>[] = [
        {}, { "x-forwarded-for": secure["x-forwarded-for"] }, { ...secure, "x-forwarded-proto": "http" },
        { ...secure, "x-forwarded-proto": "https, http" }, { ...secure, "x-forwarded-for": "192.0.2.20, 192.0.2.35" },
        { ...secure, "x-forwarded-for": "192.0.2.035" }, { ...secure, "x-forwarded-for": "198.51.100.3" },
        { ...secure, "x-real-ip": "192.0.2.90" }, { ...secure, forwarded: "for=192.0.2.90" }
      ];
      for (const invalid of invalidHeaders) expect(await post(api.url, invalid)).toBe(403);
      for (const path of ["/v1/logs", "/v1/metrics"]) expect(await post(api.url, secure, issue("/hooks"), path)).toBe(403);
      for (const credential of ["", "invalid", issue(routes, "bridge:report"), issue(routes, "hook:observe,bridge:report")]) {
        expect(await post(api.url, secure, credential)).toBe(401);
      }
      const revoked = issue();
      const { leaseId } = verifyLeaseForCli({ workspace, token: revoked }).payload as { leaseId: string };
      revokeLeaseForCli({ workspace, leaseId, token: revoked, reason: "test" });
      expect(await post(api.url, secure, revoked)).toBe(401);
      for (const token of [issue(route), issue(routes + ",/bridge"), issue(routes, "hook:observe,hook:control"),
        issue(routes, "hook:observe", "1h"), issue(route + "," + projectionLeaseRoute(projectId, { region: "other-region" }))]) {
        expect(await post(api.url, secure, token)).toBe(403);
      }
      expect(await post(api.url, secure, lease, "/v1/traces", "x".repeat(OTLP_LIMITS.bodyBytes + 1))).toBe(413);
      expect(rows()).toHaveLength(0);
      expect(await post(api.url, secure)).toBe(200);
      expect(await post(api.url, secure)).toBe(200);
      expect(rows()).toHaveLength(1);
      expect(JSON.stringify(rows())).not.toContain("private-summary");
    } finally { await api.close(); }
  });

  it("counts telemetry apart from what a person at the same address sends, and says when to try again", async () => {
    const api = await startStudioApiServer({ ...base, workspace });
    try {
      const answers: number[] = [];
      while (answers.length < 600) answers.push(...await Promise.all(Array.from({ length: 50 }, () => post(api.url, {}, "invalid"))));
      expect([...new Set(answers)]).toEqual([401]); // the lease is checked after the limit: none of the 600 was over it
      const button = await fetch(`${api.url}/forecast/scheduler/disable`, { method: "POST", headers: { "x-amc-admin-token": "test-token" } });
      await button.arrayBuffer();
      expect(button.status).toBe(200);
      const over = await fetch(`${api.url}/v1/traces`, { method: "POST", headers: { "x-amc-lease": "invalid" }, body });
      expect(over.status).toBe(429);
      expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
      await over.arrayBuffer();
    } finally { await api.close(); }
  });

  it("counts an agent's tool calls and model calls apart, too, and a tool call without a lease with everything else", async () => {
    const button = async (url: string): Promise<number> => {
      const answer = await fetch(`${url}/forecast/scheduler/disable`, { method: "POST", headers: { "x-amc-admin-token": "test-token" } });
      await answer.arrayBuffer();
      return answer.status;
    };
    for (const [path, credential, status] of [["/toolhub/intent", "not.valid", 200], ["/toolhub/execute", "not.valid", 200],
      ["/bridge/openai/v1/chat/completions", "not.valid", 200], ["/toolhub/intent", "", 429]] as const) {
      const api = await startStudioApiServer({ ...base, workspace });
      try {
        for (let sent = 0; sent < 180; sent += 45) await Promise.all(Array.from({ length: 45 }, () => post(api.url, {}, credential, path, "{}")));
        expect(await button(api.url), `${path} ${credential}`).toBe(status);
      } finally { await api.close(); }
    }
  });

  it("rejects forwarding claims on untrusted sockets but keeps direct loopback available", async () => {
    vi.stubEnv("AMC_OTLP_REMOTE_TRACES", "1");
    const api = await startStudioApiServer({ ...base, workspace });
    try {
      expect(await post(api.url, secure)).toBe(403);
      expect(await post(api.url, { "x-real-ip": "192.0.2.35" })).toBe(403);
      expect(await post(api.url, {})).toBe(200);
    } finally { await api.close(); }
  });

  it("does not let an entire proxy subnet assert TLS", async () => {
    vi.stubEnv("AMC_OTLP_REMOTE_TRACES", "1");
    const api = await startStudioApiServer({ ...base, ...proxy, workspace, trustedProxyCidrs: ["127.0.0.0/8"] });
    try {
      expect(await post(api.url, secure)).toBe(403);
    } finally { await api.close(); }
  });

  it("checks the complete trusted chain before accepting a remote trace", async () => {
    vi.stubEnv("AMC_OTLP_REMOTE_TRACES", "1");
    const api = await startStudioApiServer({ ...base, workspace, trustedProxyHops: 2, trustedProxyCidrs: [peer, "10.9.0.9/32"] });
    try {
      expect(await post(api.url, secure)).toBe(403);
      expect(await post(api.url, { ...secure, "x-forwarded-for": "192.0.2.35, 10.9.0.8" })).toBe(403);
      expect(await post(api.url, { ...secure, "x-forwarded-for": "192.0.2.35, 10.9.0.9" })).toBe(200);
    } finally { await api.close(); }
  });
});
