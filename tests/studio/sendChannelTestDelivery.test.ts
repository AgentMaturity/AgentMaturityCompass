import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import { initIntegrationsConfig, updateIntegrationsConfigAsync } from "../../src/integrations/integrationStore.js";
import { nativeCsrfTokenForSession } from "../../src/studio/nativeAdmission.js";
import { sendChannelStatus, sendChannelTest } from "../../src/studio/sendChannelTest.js";
import type { AuthContext } from "../../src/studio/toolhubIntentAuthority.js";
import { a4Workspace } from "../a4/a4Harness.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { callRoute } from "../helpers/routeCall.js";

const LOADED_MS = 120_000;
afterEach(cleanupGovernanceFixtures);

function json(res: ServerResponse, code: number, body: unknown) {
  // callRoute captures the bytes but does not set the HTTP response flag.
  res.writeHead(code).end(JSON.stringify(body));
  Object.assign(res, { headersSent: true });
}

test("only a current local owner can send one test to the selected signed destination", async () => {
  clearAgentMarkersForTest();
  const { workspace, owner } = a4Workspace({ solo: true });
  const csrf = nativeCsrfTokenForSession({ nonce: randomUUID() });
  const actor: AuthContext = {
    isAdmin: false, userId: owner.userId, username: "fixture", sessionAuthSource: "LOCAL_USER",
    roles: new Set(["OWNER"]), scopes: new Set(), agentId: null, nativeCsrfToken: csrf,
  };
  const received: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (chunk: string) => { body += chunk; });
    req.on("end", () => { received.push(body); res.end("ok"); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const host = "127.0.0.1:" + port;
    const origin = "http://" + host;
    const { path } = initIntegrationsConfig(workspace);
    await updateIntegrationsConfigAsync(workspace, config => ({
      integrations: { ...config.integrations, channels: config.integrations.channels.map(row =>
        row.type === "webhook" ? { ...row, url: origin + "/notify" } : row) },
    }));
    const status = () => callRoute(async (_path, _method, _req, res) => {
      await sendChannelStatus(workspace, res, json);
      return true;
    }, workspace, "GET", "/integrations/status");
    expect(await status()).toMatchObject({ status: 200, json: { signature: { valid: true }, placesOpen: false } });
    const authority = vi.fn();
    let signedIn: AuthContext | null = actor;
    const post = (body: string, duringRead?: () => void, proof = csrf) =>
      callRoute(async (_path, _method, req, res) => {
        Object.assign(req, { socket: { localPort: port, remoteAddress: "127.0.0.1", localAddress: "127.0.0.1" } });
        req.headers = { host, origin, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": proof };
        await sendChannelTest({ req, res, workspace, json, authority, current: () => signedIn,
          read: async () => { duringRead?.(); return body; } });
        return true;
      }, workspace, "POST", "/integrations/test");

    const selected = JSON.stringify({ channelId: "ops-webhook" });
    const read = vi.fn();
    expect(await post(selected, read, "")).toMatchObject({ status: 403, json: { code: "A4_LOCAL_OWNER_ONLY" } });
    expect(read).not.toHaveBeenCalled();
    expect(authority).not.toHaveBeenCalled();
    const strangers: AuthContext[] = [{ ...actor, isAdmin: true }, { ...actor, thisComputer: true }, { ...actor, userId: "local-demo" },
      { ...actor, roles: new Set(["OWNER", "AGENT"]) }, { ...actor, roles: new Set(["OPERATOR"]) },
      { ...actor, sessionAuthSource: "WORKSPACE_ROUTER" }];
    for (const stranger of strangers) {
      signedIn = stranger;
      expect(await post(selected, read)).toMatchObject({ status: 403, json: { code: "A4_LOCAL_OWNER_ONLY" } });
    }
    expect(read).not.toHaveBeenCalled();
    expect(authority).not.toHaveBeenCalled();
    signedIn = actor;
    expect(await post(selected, () => { signedIn = null; })).toMatchObject({ status: 401, json: { error: "Sign in again." } });
    expect(authority).toHaveBeenCalledOnce();
    signedIn = actor;
    for (const bad of ["", "{", '{"channelId":"ops-webhook","extra":true}']) {
      expect(await post(bad)).toMatchObject({ status: 400, json: { error: "Choose a channel." } });
    }
    expect(await post('{"channelId":"missing"}')).toMatchObject({ status: 404 });
    expect(await post('{"channelId":"ops-slack"}')).toMatchObject({ status: 409, json: { error: "Choose a single enabled channel." } });
    expect(received).toHaveLength(0);
    expect(await post(selected)).toMatchObject({ status: 200, json: { skipped: [] } });
    expect(received).toHaveLength(1);
    expect(JSON.parse(received[0]!)).toMatchObject({ eventName: "INTEGRATION_TEST", agentId: "system" });

    writeFileSync(path, "integrations: [");
    expect(await status()).toMatchObject({ status: 503, json: { code: "DELIVERY_STATUS_UNAVAILABLE" } });
    expect(await post(selected)).toMatchObject({ status: 409, json: { error: "Check the channel and its settings before trying again." } });
    expect(received).toHaveLength(1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, LOADED_MS);
