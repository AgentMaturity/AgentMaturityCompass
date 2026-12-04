import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addUser, createSession, initUsersConfig } from "../../src/auth/authApi.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../../src/leases/leaseCli.js";
import { saveProjectMetric, type MetricDefinition } from "../../src/observability/projectTraceMetrics.js";
import {
  registerWorkspaceMetricDashboard,
  workspaceMetricDashboard,
} from "../../src/observability/workspaceMetricDashboard.js";
import { handleOtlpHttp } from "../../src/watch/otlpReceiver.js";
import { changeProjectTraceGrant } from "../../src/watch/projectTraceGrants.js";
import { projectionLeaseRoute } from "../../src/watch/traceProjection.js";
import { initWorkspace } from "../../src/workspace.js";

describe("mounted workspace metric dashboard", () => {
  let now = Date.now();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-metric-dashboard-")));
  const scope = { agentId: "support", projectId: "support" };
  const metric: MetricDefinition = {
    ...scope,
    schema: "amc.project-trace-metric/v1",
    name: "Error rate",
    operation: "error_rate",
    groupBy: "kind",
    minimum: 1,
    traffic: "unclassified",
    windowMs: 300_000,
  };
  async function prepare(workspaceId: string, successes: number) {
    const workspace = join(root, "workspaces", workspaceId),
      sessionFile = join(root, workspaceId + ".token");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    initUsersConfig({ workspace, username: "owner", password: "workspace-owner-fixture" });
    const member = addUser({
      workspace,
      username: "reader",
      password: "workspace-reader-fixture",
      roles: ["VIEWER"],
    });
    const token = createSession({ workspace, user: member }).token;
    writeFileSync(sessionFile, token, { mode: 0o600 });
    const grant = (action: "issue" | "revoke") =>
      changeProjectTraceGrant(
        workspace,
        {
          ...scope,
          action,
          subjectUserId: member.userId,
          ...(action === "issue" ? { expiresMs: Date.now() + 300_000 } : {}),
        },
        () => "owner"
      );
    await grant("issue");
    ensureLeaseRevocationStore(workspace);
    const lease = issueLeaseForCli({
      workspace,
      workspaceId,
      agentId: scope.agentId,
      ttl: "10m",
      scopes: "hook:observe",
      models: "*",
      rpm: 100,
      tpm: 10,
      routes: "/hooks/otlp/v1/traces," + projectionLeaseRoute(scope.projectId),
    });
    for (let offset = 0; offset < successes + 1; offset += 32) {
      if (offset > 0 && offset % 96 === 0) now += 60_001;
      const spans = Array.from({ length: Math.min(32, successes + 1 - offset) }, (_, i) => ({
        traceId: "1".repeat(32),
        spanId: (offset + i + 1).toString(16).padStart(16, "0"),
        name: "private fixture string",
        status: { code: offset + i < successes ? 1 : 2 },
      }));
      const socket = new Socket();
      Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" });
      const req = new IncomingMessage(socket);
      req.method = "POST";
      req.headers = { "x-amc-lease": lease.token, "content-type": "application/json" };
      req.push(Buffer.from(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] })));
      req.push(null);
      const res = new ServerResponse(req),
        url = new URL("http://127.0.0.1/v1/traces");
      try {
        await handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
        expect(res.statusCode).toBe(200);
      } finally {
        socket.destroy();
      }
    }
    return {
      entry: { ...scope, workspace, workspaceId, sessionFile, revision: saveProjectMetric(workspace, metric) },
      grant,
    };
  }
  let left: Awaited<ReturnType<typeof prepare>>, right: typeof left;
  const plan = () => ({
    schema: "amc.workspace-metric-dashboard/v1",
    sources: [left.entry, right.entry],
    maxReceiptsPerSource: 300,
  });
  beforeAll(async () => {
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "dashboard-fixture-passphrase");
    left = await prepare("east", 256);
    right = await prepare("west", 1);
    now++;
  }, 120000);
  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  it("pools denominators across workspaces with identical span IDs and scans a larger bounded window", async () => {
    const end = Date.now(),
      out = workspaceMetricDashboard(plan(), end);
    expect(out.overall).toMatchObject({ value: 2 / 259, measured: 259, status: "measured" });
    expect(out.sources.map((s) => s.overall.measured)).toEqual([257, 2]);
    expect(JSON.stringify(out)).not.toMatch(/private fixture|sessionFile|traceId|eventId/);
    expect(() => workspaceMetricDashboard({ ...plan(), maxReceiptsPerSource: 256 }, end)).toThrow("exceeds 256");
    const manifest = join(root, "manifest.json");
    writeFileSync(manifest, JSON.stringify(plan()));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const program = new Command().exitOverride();
      registerWorkspaceMetricDashboard(program);
      await program.parseAsync(["node", "metric", "dashboard", manifest, "--end", String(end), "--html"]);
      expect(log.mock.calls[0]?.[0]).toContain(out.reportSha256);
    } finally {
      log.mockRestore();
    }
  });
  it("refuses mismatched definitions, repeated workspaces and a revoked member", async () => {
    const end = Date.now();
    const other = saveProjectMetric(right.entry.workspace, { ...metric, minimum: 2 });
    expect(() =>
      workspaceMetricDashboard({ ...plan(), sources: [left.entry, { ...right.entry, revision: other }] }, end)
    ).toThrow("same metric policy");
    expect(() => workspaceMetricDashboard({ ...plan(), sources: [left.entry, left.entry] }, end)).toThrow(
      "unique"
    );
    await right.grant("revoke");
    expect(() => workspaceMetricDashboard(plan(), end)).toThrow("current grant");
  });
});
