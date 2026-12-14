import { hostFixtureLogin } from "./helpers/ownerFactor.js";
import { createServer, request as httpRequest } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { loadAssurancePolicy, saveAssurancePolicy } from "../src/assurance/assurancePolicyStore.js";
import { openLedger } from "../src/ledger/ledger.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import {
  createHostUser,
  createWorkspaceRecord,
  disableHostUser,
  getWorkspaceRecord,
  grantMembership,
  initHostDb,
  listAccessibleWorkspaces,
  revokeMembershipRole
} from "../src/workspaces/hostDb.js";
import { hostMigrateCli } from "../src/workspaces/hostCli.js";
import { hostWorkspaceDir } from "../src/workspaces/workspacePaths.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";
import { runStudioForeground } from "../src/studio/studioSupervisor.js";
import { ToolHubService } from "../src/toolhub/toolhubServer.js";
import { getApprovalInboxItem } from "../src/approvals/approvalInbox.js";
import { NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../src/studio/nativeAdmission.js";

const roots: string[] = [];

function newDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function pickFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
  const address = server.address();
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  if (!address || typeof address === "string") {
    throw new Error("failed to reserve random port");
  }
  return address.port;
}

async function httpRaw(params: {
  url: string;
  method: "GET" | "POST";
  body?: unknown;
  cookie?: string;
  lease?: string;
  headers?: Record<string, string>;
}): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
  const raw = params.body === undefined ? "" : JSON.stringify(params.body);
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      params.url,
      {
        method: params.method,
        headers: {
          connection: "close",
          "content-type": "application/json",
          "content-length": Buffer.byteLength(raw),
          ...(params.cookie ? { cookie: params.cookie } : {}),
          ...(params.lease ? { "x-amc-lease": params.lease } : {}),
          ...(params.headers ?? {})
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            headers: res.headers as Record<string, string | string[] | undefined>
          });
        });
      }
    );
    req.on("error", rejectPromise);
    if (raw.length > 0) {
      req.write(raw);
    }
    req.end();
  });
}

function setupHostWithTwoWorkspaces(): {
  hostDir: string;
  workspaceA: string;
  workspaceB: string;
} {
  const _savedVaultPass = process.env.AMC_VAULT_PASSPHRASE;
  process.env.AMC_VAULT_PASSPHRASE = "host-mode-passphrase";
  const hostDir = newDir("amc-host-mode-");
  initHostDb(hostDir);
  createHostUser({
    hostDir,
    username: "admin",
    password: "admin-pass-123",
    isHostAdmin: true
  });
  createHostUser({
    hostDir,
    username: "viewerb",
    password: "viewer-pass-123",
    isHostAdmin: false
  });

  createWorkspaceRecord({ hostDir, workspaceId: "ws-a", name: "Workspace A" });
  createWorkspaceRecord({ hostDir, workspaceId: "ws-b", name: "Workspace B" });

  const workspaceA = hostWorkspaceDir(hostDir, "ws-a");
  const workspaceB = hostWorkspaceDir(hostDir, "ws-b");
  initWorkspace({ workspacePath: workspaceA, trustBoundaryMode: "isolated" });
  initWorkspace({ workspacePath: workspaceB, trustBoundaryMode: "isolated" });

  // Disable fail-closed assurance gate for test workspaces (no assurance runs in fresh workspace)
  for (const ws of [workspaceA, workspaceB]) {
    const policy = loadAssurancePolicy(ws);
    policy.assurancePolicy.thresholds.failClosedIfBelowThresholds = false;
    saveAssurancePolicy(ws, policy);
  }

  grantMembership({
    hostDir,
    username: "viewerb",
    workspaceId: "ws-b",
    role: "VIEWER"
  });

  return { hostDir, workspaceA, workspaceB };
}

describe("multi-workspace host mode", () => {
  test("workspace isolation enforces membership and blocks cross-workspace marker reads", async () => {
    const { hostDir, workspaceA, workspaceB } = setupHostWithTwoWorkspaces();
    const marker = "TENANT_A_SECRET_MARKER";
    writeFileSync(join(workspaceA, ".amc", "tenant-marker.txt"), marker);

    const port = await pickFreePort();
    // x-forwarded-proto marks cookies Secure only from a trusted proxy that forwarded the request (LIVE-RUNTIME-20, SR-1):
    // one hop, loopback named as the proxy.
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port,
      defaultWorkspaceId: "ws-a",
      trustedProxyHops: 1,
      trustedProxyCidrs: ["127.0.0.1/32"]
    });

    try {
      const hostLogin = await httpRaw({
        url: `http://127.0.0.1:${port}/host/api/login`,
        method: "POST",
        body: { username: "admin", password: "admin-pass-123", ...hostFixtureLogin(hostDir) },
        headers: { "x-forwarded-proto": "https", "x-forwarded-for": "127.0.0.1" }
      });
      expect(hostLogin.status).toBe(200);
      const hostCookie = Array.isArray(hostLogin.headers["set-cookie"])
        ? hostLogin.headers["set-cookie"][0] ?? ""
        : String(hostLogin.headers["set-cookie"] ?? "");
      expect(hostCookie).toContain("amc_host_session=");
      expect(hostCookie).toContain("; Secure;");

      const hostWorkspaces = await httpRaw({
        url: `http://127.0.0.1:${port}/host/api/workspaces`,
        method: "GET",
        cookie: hostCookie
      });
      expect(hostWorkspaces.status).toBe(200);
      expect(hostWorkspaces.body).toContain("\"workspaceId\":\"ws-a\"");
      expect(hostWorkspaces.body).toContain("\"workspaceId\":\"ws-b\"");

      const workspaceLogin = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/api/login`,
        method: "POST",
        body: { username: "viewerb", password: "viewer-pass-123" },
        headers: { "x-forwarded-proto": "https", "x-forwarded-for": "127.0.0.1" }
      });
      expect(workspaceLogin.status).toBe(200);
      const wsCookie = Array.isArray(workspaceLogin.headers["set-cookie"])
        ? workspaceLogin.headers["set-cookie"][0] ?? ""
        : String(workspaceLogin.headers["set-cookie"] ?? "");
      expect(wsCookie).toContain("Path=/w/ws-b");
      expect(wsCookie).toContain("; Secure;");

      const forbidden = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/api/status`,
        method: "GET",
        cookie: wsCookie
      });
      expect([401, 403]).toContain(forbidden.status);

      const traversal = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/api/../../workspaces/ws-a/.amc/tenant-marker.txt`,
        method: "GET",
        cookie: wsCookie
      });
      expect(traversal.status).toBeGreaterThanOrEqual(400);
      expect(traversal.body.includes(marker)).toBe(false);

      const onlyB = listAccessibleWorkspaces(hostDir, "viewerb");
      expect(onlyB.map((row) => row.workspaceId)).toEqual(["ws-b"]);
      expect(readFileSync(join(workspaceB, ".amc", "amc.config.yaml"), "utf8")).toContain("trustBoundaryMode");
    } finally {
      await host.close();
    }
  }, 30_000);

  test("workspace sessions fail closed after membership or user authority changes", async () => {
    const { hostDir } = setupHostWithTwoWorkspaces();
    const port = await pickFreePort();
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port,
      defaultWorkspaceId: "ws-a"
    });

    try {
      const login = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/api/login`,
        method: "POST",
        body: { username: "viewerb", password: "viewer-pass-123" }
      });
      const sessionCookie = Array.isArray(login.headers["set-cookie"])
        ? login.headers["set-cookie"][0] ?? ""
        : String(login.headers["set-cookie"] ?? "");
      expect((await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/api/status`,
        method: "GET",
        cookie: sessionCookie
      })).status).toBe(200);

      revokeMembershipRole({
        hostDir,
        username: "viewerb",
        workspaceId: "ws-b",
        role: "VIEWER"
      });
      expect((await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/api/status`,
        method: "GET",
        cookie: sessionCookie
      })).status).toBe(401);

      grantMembership({
        hostDir,
        username: "viewerb",
        workspaceId: "ws-b",
        role: "VIEWER"
      });
      const secondLogin = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/api/login`,
        method: "POST",
        body: { username: "viewerb", password: "viewer-pass-123" }
      });
      const secondCookie = Array.isArray(secondLogin.headers["set-cookie"])
        ? secondLogin.headers["set-cookie"][0] ?? ""
        : String(secondLogin.headers["set-cookie"] ?? "");
      disableHostUser(hostDir, "viewerb");
      expect((await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/api/status`,
        method: "GET",
        cookie: secondCookie
      })).status).toBe(401);
    } finally {
      await host.close();
    }
  }, 30_000);

  test("workspace proxy preserves viewer RBAC and logout revokes the tracked session", async () => {
    const { hostDir, workspaceB } = setupHostWithTwoWorkspaces();
    const intent = new ToolHubService(workspaceB).createIntent({
      initiator: "test-operator",
      agentId: "default",
      toolName: "process.spawn",
      args: { binary: "node", argv: ["-v"] },
      requestedMode: "EXECUTE"
    });
    if (!intent.approvalRequestId) throw new Error("expected approval request");
    const port = await pickFreePort();
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port,
      defaultWorkspaceId: "ws-a"
    });

    try {
      const login = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/api/login`,
        method: "POST",
        body: { username: "viewerb", password: "viewer-pass-123" }
      });
      expect(login.status).toBe(200);
      const sessionCookie = Array.isArray(login.headers["set-cookie"])
        ? login.headers["set-cookie"][0] ?? ""
        : String(login.headers["set-cookie"] ?? "");

      // Supply valid browser proof so this remains a test of VIEWER role refusal.
      const me = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/auth/me`,
        method: "GET",
        cookie: sessionCookie
      });
      expect(me.status).toBe(200);
      const identity = JSON.parse(me.body) as { nativeCsrfToken?: unknown };
      if (typeof identity.nativeCsrfToken !== "string") throw new Error("authenticated workspace did not return native CSRF proof");
      const decision = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/approvals/requests/${encodeURIComponent(intent.approvalRequestId)}/decide`,
        method: "POST",
        cookie: sessionCookie,
        headers: {
          origin: `http://127.0.0.1:${port}`,
          [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE,
          [NATIVE_CSRF_HEADER]: identity.nativeCsrfToken
        },
        body: { decision: "APPROVE_EXECUTE", reason: "viewer must not approve" }
      });
      expect(decision.status).toBe(403);
      expect(decision.body).toContain("requires role");
      expect(getApprovalInboxItem({
        workspace: workspaceB,
        agentId: "default",
        approvalRequestId: intent.approvalRequestId
      }).decisions).toHaveLength(0);

      const logout = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/api/logout`,
        method: "POST",
        cookie: sessionCookie
      });
      expect(logout.status).toBe(200);
      expect((await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/api/status`,
        method: "GET",
        cookie: sessionCookie
      })).status).toBe(401);
    } finally {
      await host.close();
    }
  }, 30_000);

  test("default-workspace aliases redirect into the authenticated workspace namespace", async () => {
    const { hostDir } = setupHostWithTwoWorkspaces();
    const port = await pickFreePort();
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port,
      defaultWorkspaceId: "ws-a"
    });

    try {
      const apiAlias = await httpRaw({
        url: `http://127.0.0.1:${port}/api/status?source=alias`,
        method: "GET"
      });
      const consoleAlias = await httpRaw({
        url: `http://127.0.0.1:${port}/console/assets/app.js`,
        method: "GET"
      });
      const unauthenticatedTarget = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/api/status`,
        method: "GET"
      });

      expect(apiAlias.status).toBe(307);
      expect(String(apiAlias.headers.location ?? "")).toBe("/w/ws-a/api/status?source=alias");
      expect(consoleAlias.status).toBe(307);
      expect(String(consoleAlias.headers.location ?? "")).toBe("/w/ws-a/console/assets/app.js");
      expect(unauthenticatedTarget.status).toBe(401);
    } finally {
      await host.close();
    }
  }, 30_000);

  test("lease workspace mismatch is denied and audited only in requested workspace", async () => {
    const { hostDir, workspaceA, workspaceB } = setupHostWithTwoWorkspaces();
    const port = await pickFreePort();
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port,
      defaultWorkspaceId: "ws-a"
    });

    try {
      const lease = issueLeaseForCli({
        workspace: workspaceA,
        workspaceId: "ws-a",
        agentId: "default",
        ttl: "30m",
        scopes: "gateway:llm,toolhub:intent,toolhub:execute,governor:check,receipt:verify",
        routes: "/openai",
        models: "gpt-*",
        rpm: 60,
        tpm: 200000
      }).token;

      const response = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/api/toolhub/intent`,
        method: "POST",
        lease,
        body: {
          agentId: "default",
          toolName: "git.status",
          requestedMode: "SIMULATE",
          args: {}
        }
      });
      expect(response.status).toBe(403);

      const ledgerA = openLedger(workspaceA);
      const ledgerB = openLedger(workspaceB);
      const eventsA = ledgerA.getAllEvents();
      const eventsB = ledgerB.getAllEvents();
      ledgerA.close();
      ledgerB.close();
      const suspiciousInA = eventsA.filter((row) => {
        try {
          const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
          return meta.auditType === "SUSPICIOUS_WORKSPACE_OVERRIDE_ATTEMPT";
        } catch {
          return false;
        }
      });
      const suspiciousInB = eventsB.filter((row) => {
        try {
          const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
          return meta.auditType === "SUSPICIOUS_WORKSPACE_OVERRIDE_ATTEMPT";
        } catch {
          return false;
        }
      });
      expect(suspiciousInA.length).toBe(0);
      expect(suspiciousInB.length).toBeGreaterThan(0);
    } finally {
      await host.close();
    }
  }, 30_000);

  test("workspace readiness fails independently while host readiness remains available", async () => {
    const { hostDir, workspaceA, workspaceB } = setupHostWithTwoWorkspaces();
    writeFileSync(join(workspaceB, ".amc", "trust.yaml"), "tampered: true\n");

    const port = await pickFreePort();
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port,
      defaultWorkspaceId: "ws-a"
    });

    try {
      // Per-workspace readiness needs a signed-in host user (LIVE-RUNTIME-09); anonymous callers get a summary only.
      const hostLogin = await httpRaw({
        url: `http://127.0.0.1:${port}/host/api/login`,
        method: "POST",
        body: { username: "admin", password: "admin-pass-123", ...hostFixtureLogin(hostDir) }
      });
      const setCookie = hostLogin.headers["set-cookie"];
      const cookie = String(Array.isArray(setCookie) ? setCookie[0] : setCookie ?? "").split(";", 1)[0];
      const readyA = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/readyz`,
        method: "GET",
        cookie
      });
      const readyB = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/readyz`,
        method: "GET",
        cookie
      });
      const hostReady = await httpRaw({
        url: `http://127.0.0.1:${port}/readyz`,
        method: "GET",
        cookie
      });

      expect(readyA.status).toBe(200);
      expect(readyB.status).toBe(503);
      if (hostReady.status !== 200) {
        // Host returns 503 when any workspace is not ready — ws-b is tampered
      }
      // Host readiness is 503 because ws-b is tampered, but the response body shows the breakdown
      expect(hostReady.status).toBe(503);
      expect(hostReady.body).toContain("\"workspaceId\":\"ws-b\"");
      expect(hostReady.body).toContain("\"ready\":false");
    } finally {
      await host.close();
    }
  }, 30_000);

  test("workspace console requires host/workspace session and still serves relative assets", async () => {
    const { hostDir } = setupHostWithTwoWorkspaces();
    const port = await pickFreePort();
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port,
      defaultWorkspaceId: "ws-a"
    });

    try {
      const hostConsole = await httpRaw({
        url: `http://127.0.0.1:${port}/host/console/host.html`,
        method: "GET"
      });
      const deniedWorkspaceConsole = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/console`,
        method: "GET"
      });
      const hostLogin = await httpRaw({
        url: `http://127.0.0.1:${port}/host/api/login`,
        method: "POST",
        body: {
          username: "admin",
          password: "admin-pass-123", ...hostFixtureLogin(hostDir)
        }
      });
      expect(hostLogin.status).toBe(200);
      const hostCookie = Array.isArray(hostLogin.headers["set-cookie"])
        ? hostLogin.headers["set-cookie"][0] ?? ""
        : String(hostLogin.headers["set-cookie"] ?? "");

      const workspaceBootstrap = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/console`,
        method: "GET",
        cookie: hostCookie
      });
      expect(workspaceBootstrap.status).toBe(302);
      expect(String(workspaceBootstrap.headers.location ?? "")).toBe(`/w/ws-a/console/`);
      const workspaceCookie = Array.isArray(workspaceBootstrap.headers["set-cookie"])
        ? workspaceBootstrap.headers["set-cookie"][0] ?? ""
        : String(workspaceBootstrap.headers["set-cookie"] ?? "");
      const combinedCookie = `${hostCookie.split(";")[0] ?? ""}; ${workspaceCookie.split(";")[0] ?? ""}`;

      const workspaceConsole = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/console/`,
        method: "GET",
        cookie: combinedCookie
      });
      const workspaceJs = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/console/assets/app.js`,
        method: "GET",
        cookie: combinedCookie
      });

      expect(hostConsole.status).toBe(200);
      expect(deniedWorkspaceConsole.status).toBe(401);
      expect(workspaceConsole.status).toBe(200);
      expect(workspaceConsole.body.includes('href="/console')).toBe(false);
      expect(workspaceConsole.body.includes('src="/console')).toBe(false);
      expect(workspaceJs.status).toBe(200);
      expect(workspaceJs.body.includes("https://cdn")).toBe(false);
    } finally {
      await host.close();
    }
  }, 30_000);

  test("host portfolio opens a workspace with a scoped session for an owner or viewer, not an outsider", async () => {
    const { hostDir } = setupHostWithTwoWorkspaces();
    createHostUser({ hostDir, username: "ownerb", password: "owner-pass-123", isHostAdmin: false });
    grantMembership({ hostDir, username: "ownerb", workspaceId: "ws-b", role: "OWNER" });
    const host = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: 0 });
    try {
      const base = `http://127.0.0.1:${host.port}`;
      const openPath = "/host/api/workspaces/ws-b/open";
      const script = await httpRaw({ url: base + "/host/console/assets/host.js", method: "GET" });
      expect(script.body).toContain("link.href = '/host/api/workspaces/'");
      expect((await httpRaw({ url: base + openPath, method: "GET" })).status).toBe(401);

      for (const [username, password, role] of [
        ["ownerb", "owner-pass-123", "OWNER"],
        ["viewerb", "viewer-pass-123", "VIEWER"]
      ] as const) {
        const login = await httpRaw({ url: base + "/host/api/login", method: "POST", body: { username, password, ...hostFixtureLogin(hostDir, username) } });
        expect(login.status).toBe(200);
        const hostSession = (login.headers["set-cookie"] as string[]).find((cookie) => cookie.startsWith("amc_host_session="))!;
        expect(hostSession).toContain("Path=/host;");
        const cookie = hostSession.split(";")[0];
        const workspace = await httpRaw({ url: base + openPath, method: "GET", cookie });
        expect(workspace.status).toBe(302);
        expect(workspace.headers.location).toBe("/w/ws-b/console/");
        const workspaceSession = (workspace.headers["set-cookie"] as string[])[0]!;
        expect(workspaceSession).toContain("Path=/w/ws-b;");
        const workspaceCookie = workspaceSession.split(";")[0];
        const console = await httpRaw({ url: base + workspace.headers.location, method: "GET", cookie: workspaceCookie });
        expect(console.status).toBe(200);
        const me = await httpRaw({ url: base + "/w/ws-b/auth/me", method: "GET", cookie: workspaceCookie });
        expect(me.status).toBe(200);
        expect(JSON.parse(me.body)).toMatchObject({ username, roles: role === "OWNER" ? ["OWNER", "APPROVER"] : ["VIEWER"] });

        const forbidden = await httpRaw({ url: base + "/host/api/workspaces/ws-a/open", method: "GET", cookie });
        expect(forbidden.status).toBe(403);
        expect(JSON.parse(forbidden.body)).toMatchObject({ error: "membership required" });
        expect(forbidden.headers["set-cookie"]).toBeUndefined();
      }
    } finally {
      await host.close();
    }
  }, 30_000);

  test("signed-out workspace visitors can load the login page and assets but not private data", async () => {
    const { hostDir } = setupHostWithTwoWorkspaces();
    const host = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: 0 });
    try {
      const base = `http://127.0.0.1:${host.port}/w/ws-a`;
      const login = await httpRaw({ url: base + "/console/login", method: "GET" });
      expect(login.status).toBe(200);
      expect(login.body).toContain('data-page="login"');
      expect(login.headers["set-cookie"]).toBeUndefined();
      const app = await httpRaw({ url: base + "/console/assets/app.js", method: "GET" });
      expect(app.status).toBe(200);
      expect(app.headers["content-type"]).toContain("application/javascript");
      const worker = await httpRaw({ url: base + "/console/assets/sw.js", method: "GET" });
      expect(worker.headers["service-worker-allowed"]).toBe("/w/ws-a/console/");
      for (const path of ["/auth/me", "/console/snapshot", "/api/v1/agents"]) {
        expect((await httpRaw({ url: base + path, method: "GET" })).status).toBe(401);
      }
    } finally {
      await host.close();
    }
  }, 30_000);

  test("fresh password-only hosts accept auth session aliases without exposing SSO or SCIM", async () => {
    const { hostDir } = setupHostWithTwoWorkspaces();
    const host = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: 0 });
    try {
      const base = `http://127.0.0.1:${host.port}/host/api/auth`;
      expect((await httpRaw({ url: base + "/me", method: "GET" })).status).toBe(401);
      const login = await httpRaw({
        url: base + "/login", method: "POST", body: { username: "viewerb", password: "viewer-pass-123" }
      });
      expect(login.status).toBe(200);
      const cookie = (login.headers["set-cookie"] as string[]).find((value) => value.startsWith("amc_host_session="))!.split(";")[0];
      const me = await httpRaw({ url: base + "/me", method: "GET", cookie });
      expect(me.status).toBe(200);
      expect(JSON.parse(me.body)).toMatchObject({ authMode: "LEGACY", user: { username: "viewerb", isHostAdmin: false } });
      const logout = await httpRaw({ url: base + "/logout", method: "POST", cookie });
      expect(logout.status).toBe(200);
      expect(logout.headers["set-cookie"]).toContainEqual(expect.stringMatching(/^amc_host_session=; .*Max-Age=0/));
      expect((await httpRaw({ url: base + "/providers", method: "GET" })).status).toBe(503);
      expect((await httpRaw({ url: `http://127.0.0.1:${host.port}/host/scim/v2/Users`, method: "GET" })).status).toBe(503);
    } finally {
      await host.close();
    }
  }, 30_000);

  test("explicit local demo mode lets the desktop launcher bootstrap the default workspace console", async () => {
    const { hostDir } = setupHostWithTwoWorkspaces();
    const port = await pickFreePort();
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port,
      defaultWorkspaceId: "ws-a",
      allowLocalDemoWorkspace: true
    });

    try {
      const defaultConsoleBootstrap = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/console`,
        method: "GET"
      });
      expect(defaultConsoleBootstrap.status).toBe(302);
      expect(String(defaultConsoleBootstrap.headers.location ?? "")).toBe(`/w/ws-a/console/`);
      const workspaceCookie = Array.isArray(defaultConsoleBootstrap.headers["set-cookie"])
        ? defaultConsoleBootstrap.headers["set-cookie"][0] ?? ""
        : String(defaultConsoleBootstrap.headers["set-cookie"] ?? "");
      expect(workspaceCookie).toContain("amc_session=");
      expect(workspaceCookie).toContain("Path=/w/ws-a");

      const defaultConsole = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/console/`,
        method: "GET",
        cookie: workspaceCookie
      });
      const defaultConsoleJs = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/console/assets/app.js`,
        method: "GET",
        cookie: workspaceCookie
      });
      const browserLikeConsoleJs = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/console/assets/app.js`,
        method: "GET",
        cookie: workspaceCookie,
        headers: {
          origin: `http://127.0.0.1:${port}`,
          referer: `http://127.0.0.1:${port}/w/ws-a/console/`
        }
      });
      const apiWithCookie = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/api/status`,
        method: "GET",
        cookie: workspaceCookie
      });
      const directApiWithoutCookie = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/api/status`,
        method: "GET"
      });
      const quickscoreQuestions = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/api/v1/score/quickscore/questions`,
        method: "GET"
      });
      const nonDefaultConsole = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-b/console`,
        method: "GET"
      });
      // 2026-11-14: the router forwarded only the path, so every workspace API read lost its query (Policy Packs
      // answered "actionClass query parameter is required" although the page sent it).
      const withQuery = await httpRaw({
        url: `http://127.0.0.1:${port}/w/ws-a/api/v1/policy/action/evidence-logic?actionClass=DEPLOY`,
        method: "GET",
        cookie: workspaceCookie
      });
      expect(withQuery.body).not.toContain("actionClass query parameter is required");

      expect(defaultConsole.status).toBe(200);
      expect(defaultConsole.body).toContain("Home · Compass Console");
      expect(defaultConsole.body).not.toContain("missing workspace session");
      expect(defaultConsoleJs.status).toBe(200);
      expect(defaultConsoleJs.body).toContain("Desktop app");
      expect(browserLikeConsoleJs.status).toBe(200);
      expect(browserLikeConsoleJs.body).toContain("Desktop app");
      expect(apiWithCookie.status).toBe(200);
      expect(apiWithCookie.body).not.toContain("missing or invalid token");
      expect(directApiWithoutCookie.status).toBe(200);
      expect(directApiWithoutCookie.body).not.toContain("missing or invalid token");
      expect(quickscoreQuestions.status).toBe(200);
      expect(quickscoreQuestions.body).toContain("AMC-1.1");
      expect(nonDefaultConsole.status).toBe(401);
    } finally {
      await host.close();
    }
  }, 30_000);

  test("local demo workspace refuses non-loopback exposure", async () => {
    const { hostDir } = setupHostWithTwoWorkspaces();
    const port = await pickFreePort();
    const attempt = startWorkspaceRouter({
      hostDir,
      host: "0.0.0.0",
      port,
      defaultWorkspaceId: "ws-a",
      allowLocalDemoWorkspace: true
    }).then(async (runtime) => {
      await runtime.close();
      return runtime;
    });

    await expect(attempt).rejects.toThrow(/loopback/i);
  });

  test("host-mode Studio startup isolates its demo vault and repairs a partial default workspace", async () => {
    const originalPassphrase = process.env.AMC_VAULT_PASSPHRASE;
    process.env.AMC_VAULT_PASSPHRASE = "ambient-real-vault-passphrase";
    const hostDir = newDir("amc-partial-demo-host-");
    initHostDb(hostDir);
    createWorkspaceRecord({ hostDir, workspaceId: "demo", name: "Demo Workspace" });
    const port = await pickFreePort();
    const runtime = await runStudioForeground({
      workspace: newDir("amc-demo-shell-workspace-"),
      hostDir,
      defaultWorkspaceId: "demo",
      allowLocalDemoWorkspace: true,
      apiHost: "127.0.0.1",
      apiPort: port
    });

    try {
      const bootstrap = await httpRaw({
        url: `http://127.0.0.1:${port}/w/demo/console`,
        method: "GET"
      });
      const workspaceCookie = Array.isArray(bootstrap.headers["set-cookie"])
        ? bootstrap.headers["set-cookie"][0] ?? ""
        : String(bootstrap.headers["set-cookie"] ?? "");
      const consolePage = await httpRaw({
        url: `http://127.0.0.1:${port}/w/demo/console/`,
        method: "GET",
        cookie: workspaceCookie
      });

      expect(bootstrap.status).toBe(302);
      expect(String(bootstrap.headers.location ?? "")).toBe(`/w/demo/console/`);
      expect(process.env.AMC_VAULT_PASSPHRASE).not.toBe("ambient-real-vault-passphrase");
      expect(process.env.AMC_VAULT_PASSPHRASE).toBe(readFileSync(join(hostDir, "demo-vault-passphrase"), "utf8").trim());
      expect(readFileSync(join(hostWorkspaceDir(hostDir, "demo"), ".amc", "amc.config.yaml"), "utf8")).toContain("trustBoundaryMode");
      expect(consolePage.status).toBe(200);
      expect(consolePage.body).toContain("Home · Compass Console");
    } finally {
      await runtime.stop();
      if (typeof originalPassphrase === "string") {
        process.env.AMC_VAULT_PASSPHRASE = originalPassphrase;
      } else {
        delete process.env.AMC_VAULT_PASSPHRASE;
      }
    }
  }, 30_000);

  test("host migrate imports single-workspace repo into host mode and preserves signatures", () => {
    process.env.AMC_VAULT_PASSPHRASE = "migrate-passphrase";
    const single = newDir("amc-single-src-");
    initWorkspace({ workspacePath: single, trustBoundaryMode: "isolated" });

    const hostDir = newDir("amc-host-migrate-");
    initHostDb(hostDir);
    createHostUser({
      hostDir,
      username: "migrator",
      password: "migrate-pass-123",
      isHostAdmin: true
    });

    const migrated = hostMigrateCli({
      fromWorkspaceDir: single,
      hostDir,
      workspaceId: "migrated",
      move: false,
      username: "migrator",
      workspaceName: "Migrated Workspace"
    });
    const record = getWorkspaceRecord(hostDir, "migrated");
    const memberships = listAccessibleWorkspaces(hostDir, "migrator");

    expect(migrated.workspaceId).toBe("migrated");
    expect(record?.status).toBe("ACTIVE");
    expect(readFileSync(join(migrated.workspaceDir, ".amc", "trust.yaml"), "utf8").length).toBeGreaterThan(0);
    expect(memberships.map((row) => row.workspaceId)).toContain("migrated");
  }, 30_000);

  test("lease-auth agents cannot access host endpoints", async () => {
    const { hostDir, workspaceA } = setupHostWithTwoWorkspaces();
    const port = await pickFreePort();
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port,
      defaultWorkspaceId: "ws-a"
    });

    try {
      const lease = issueLeaseForCli({
        workspace: workspaceA,
        workspaceId: "ws-a",
        agentId: "default",
        ttl: "30m",
        scopes: "gateway:llm",
        routes: "/openai",
        models: "gpt-*",
        rpm: 60,
        tpm: 200000
      }).token;
      const denied = await httpRaw({
        url: `http://127.0.0.1:${port}/host/api/workspaces`,
        method: "GET",
        lease
      });
      expect(denied.status).toBe(403);
    } finally {
      await host.close();
    }
  }, 30_000);
});
