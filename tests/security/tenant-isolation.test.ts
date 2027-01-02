import { hostFixtureLogin } from "../helpers/ownerFactor.js";
import { createServer, request as httpRequest } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { issueLeaseForCli } from "../../src/leases/leaseCli.js";
import { openLedger } from "../../src/ledger/ledger.js";
import {
  createHostUser,
  createWorkspaceRecord,
  grantMembership,
  initHostDb,
  listHostUsers,
  rolesForUserIdInWorkspace
} from "../../src/workspaces/hostDb.js";
import { hostWorkspaceDir } from "../../src/workspaces/workspacePaths.js";
import { startWorkspaceRouter } from "../../src/workspaces/workspaceRouter.js";
import { ROUTER_SECRET_HEADER } from "../../src/studio/routerSecret.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";

// T-094: every spawn of the AMC CLI entry is recorded and faked, so no test here runs the real CLI (with the guard
// removed, a bridged `host membership grant` would really write the host database). Other spawns pass through.
const cliSpawns = vi.hoisted(() => ({ argv: [] as string[][] }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const spawn = ((command: string, args?: readonly string[], options?: object) => {
    const argv = [...(args ?? [])];
    if (!argv.some((arg) => /dist[\\/]cli\.js$/.test(arg))) return actual.spawn(command, argv, options ?? {});
    cliSpawns.argv.push(argv);
    const child = Object.assign(new EventEmitter(), { stdout: null, stderr: null });
    setImmediate(() => child.emit("error", new Error("CLI spawn stubbed by tenant-isolation test")));
    return child;
  }) as typeof actual.spawn;
  return { ...actual, spawn, default: { ...actual, spawn } };
});

const tempRoots: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

async function pickFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
  const address = server.address();
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  if (!address || typeof address === "string") {
    throw new Error("failed to allocate port");
  }
  return address.port;
}

async function httpCall(params: {
  url: string;
  method: "GET" | "POST";
  body?: unknown;
  cookie?: string;
  lease?: string;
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
          ...(params.lease ? { "x-amc-lease": params.lease } : {})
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

function setupTenantHost(): {
  hostDir: string;
  workspaceA: string;
  workspaceB: string;
} {
  process.env.AMC_VAULT_PASSPHRASE = "tenant-isolation-passphrase";
  const hostDir = tempDir("amc-tenant-isolation-");
  initHostDb(hostDir);
  createHostUser({
    hostDir,
    username: "admin",
    password: "admin-pass-123",
    isHostAdmin: true
  });
  createHostUser({
    hostDir,
    username: "usera",
    password: "usera-pass-123",
    isHostAdmin: false
  });
  createWorkspaceRecord({
    hostDir,
    workspaceId: "ws-a",
    name: "Workspace A"
  });
  createWorkspaceRecord({
    hostDir,
    workspaceId: "ws-b",
    name: "Workspace B"
  });
  const workspaceA = hostWorkspaceDir(hostDir, "ws-a");
  const workspaceB = hostWorkspaceDir(hostDir, "ws-b");
  initWorkspace({ workspacePath: workspaceA, trustBoundaryMode: "isolated" });
  initWorkspace({ workspacePath: workspaceB, trustBoundaryMode: "isolated" });
  grantMembership({
    hostDir,
    username: "usera",
    workspaceId: "ws-a",
    role: "VIEWER"
  });
  return {
    hostDir,
    workspaceA,
    workspaceB
  };
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

describe("tenant isolation security", () => {
  test("unauthenticated tenant requests cannot reach workspace API data paths", async () => {
    const { hostDir } = setupTenantHost();
    const port = await pickFreePort();
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port,
      defaultWorkspaceId: "ws-a"
    });
    try {
      const denied = await httpCall({
        url: `http://127.0.0.1:${port}/w/ws-b/api/v1/watch/receipts/default?limit=1`,
        method: "GET"
      });
      expect(denied.status).toBe(401);
      expect(denied.body).toContain("missing workspace session");
    } finally {
      await host.close();
    }
  }, 40_000);

  test("lease workspace mismatch is blocked and audited in requested workspace only", async () => {
    const { hostDir, workspaceA, workspaceB } = setupTenantHost();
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
        scopes: "gateway:llm,toolhub:intent,toolhub:execute",
        routes: "/openai",
        models: "gpt-*",
        rpm: 60,
        tpm: 200000
      }).token;
      const denied = await httpCall({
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
      expect(denied.status).toBe(403);
      expect(denied.body).toContain("lease workspace mismatch");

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
  }, 40_000);

  test("workspace session tokens cannot be replayed across tenants", async () => {
    const { hostDir } = setupTenantHost();
    const port = await pickFreePort();
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port,
      defaultWorkspaceId: "ws-a"
    });
    try {
      const login = await httpCall({
        url: `http://127.0.0.1:${port}/w/ws-a/api/login`,
        method: "POST",
        body: {
          username: "usera",
          password: "usera-pass-123"
        }
      });
      expect(login.status).toBe(200);
      const wsACookie = Array.isArray(login.headers["set-cookie"])
        ? login.headers["set-cookie"][0] ?? ""
        : String(login.headers["set-cookie"] ?? "");
      const replay = await httpCall({
        url: `http://127.0.0.1:${port}/w/ws-b/api/v1/watch/status`,
        method: "GET",
        cookie: wsACookie
      });
      expect(replay.status).toBe(401);
      expect(replay.body).toContain("missing workspace session");
    } finally {
      await host.close();
    }
  }, 40_000);
});

/* T-094: in host mode one process serves every workspace, so the Studio CLI bridge and the two fixed-command score
   routes do not exist behind the host router, for any role. */
function cookieOf(response: { headers: Record<string, string | string[] | undefined> }): string {
  const raw = response.headers["set-cookie"];
  return (Array.isArray(raw) ? raw[0] ?? "" : String(raw ?? "")).split(";")[0] ?? "";
}

async function hostWithMembers(): Promise<{ hostDir: string; port: number; close: () => Promise<void> }> {
  const { hostDir } = setupTenantHost();
  createHostUser({ hostDir, username: "opa", password: "opa-pass-12345", isHostAdmin: false });
  createHostUser({ hostDir, username: "owna", password: "owna-pass-12345", isHostAdmin: false });
  grantMembership({ hostDir, username: "opa", workspaceId: "ws-a", role: "OPERATOR" });
  grantMembership({ hostDir, username: "owna", workspaceId: "ws-a", role: "OWNER" });
  const port = await pickFreePort();
  const host = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port, defaultWorkspaceId: "ws-a" });
  return { hostDir, port, close: () => host.close() };
}

async function signIn(hostDir: string, port: number, username: string, password: string): Promise<string> {
  const login = await httpCall({ url: `http://127.0.0.1:${port}/w/ws-a/api/login`, method: "POST", body: { username, password, ...hostFixtureLogin(hostDir, username) } });
  expect(login.status, `${username} signs in to ws-a`).toBe(200);
  return cookieOf(login);
}

const BRIDGE_ROUTES = [
  { method: "POST" as const, path: "cli/validate", body: { command: "version" } },
  { method: "GET" as const, path: "cli/commands" },
  { method: "POST" as const, path: "cli/exec", body: { command: "version" } },
  { method: "POST" as const, path: "cli/batch", body: { commands: [{ command: "version" }] } }
];
const SIGNERS = [
  { username: "opa", password: "opa-pass-12345", label: "OPERATOR of ws-a" },
  { username: "owna", password: "owna-pass-12345", label: "OWNER of ws-a" },
  { username: "admin", password: "admin-pass-123", label: "host administrator" }
];

describe("host mode has no workspace CLI routes", () => {
  afterEach(() => { cliSpawns.argv.length = 0; });

  test("the four bridge routes answer 404 for OPERATOR, OWNER and host admin, in both router path forms, like a made-up path", async () => {
    const host = await hostWithMembers();
    try {
      for (const signer of SIGNERS) {
        const cookie = await signIn(host.hostDir, host.port, signer.username, signer.password);
        for (const prefix of ["/w/ws-a/api/", "/w/ws-a/"]) {
          const unknown = await httpCall({ url: `http://127.0.0.1:${host.port}${prefix}made-up-route`, method: "POST", body: {}, cookie });
          expect(unknown.status).toBe(404);
          for (const route of BRIDGE_ROUTES) {
            const answer = await httpCall({ url: `http://127.0.0.1:${host.port}${prefix}${route.path}`, method: route.method, body: route.body, cookie });
            expect({ status: answer.status, body: answer.body }, `${signer.label}: ${route.method} ${prefix}${route.path}`)
              .toEqual({ status: unknown.status, body: unknown.body });
          }
        }
      }
      expect(cliSpawns.argv).toEqual([]);
    } finally {
      await host.close();
    }
  }, 120_000);

  // The bridge handlers match exact paths, so these spellings miss them with or without the guard: this test pins that
  // no spelling reaches a handler; it is not a mutation check of the guard (the test above and the next one are).
  test("other spellings of the bridge paths reach no bridge handler and spawn nothing", async () => {
    const host = await hostWithMembers();
    try {
      const cookie = await signIn(host.hostDir, host.port, "owna", "owna-pass-12345");
      const base = `http://127.0.0.1:${host.port}`;
      const unknown = await httpCall({ url: `${base}/w/ws-a/api/made-up-route`, method: "POST", body: {}, cookie });
      const spellings = [
        "/w/ws-a/api/cli/validate/", "/w/ws-a/cli/exec/", "/w/ws-a/api//cli/validate", "/w/ws-a//cli/exec",
        "/w/ws-a/api/CLI/validate", "/w/ws-a/CLI/exec", "/w/ws-a/api/cli%2Fvalidate", "/w/ws-a/cli%2fexec",
        "/w/ws-a/api/cli", "/w/ws-a/cli"
      ];
      for (const path of spellings) {
        const answer = await httpCall({ url: `${base}${path}`, method: "POST", body: { command: "version" }, cookie });
        expect({ status: answer.status, body: answer.body }, path).toEqual({ status: unknown.status, body: unknown.body });
      }
      for (const path of ["/w/ws-a/api/v1/cli/exec", "/w/ws-a/api/v1/cli/validate"]) {
        const answer = await httpCall({ url: `${base}${path}`, method: "POST", body: { command: "version" }, cookie });
        // The /api/v1 delegation names the path and a request id in its own not-found answer, so compare its shape.
        expect({ status: answer.status, error: JSON.parse(answer.body).error }, path)
          .toEqual({ status: 404, error: `API route not found: POST ${path.slice("/w/ws-a".length)}` });
      }
      expect(cliSpawns.argv).toEqual([]);
    } finally {
      await host.close();
    }
  }, 120_000);

  test("an OWNER of ws-a cannot grant itself ws-b or add a host user through the bridge; the host database is unchanged", async () => {
    const host = await hostWithMembers();
    try {
      const cookie = await signIn(host.hostDir, host.port, "owna", "owna-pass-12345");
      const owner = listHostUsers(host.hostDir).find((user) => user.username === "owna")!;
      const usersBefore = listHostUsers(host.hostDir);
      const rolesBefore = rolesForUserIdInWorkspace({ hostDir: host.hostDir, userId: owner.userId, workspaceId: "ws-b" });
      const requests = [
        { command: "host membership grant --dir ../.. --username owna --workspace ws-b --role OWNER" },
        { command: "host user add --dir ../.. --username intruder --password-file ./pw.txt --host-admin" }
      ];
      for (const body of requests) {
        for (const path of ["/w/ws-a/api/cli/exec", "/w/ws-a/cli/exec"]) {
          const answer = await httpCall({ url: `http://127.0.0.1:${host.port}${path}`, method: "POST", body, cookie });
          expect(answer.status, `${path}: ${body.command}`).toBe(404);
        }
        const batch = await httpCall({ url: `http://127.0.0.1:${host.port}/w/ws-a/api/cli/batch`, method: "POST", body: { commands: [body] }, cookie });
        expect(batch.status, `batch: ${body.command}`).toBe(404);
      }
      // The 404s and the empty spawn list carry the mutation check. The CLI spawn is stubbed, so the host-database reads
      // below cannot change in this test; they record that nothing else wrote it.
      expect(cliSpawns.argv).toEqual([]);
      expect(rolesBefore).toEqual([]);
      expect(rolesForUserIdInWorkspace({ hostDir: host.hostDir, userId: owner.userId, workspaceId: "ws-b" })).toEqual([]);
      expect(listHostUsers(host.hostDir)).toEqual(usersBefore);
    } finally {
      await host.close();
    }
  }, 120_000);

  test("the onboarding run and the full score answer 404 with the host-mode sentence for OWNER and OPERATOR, and spawn nothing", async () => {
    const host = await hostWithMembers();
    try {
      for (const signer of SIGNERS.slice(0, 2)) {
        const cookie = await signIn(host.hostDir, host.port, signer.username, signer.password);
        for (const path of ["/w/ws-a/api/onboarding/run", "/w/ws-a/api/agents/default/full-score", "/w/ws-a/agents/default/full-score"]) {
          const answer = await httpCall({ url: `http://127.0.0.1:${host.port}${path}`, method: "POST", body: {}, cookie });
          expect(answer.status, `${signer.label}: ${path}`).toBe(404);
          expect(JSON.parse(answer.body).error, `${signer.label}: ${path}`).toMatch(/not available in host mode.*terminal in the workspace folder/);
        }
      }
      expect(cliSpawns.argv).toEqual([]);
    } finally {
      await host.close();
    }
  }, 120_000);

  test("a router-started Studio answers 404 on the bridge for a request with no session and for its admin token", async () => {
    const { workspaceA } = setupTenantHost();
    const routerSecret = "host-router-secret-0123456789abcdefghijklmnop";
    const api = await startStudioApiServer({ workspace: workspaceA, host: "127.0.0.1", port: 0, token: "test-admin-token", routerSecret });
    try {
      const base = `http://127.0.0.1:${api.port}`;
      const call = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, {
        method: "POST", headers: { "content-type": "application/json", [ROUTER_SECRET_HEADER]: routerSecret, ...headers }, body: JSON.stringify({ command: "version" })
      }).then(async (response) => ({ status: response.status, body: await response.text() }));
      for (const path of ["/cli/validate", "/cli/exec", "/cli/batch", "/cli"]) {
        const anonymous = await call(path, {});
        expect({ status: anonymous.status, error: JSON.parse(anonymous.body).error }, `no session: ${path}`).toEqual({ status: 404, error: "not found" });
        expect(await call(path, { "x-amc-admin-token": "test-admin-token" }), `admin token: ${path}`)
          .toEqual(await call("/made-up-route", { "x-amc-admin-token": "test-admin-token" }));
      }
      expect(cliSpawns.argv).toEqual([]);
    } finally {
      await api.close();
    }
  }, 60_000);
});
