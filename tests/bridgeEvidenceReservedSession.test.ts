import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { startBridgeServer } from "../src/bridge/bridgeServer.js";
import { issueLeaseToken } from "../src/leases/leaseSigner.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";

/**
 * HP-18: `/bridge/evidence` takes its session ID from the lease holder. A row the agent writes into a memory review
 * session would hold every reviewed memory item for good (the ledger is append-only), so those IDs are refused.
 */
let root: string;
let url: string;
let lease: string;
let close: () => Promise<void>;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amc-bridge-reserved-"));
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "bridge-reserved-session-fixture");
  const workspace = join(root, "workspace");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  lease = issueLeaseToken({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId: "default", ttlMs: 30 * 60_000, scopes: ["gateway:llm"], routeAllowlist: ["/"],
    modelAllowlist: ["*"], maxRequestsPerMinute: 60, maxTokensPerMinute: 100_000, maxCostUsdPerDay: null }).token;
  const runtime = await startBridgeServer({ workspace, host: "127.0.0.1", port: 0, gatewayBaseUrl: "http://127.0.0.1:1", maxRequestBytes: 4096 });
  close = runtime.close;
  const address = runtime.server.address();
  if (!address || typeof address === "string") throw new Error("bridge did not bind");
  url = `http://127.0.0.1:${address.port}/bridge/evidence`;
});
afterAll(async () => { await close?.(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

const post = async (sessionId: string) => {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-amc-lease": lease },
    body: JSON.stringify({ event_type: "note", session_id: sessionId, payload: {} }) });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
};

test.each(["memory-review-x", "memory-baseline-x"])("refuses a lease holder's evidence in the reserved session %s", async (sessionId) => {
  expect(await post(sessionId)).toEqual({ status: 400, body: { error: "session_id names a reserved memory review session" } });
});

test("still takes evidence in an ordinary session", async () => {
  expect(await post("agent-session-1")).toMatchObject({ status: 200, body: { received: true, sessionId: "agent-session-1" } });
});
