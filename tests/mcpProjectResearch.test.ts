import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addUser, createSession, createTrackedSession, initUsersConfig, revokeSessionByToken } from "../src/auth/authApi.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../src/leases/leaseCli.js";
import { openLedger } from "../src/ledger/ledger.js";
import * as verification from "../src/ledger/ledgerVerification.js";
import { createProjectResearchServer } from "../src/mcp/projectResearchServer.js";
import * as research from "../src/observability/projectTraceResearch.js";
import { handleOtlpHttp } from "../src/watch/otlpReceiver.js";
import { changeProjectTraceGrant } from "../src/watch/projectTraceGrants.js";
import { projectionLeaseRoute } from "../src/watch/traceProjection.js";
import { initWorkspace } from "../src/workspace.js";

describe("dedicated project research MCP reader", () => {
  const root = mkdtempSync(join(tmpdir(), "amc-mcp-research-"));
  const workspace = join(root, "workspace");
  const sessionTokenFile = join(root, "private-viewer-login");
  const agent = "reader-agent", project = "support", tool = "amc_project_trace_research";
  const options = { workspace, agent, project, sessionTokenFile };
  const scope = { agentId: agent, projectId: project };
  let token: string, viewerId: string;
  const query = () => ({ job: "triage", fromMs: Date.now() - 60_000, untilMs: Date.now() + 1000,
    maxReceipts: 10, traffic: "unclassified" });
  const grant = (action: "issue" | "revoke") => changeProjectTraceGrant(workspace, {
    ...scope, subjectUserId: viewerId, action, ...(action === "issue" ? {expiresMs: Date.now() + 300_000} : {}),
  }, () => "owner");

  async function ingest(projectId: string, spanId: string) {
    const lease = issueLeaseForCli({ workspace, agentId: agent, ttl: "10m", scopes: "hook:observe",
      routes: "/hooks/otlp/v1/traces," + projectionLeaseRoute(projectId), models: "*", rpm: 10, tpm: 1 });
    const socket = new Socket();
    Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" });
    const req = new IncomingMessage(socket);
    req.method = "POST";
    req.headers = { "x-amc-lease": lease.token, "content-type": "application/json" };
    req.push(Buffer.from(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{
      traceId: "1".repeat(32), spanId, name: "raw-free-text", status: {code: 2},
      attributes: [{ key: "openinference.span.kind", value: {stringValue: "TOOL"} }],
    }] }] }] })));
    req.push(null);
    const res = new ServerResponse(req);
    try {
      const url = new URL("http://127.0.0.1/v1/traces");
      await handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
      expect(res.statusCode).toBe(200);
    } finally { socket.destroy(); }
  }

  beforeAll(async () => {
    initWorkspace({workspacePath: workspace, trustBoundaryMode: "isolated"});
    initUsersConfig({ workspace, username: "owner", password: "fixture-owner-password" });
    const user = addUser({ workspace, username: "trace-reader", password: "fixture-viewer-password", roles: ["VIEWER"] });
    viewerId = user.userId;
    token = createSession({workspace, user}).token;
    writeFileSync(sessionTokenFile, token, {mode: 0o600});
    ensureLeaseRevocationStore(workspace);
    await ingest(project, "a".repeat(16));
    await ingest("outside", "b".repeat(16));
    await grant("issue");
  });
  afterAll(() => rmSync(root, {recursive: true, force: true}));

  it("serves only bounded, cited reads over real CLI stdio and stops after grant revocation", async () => {
    const env: Record<string, string> = {};
    for (const key of ["HOME", "USERPROFILE", "AMC_HOME", "AMC_CONTROL_CHECKPOINT_DIR"]) {
      if (process.env[key]) env[key] = process.env[key]!;
    }
    const client = new Client({ name: "project-reader-test", version: "1" });
    const transport = new StdioClientTransport({
      command: process.execPath, cwd: workspace, env, stderr: "pipe",
      args: ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
        "mcp", "serve", "--research", "--workspace", workspace, "--research-agent", agent, "--research-project", project,
        "--session-token-file", sessionTokenFile],
    });
    try {
      await client.connect(transport);
      const {tools} = await client.listTools();
      expect(tools.map(t => t.name)).toEqual([tool]);
      expect(Object.keys(tools[0]!.inputSchema.properties!)).toEqual(expect.arrayContaining(["job", "fromMs", "untilMs", "maxReceipts", "traffic"]));
      expect(client.getServerCapabilities()?.resources).toBeUndefined();
      const call = (changes = {}) => client.callTool({name: tool, arguments: {...query(), ...changes}});
      const triage = await call();
      expect(triage.structuredContent).toMatchObject({ ...scope, state: "complete", examined: 1, externalCostUsd: 0,
        findings: [{kind: "TOOL", errorObservations: 1, citations: [{...scope, spanId: "a".repeat(16)}]}] });
      expect(triage.structuredContent).toHaveProperty("claimLabel");
      expect(JSON.stringify(triage)).not.toMatch(/bbbbbbbbbbbbbbbb|raw-free-text/);
      expect((await call({job: "coverage", expectedKinds: ["TOOL", "AGENT"]})).structuredContent).toMatchObject({
        findings: [{kind: "TOOL", count: 1}, {kind: "AGENT", count: 0, state: "absent_in_window"}],
      });
      expect((await call({maxReceipts: 0})).structuredContent).toMatchObject({state: "budget_exhausted", findings: []});
      for (const change of [{projectId: "outside"}, {agentId: agent}, {workspace}, {sessionTokenFile},
        {job: "evaluator-health"}, {maxReceipts: 257}, {fromMs: 1}, {job: "coverage"}]) {
        expect((await call(change)).isError).toBe(true);
      }
      await grant("revoke");
      const refusal = await call();
      expect(refusal.isError).toBe(true);
      expect(refusal.structuredContent).toBeUndefined();
      for (const secret of [token, sessionTokenFile, "a".repeat(16)]) expect(JSON.stringify(refusal)).not.toContain(secret);
    } finally { await client.close(); }
  });

  it("rejects a missing grant, another project or agent, other authorities and a non-private login", async () => {
    await grant("revoke");
    expect(() => createProjectResearchServer(options)).toThrow();
    await grant("issue");
    for (const config of [{project: "outside"}, {agent: "other"}]) {
      expect(() => createProjectResearchServer({...options, ...config})).toThrow();
    }
    const router = createTrackedSession({workspace, userId: viewerId, username: "trace-reader", roles: ["VIEWER"], authSource: "WORKSPACE_ROUTER"}).token;
    const admin = addUser({workspace, username: "reader-owner", password: "fixture-owner-password", roles: ["OWNER"]});
    for (const [name, value] of [["invalid", "invalid"], ["router", router], ["owner", createSession({workspace, user: admin}).token]] as const) {
      const path = join(root, name);
      writeFileSync(path, value, {mode: 0o600});
      expect(() => createProjectResearchServer({...options, sessionTokenFile: path})).toThrow();
    }
    if (process.platform !== "win32") {
      chmodSync(sessionTokenFile, 0o644);
      try { expect(() => createProjectResearchServer(options)).toThrow(); }
      finally { chmodSync(sessionTokenFile, 0o600); }
    }
  });

  it("reuses verification within one snapshot, checks again on the next call, and cancels without partial findings", async () => {
    await ingest(project, "c".repeat(16));
    const scoped = { ...query(), ...scope, job: "triage", traffic: "unclassified" } as const;
    const controller = new AbortController();
    const verify = verification.verifyEvidenceEventIntegrity;
    const spy = vi.spyOn(verification, "verifyEvidenceEventIntegrity");
    try {
      for (const count of [1, 2]) {
        expect(await research.runProjectTraceResearch(workspace, scoped, {boundLedgerVerification: true}))
          .toMatchObject({state: "complete", examined: 2, findings: [{errorObservations: 2}]});
        expect(spy).toHaveBeenCalledTimes(count);
      }
      spy.mockImplementationOnce(args => {
        setImmediate(() => controller.abort());
        return verify(args);
      });
      expect(await research.runProjectTraceResearch(workspace, scoped, {boundLedgerVerification: true, signal: controller.signal}))
        .toMatchObject({state: "cancelled", examined: 1, findings: []});
    } finally { spy.mockRestore(); }
  });

  it("drops findings if the tracked login is revoked after the evidence read", async () => {
    await grant("issue");
    const server = createProjectResearchServer(options);
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({name: "revocation-test", version: "1"});
    await server.connect(serverTransport);
    const read = research.runProjectTraceResearch;
    const spy = vi.spyOn(research, "runProjectTraceResearch").mockImplementationOnce(async (...args) => {
      const result = await read(...args);
      expect(result.findings).toHaveLength(1);
      revokeSessionByToken({workspace, token});
      return result;
    });
    try {
      await client.connect(clientTransport);
      const call = () => client.callTool({name: tool, arguments: query()});
      const blocked = await call();
      expect(spy).toHaveBeenCalledOnce();
      expect(blocked).toMatchObject({isError: true});
      expect(blocked.structuredContent).toBeUndefined();
      expect(JSON.stringify(blocked)).not.toContain("a".repeat(16));
      expect((await call()).isError).toBe(true);
      expect(spy).toHaveBeenCalledOnce();
    } finally { spy.mockRestore(); await client.close(); await server.close(); }
  });

  it("stops before full verification when the auxiliary outcome ledger exceeds the delegated budget", async () => {
    const ledger = openLedger(workspace);
    try {
      ledger.db.exec(`WITH RECURSIVE counter(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counter WHERE n < 5001)
        INSERT INTO outcome_events(outcome_event_id,ts,agent_id,category,metric_id,value,trust_tier,source,meta_json,
          prev_event_hash,event_hash,signature,receipt_id,receipt,payload_sha256)
        SELECT 'research-limit-' || n,1,'fixture','test','fixture','0','SELF_REPORTED','test','{}',
          'previous','hash','sig','receipt-id','receipt','digest' FROM counter`);
    } finally { ledger.close(); }
    const spy = vi.spyOn(verification, "verifyEvidenceEventIntegrity");
    try {
      const result = await research.runProjectTraceResearch(workspace, {...query(), ...scope, job: "triage", traffic: "unclassified"},
        {boundLedgerVerification: true});
      expect(result).toMatchObject({state: "budget_exhausted", limit: "workspace_chain", findings: []});
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });
});
