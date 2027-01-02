import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { startBridgeServer } from "../../src/bridge/bridgeServer.js";
import { getPublicKeyHistory } from "../../src/crypto/keys.js";
import { initIdentityConfig } from "../../src/identity/identityConfig.js";
import { issueLeaseForCli, revokeLeaseForCli } from "../../src/leases/leaseCli.js";
import { recordRefusedLease } from "../../src/leases/leaseRefusalAudit.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { createWireDispatcher } from "../../src/wire/wireDispatcher.js";
import { startWireListener } from "../../src/wire/wireListener.js";
import { initHostDb } from "../../src/workspaces/hostDb.js";
import { workspaceIdFromDirectory } from "../../src/workspaces/workspaceId.js";
import { startWorkspaceRouter } from "../../src/workspaces/workspaceRouter.js";
import { storeIdFixture } from "../helpers/storeIdFixture.js";

// A lease that AMC signed and now refuses leaves a signed row, wherever an agent shows it. A token AMC never signed leaves none.
const fixture = storeIdFixture();
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await fixture.cleanUp();
});

function lease(workspace: string, scopes: string): { token: string; leaseId: string } {
  const { token } = issueLeaseForCli({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId: "default", ttl: "30m", scopes,
    routes: "/openai,/hooks,/wire", models: "*", rpm: 60, tpm: 200000 });
  return { token, leaseId: (JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString("utf8")) as { leaseId: string }).leaseId };
}

function rows(workspace: string): Array<Record<string, unknown>> {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.getAllEvents().map((event) => JSON.parse(event.meta_json) as Record<string, unknown>).filter((meta) => meta.auditType === "LEASE_REFUSED");
  } finally {
    ledger.close();
  }
}

describe("the record of a refused lease", () => {
  test("Studio's tool route and the Bridge's hook and report routes leave one row for each refusal", async () => {
    const f = await fixture.studio();
    const revoked = lease(f.workspace, "toolhub:intent,hook:observe,gateway:llm"), narrow = lease(f.workspace, "hook:observe");
    revokeLeaseForCli({ workspace: f.workspace, leaseId: revoked.leaseId, reason: "revoked-fixture", token: revoked.token });
    const post = async (path: string, token: string): Promise<number> => (await fetch(`${f.url}${path}`, { method: "POST",
      headers: { "content-type": "application/json", "x-amc-lease": token },
      body: JSON.stringify({ agentId: "default", toolName: "git.status", requestedMode: "SIMULATE", args: {} }) })).status;
    expect(await post("/toolhub/intent", revoked.token)).toBe(401);
    expect(await post("/toolhub/intent", narrow.token)).toBe(403);
    expect(await post("/bridge/evidence", revoked.token)).toBe(401);
    expect(await post("/bridge/evidence", narrow.token)).toBe(403);
    expect(rows(f.workspace)).toMatchObject([
      { agentId: "default", leaseId: revoked.leaseId, path: "/toolhub/intent", reason: "lease revoked", trustTier: "OBSERVED" },
      { agentId: "default", leaseId: narrow.leaseId, path: "/toolhub/intent", reason: "lease scope denied: toolhub:intent" },
      { agentId: "default", leaseId: revoked.leaseId, path: "/bridge/evidence", reason: "lease revoked" },
      { agentId: "default", leaseId: narrow.leaseId, path: "/bridge/evidence", reason: "lease scope denied: bridge:report" }
    ]);
    const [body, signature] = revoked.token.split(".");
    const edited = Buffer.from(JSON.stringify({ ...(JSON.parse(Buffer.from(body!, "base64url").toString("utf8")) as object), agentId: "other" }), "utf8").toString("base64url");
    for (const token of [`${edited}.${signature}`, "not-a-lease", `${edited}.`]) expect(await post("/toolhub/intent", token)).toBe(401);
    expect(rows(f.workspace)).toHaveLength(4);
  }, 120_000);

  test("the wire leaves one too", () => {
    const f = fixture.workspace(), revoked = lease(f.workspace, "wire:submit"), ledger = openLedger(f.workspace);
    revokeLeaseForCli({ workspace: f.workspace, leaseId: revoked.leaseId, reason: "revoked-fixture", token: revoked.token });
    try {
      ledger.startSession({ sessionId: "intake", runtime: "amc", binaryPath: "wire-fixture", binarySha256: "wire-fixture" });
      const wire = createWireDispatcher({ workspace: f.workspace, ledger, intakeSessionId: "intake", monitorPublicKeys: getPublicKeyHistory(f.workspace, "monitor") });
      const { replies } = wire.handle(Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "work/accept", lease: revoked.token,
        params: { prompt: "p", providerId: "anthropic" } })}\n`, "utf8"));
      expect(replies.map((reply) => (JSON.parse(reply.toString("utf8")) as { error: { message: string } }).error.message)).toEqual(["lease revoked"]);
    } finally {
      ledger.close();
    }
    expect(rows(f.workspace)).toMatchObject([{ agentId: "default", leaseId: revoked.leaseId, path: "/wire/work/accept", reason: "lease revoked" }]);
  }, 60_000);

  test("one lease fills at most ten rows a minute, and one more row counts the rest", () => {
    const f = fixture.workspace(), first = lease(f.workspace, "hook:observe"), second = lease(f.workspace, "hook:observe");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const refuse = (token: string): void => recordRefusedLease({ workspace: f.workspace, source: "bridge", token, reason: "lease revoked", path: "/bridge/hooks" });
    for (let index = 0; index < 13; index += 1) refuse(first.token);
    refuse(second.token);
    expect(rows(f.workspace).map((row) => row.leaseId)).toEqual([...Array<string>(10).fill(first.leaseId), second.leaseId]);
    vi.setSystemTime(Date.now() + 61_000);
    refuse(first.token);
    expect(rows(f.workspace).slice(11)).toMatchObject([{ leaseId: first.leaseId, suppressed: 3 }, { leaseId: first.leaseId, reason: "lease revoked" }]);
  }, 60_000);

  test("a server that closes writes the count of a burst that just stopped, and keeps the ten rows a minute", async () => {
    const f = fixture.workspace(), hostDir = join(f.base, "host"), sockets = mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "amcw-")), ledger = openLedger(f.workspace);
    vi.stubEnv("AMC_HOST_VAULT_PASSPHRASE", "refused-lease-host-passphrase");
    initHostDb(hostDir);
    initIdentityConfig(hostDir);
    const { workspace } = f, host = "127.0.0.1", port = 0;
    const servers: Record<"studio" | "bridge" | "wire" | "host-router", () => Promise<{ close: () => Promise<void> }>> = {
      studio: () => startStudioApiServer({ workspace, host, port, token: "test-admin-token" }),
      bridge: () => startBridgeServer({ workspace, host, port, gatewayBaseUrl: "http://127.0.0.1:1" }),
      wire: () => startWireListener({ workspace, ledger, intakeSessionId: "intake", monitorPublicKeys: getPublicKeyHistory(workspace, "monitor"), socketPath: join(sockets, "w.sock") }),
      "host-router": () => startWorkspaceRouter({ hostDir, host, port })
    };
    try {
      for (const source of ["studio", "bridge", "wire", "host-router"] as const) {
        const server = await servers[source](), { token, leaseId } = lease(workspace, "hook:observe");
        const refuse = (): void => recordRefusedLease({ workspace, source, token, reason: "lease revoked", path: "/bridge/hooks" });
        const mine = (): Array<Record<string, unknown>> => rows(workspace).filter((row) => row.leaseId === leaseId);
        for (let index = 0; index < 13; index += 1) refuse();
        expect(mine(), source).toHaveLength(10);
        await server.close();
        expect(mine().slice(10), source).toMatchObject([{ suppressed: 3 }]);
        refuse();
        expect(mine(), source).toHaveLength(11);
      }
    } finally {
      ledger.close();
      rmSync(sockets, { recursive: true, force: true });
    }
  }, 120_000);
});
