import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { ensureLeaseRevocationStore } from "../src/leases/leaseCli.js";
import { handleOtlpHttp } from "../src/watch/otlpReceiver.js";
import { writeTraceLease } from "../src/watch/otlpSetup.js";
import { listProjectedSpans } from "../src/watch/traceProjection.js";

describe("optional source conversations on sealed project traces", () => {
  let workspace: string, url: string, server: Server, issued = 0;
  const agentId = "review-agent", projectId = "quality";
  const one = "private-alpha-092134", two = "private-beta-092134";
  const key = () => join(workspace, ".amc", "trace-session-link.key");
  const lease = (project = projectId, linkSessions = true, synthetic = true, agent = agentId) => {
    const path = join(workspace, "export-" + ++issued);
    writeTraceLease({ workspace, project, agent, linkSessions }, path, synthetic);
    return readFileSync(path, "utf8").trim();
  };
  const session = (value: string, name = "session.id") => ({ key: name, value: { stringValue: value } });
  const span = (id: string, attributes: unknown[] = []) => ({ traceId: id.repeat(32), spanId: id.repeat(16), attributes });
  const send = async (token: string, spans: unknown[], attributes: unknown[] = []) => {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-amc-lease": token },
      body: JSON.stringify({ resourceSpans: [{ resource: { attributes }, scopeSpans: [{ spans }] }] }) });
    const body = await res.text();
    expect(body).not.toContain(one);
    return res.status;
  };
  const rows = (project = projectId, agent = agentId) =>
    listProjectedSpans(workspace, { projectId: project, agentId: agent }).spans;
  beforeAll(async () => {
    workspace = mkdtempSync(join(tmpdir(), "amc-session-links-"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE","trace-link-test-secret");
    vi.stubEnv("AMC_OTLP_RECEIVER_REGION", undefined);
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    ensureLeaseRevocationStore(workspace);
    server = createServer((req, res) => {
      const request = new URL(req.url!, "http://localhost");
      void handleOtlpHttp({ workspace, req, res, url: request, pathname: request.pathname });
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("missing address");
    url = "http://127.0.0.1:" + addr.port + "/v1/traces";
  });
  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
  });

  it("keeps old leases free of conversation data", async () => {
    expect(await send(lease("private", false), [span("1", [session(one)])])).toBe(200);
    expect(rows("private")[0]).not.toHaveProperty("sourceSession");
    expect(JSON.stringify(rows("private"))).not.toContain(one);
  });

  it("links across exports and renewal while keeping each receiver seal and conversation distinct", async () => {
    const token = lease();
    const batch = [span("2", [session(one, "gen_ai.conversation.id")]), span("3", [session(two)])];
    expect(await send(token, batch)).toBe(200);
    expect(await send(token, batch)).toBe(200);
    expect(await send(lease(), [span("4"), span("5")], [session(one)])).toBe(200);
    expect(await send(token, [span("6")])).toBe(200);
    const linked = rows();
    expect(linked).toHaveLength(5);
    const find = (id: string) => linked.find(r => r.spanId === id.repeat(16))!;
    const first = find("2"), second = find("3"), later = find("4");
    expect(first.sourceSession).toMatchObject({ digest: expect.stringMatching(/^[a-f0-9]{64}$/), policySha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(first.sessionId).toBe(second.sessionId);
    expect(first.sourceSession).not.toEqual(second.sourceSession);
    expect(later.sessionId).not.toBe(first.sessionId);
    expect(later.sourceSession).toEqual(first.sourceSession);
    expect(find("5").sourceSession).toEqual(first.sourceSession);
    expect(find("6")).not.toHaveProperty("sourceSession");
    expect(JSON.stringify(linked)).not.toContain(one);
    expect(JSON.stringify(linked)).not.toContain(two);
    if (process.platform !== "win32") expect(statSync(key()).mode & 0o777).toBe(0o600);
  });

  it("links the explicit LangSmith thread attribute used by LangGraph and the OpenAI Agents adapter", async () => {
    const token = lease("threads");
    expect(await send(token, [span("1", [session(one, "langsmith.metadata.thread_id")]),
      span("2", [session(one, "gen_ai.conversation.id")]), span("3", [session(one, "thread")])])).toBe(200);
    const [first, second, unrelated] = rows("threads");
    expect(first!.sourceSession?.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(second!.sourceSession).toEqual(first!.sourceSession);
    expect(unrelated).not.toHaveProperty("sourceSession");
    expect(JSON.stringify(rows("threads"))).not.toContain(one);
  });

  it("never links across project, agent or synthetic traffic class", async () => {
    for (const [id, project, agent, synthetic] of [
      ["7","other",agentId,true], ["8","other","second-agent",true],
      ["9","other",agentId,false], ["a","other-project",agentId,true]
    ] as const) {
      expect(await send(lease(project, true, synthetic, agent), [span(id, [session(one)])])).toBe(200);
    }
    const records = [...rows("other"), ...rows("other","second-agent"), ...rows("other-project")];
    expect(records).toHaveLength(4);
    expect(new Set(records.map(row => row.sourceSession?.digest)).size).toBe(4);
    expect(records.every(row => row.trustTier === "SELF_REPORTED")).toBe(true);
  });

  it("rejects a conflicting or malformed identifier before writing any part of an enrolled batch", async () => {
    const token = lease("unreadable");
    for (const bad of [
      [session(two)], [session(one), session(one)], [session(" ")],
      [{ key: "session.id", value: { stringValue: one, boolValue: true } }],
      [{ key: "gen_ai.conversation.id", value: { intValue: 123 } }]
    ]) expect(await send(token, [span("b"), span("c", bad)], [session(one)])).toBe(400);
    expect(rows("unreadable")).toHaveLength(0);
  });

  it("cannot silently switch keys mid-lease", async () => {
    const token = lease("rotation");
    expect(await send(token, [span("d", [session(one)])])).toBe(200);
    const original = rows("rotation")[0]!;
    writeFileSync(key(), Buffer.alloc(32, 42));
    expect(await send(token, [span("d", [session(one)])])).toBe(503);
    expect(rows("rotation")).toEqual([original]);
    expect(await send(lease("rotation"), [span("e", [session(one)])])).toBe(200);
    const next = rows("rotation").find(row => row.spanId === "e".repeat(16));
    expect(next?.sourceSession).not.toEqual(original.sourceSession);
  });
});
