import { hostFixtureLogin } from "../helpers/ownerFactor.js";
/* In host mode one process serves every workspace, so a workspace Studio behind the host router does not serve the
   routes that act on the host itself: the identity configuration routes (they take a host folder and sign with the
   host's keys) and the adapter run route (it starts a program as the host's operating-system user). */
import { createServer, request as httpRequest } from "node:http";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

// The adapter run function is recorded and never starts a program, whichever way the route is reached.
const adapterRuns = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("../../src/adapters/adapterRunner.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/adapters/adapterRunner.js")>();
  return {
    ...actual,
    runAdapterCommand: async (input: unknown) => {
      adapterRuns.calls.push(input);
      throw new Error("adapter run stubbed by host-mode test");
    }
  };
});

import { initWorkspace } from "../../src/workspace.js";
import { createHostUser, createWorkspaceRecord, grantMembership, initHostDb } from "../../src/workspaces/hostDb.js";
import { hostWorkspaceDir } from "../../src/workspaces/workspacePaths.js";
import { startWorkspaceRouter } from "../../src/workspaces/workspaceRouter.js";
import { isHostModeRefusedPath } from "../../src/studio/cliBridge.js";
import { ROUTER_SECRET_HEADER } from "../../src/studio/routerSecret.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";

const roots: string[] = [];
const savedPassphrase = process.env.AMC_VAULT_PASSPHRASE;

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

beforeAll(() => {
  // A passphrase in the process environment is what lets an unguarded identity route unlock and create a host vault.
  process.env.AMC_VAULT_PASSPHRASE = "host-mode-routes-passphrase";
});
afterAll(() => {
  if (savedPassphrase === undefined) delete process.env.AMC_VAULT_PASSPHRASE;
  else process.env.AMC_VAULT_PASSPHRASE = savedPassphrase;
});
afterEach(() => {
  adapterRuns.calls.length = 0;
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

async function pickFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
  const address = server.address();
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  if (!address || typeof address === "string") throw new Error("failed to allocate port");
  return address.port;
}

type Answer = { status: number; body: string; headers: Record<string, string | string[] | undefined> };

function send(url: string, method: "GET" | "POST", raw: string, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(url, {
      method,
      headers: { connection: "close", "content-type": "application/json", "content-length": Buffer.byteLength(raw), ...headers }
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => resolvePromise({
        status: res.statusCode ?? 0,
        body: Buffer.concat(chunks).toString("utf8"),
        headers: res.headers as Record<string, string | string[] | undefined>
      }));
    });
    req.on("error", rejectPromise);
    if (raw.length > 0) req.write(raw);
    req.end();
  });
}

function cookieOf(answer: Answer): string {
  const raw = answer.headers["set-cookie"];
  return (Array.isArray(raw) ? raw[0] ?? "" : String(raw ?? "")).split(";")[0] ?? "";
}

async function hostWithMembers(): Promise<{ hostDir: string; port: number; close: () => Promise<void> }> {
  const hostDir = tempDir("amc-host-routes-");
  initHostDb(hostDir);
  createWorkspaceRecord({ hostDir, workspaceId: "ws-a", name: "Workspace A" });
  initWorkspace({ workspacePath: hostWorkspaceDir(hostDir, "ws-a"), trustBoundaryMode: "isolated" });
  createHostUser({ hostDir, username: "opa", password: "opa-pass-12345", isHostAdmin: false });
  createHostUser({ hostDir, username: "owna", password: "owna-pass-12345", isHostAdmin: false });
  grantMembership({ hostDir, username: "opa", workspaceId: "ws-a", role: "OPERATOR" });
  grantMembership({ hostDir, username: "owna", workspaceId: "ws-a", role: "OWNER" });
  const port = await pickFreePort();
  const host = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port, defaultWorkspaceId: "ws-a" });
  return { hostDir, port, close: () => host.close() };
}

async function signIn(hostDir: string, port: number, username: string, password: string): Promise<string> {
  const login = await send(`http://127.0.0.1:${port}/w/ws-a/api/login`, "POST", JSON.stringify({ username, password, ...hostFixtureLogin(hostDir, username) }));
  expect(login.status, `${username} signs in to ws-a`).toBe(200);
  return cookieOf(login);
}

/** Complete bodies for the five identity routes that write, each naming the given scratch folder. */
function identityWrites(scratch: string): Array<{ path: string; body: Record<string, unknown> }> {
  return [
    { path: "/api/v1/identity/init", body: { hostDir: scratch } },
    {
      path: "/api/v1/identity/provider/add-oidc",
      body: { hostDir: scratch, providerId: "made-up-oidc", issuer: "https://idp.example", clientId: "client",
        clientSecretFile: join(scratch, "client-secret.txt"), redirectUri: "https://amc.example/callback" }
    },
    {
      path: "/api/v1/identity/provider/add-saml",
      body: { hostDir: scratch, providerId: "made-up-saml", entryPoint: "https://idp.example/sso", issuer: "https://idp.example",
        idpCertFile: join(scratch, "idp-cert.pem"), spEntityId: "amc", acsUrl: "https://amc.example/acs" }
    },
    { path: "/api/v1/identity/mapping/add", body: { hostDir: scratch, group: "made-up-group", hostAdmin: true } },
    { path: "/api/v1/identity/scim/token/create", body: { hostDir: scratch, name: "made-up-token", outFile: join(scratch, "scim-token.txt") } }
  ];
}

const NOT_FOUND = { status: 404, body: { error: "not found" } };
const parsed = (answer: Answer): { status: number; body: unknown } => ({ status: answer.status, body: JSON.parse(answer.body) as unknown });

describe("a workspace Studio behind the host router does not serve host-level routes", () => {
  test("an owner's identity verify request naming a scratch folder answers 404 not found", async () => {
    const host = await hostWithMembers();
    try {
      const scratch = tempDir("amc-host-routes-probe-");
      const cookie = await signIn(host.hostDir, host.port, "owna", "owna-pass-12345");
      const answer = await send(`http://127.0.0.1:${host.port}/w/ws-a/api/v1/identity/verify`, "POST", JSON.stringify({ hostDir: scratch }), { cookie });
      expect({ status: answer.status, body: answer.body }).toEqual({ status: 404, body: JSON.stringify({ error: "not found" }) });
    } finally {
      await host.close();
    }
  }, 120_000);

  test("the five identity write routes answer 404 to an owner and create nothing in the folder they name", async () => {
    const host = await hostWithMembers();
    try {
      const scratch = tempDir("amc-host-routes-writes-");
      writeFileSync(join(scratch, "client-secret.txt"), "made-up-client-secret\n");
      writeFileSync(join(scratch, "idp-cert.pem"), "made-up-certificate\n");
      const before = readdirSync(scratch, { recursive: true }).sort();
      const cookie = await signIn(host.hostDir, host.port, "owna", "owna-pass-12345");
      for (const route of identityWrites(scratch)) {
        const answer = await send(`http://127.0.0.1:${host.port}/w/ws-a${route.path}`, "POST", JSON.stringify(route.body), { cookie });
        expect(parsed(answer), route.path).toEqual(NOT_FOUND);
      }
      expect(readdirSync(scratch, { recursive: true }).sort()).toEqual(before);
    } finally {
      await host.close();
    }
  }, 120_000);

  test("the adapter run route answers 404 to an operator and to an owner and runs nothing", async () => {
    const host = await hostWithMembers();
    try {
      for (const signer of [{ username: "opa", password: "opa-pass-12345" }, { username: "owna", password: "owna-pass-12345" }]) {
        const cookie = await signIn(host.hostDir, host.port, signer.username, signer.password);
        const answer = await send(`http://127.0.0.1:${host.port}/w/ws-a/api/v1/adapters/run`, "POST",
          JSON.stringify({ adapterId: "generic-cli", command: ["made-up-program", "--flag"] }), { cookie });
        expect(parsed(answer), signer.username).toEqual(NOT_FOUND);
      }
      expect(adapterRuns.calls).toEqual([]);
    } finally {
      await host.close();
    }
  }, 120_000);

  test("a body that is not JSON still answers 404 on every refused route", async () => {
    const host = await hostWithMembers();
    try {
      const scratch = tempDir("amc-host-routes-raw-");
      const cookie = await signIn(host.hostDir, host.port, "owna", "owna-pass-12345");
      const paths = ["/api/v1/identity/verify", ...identityWrites(scratch).map((route) => route.path), "/api/v1/adapters/run"];
      for (const path of paths) {
        const answer = await send(`http://127.0.0.1:${host.port}/w/ws-a${path}`, "POST", "{not json", { cookie });
        expect(parsed(answer), path).toEqual(NOT_FOUND);
      }
      expect(readdirSync(scratch)).toEqual([]);
      expect(adapterRuns.calls).toEqual([]);
    } finally {
      await host.close();
    }
  }, 120_000);

  test("an ordinary read route still answers behind the host router, and the command bridge still does not", async () => {
    const host = await hostWithMembers();
    try {
      const cookie = await signIn(host.hostDir, host.port, "owna", "owna-pass-12345");
      const read = await send(`http://127.0.0.1:${host.port}/w/ws-a/api/v1/adapters/list`, "GET", "", { cookie });
      expect(read.status, read.body).toBe(200);
      const bridge = await send(`http://127.0.0.1:${host.port}/w/ws-a/api/cli/exec`, "POST", JSON.stringify({ command: "version" }), { cookie });
      expect(bridge.status).toBe(404);
    } finally {
      await host.close();
    }
  }, 120_000);

  test("a router-started Studio refuses the routes for its admin token too, before reading the body", async () => {
    const workspace = tempDir("amc-host-routes-direct-");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const routerSecret = "host-router-secret-0123456789abcdefghijklmnop";
    const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "test-admin-token", routerSecret });
    try {
      const headers = { [ROUTER_SECRET_HEADER]: routerSecret, "x-amc-admin-token": "test-admin-token" };
      for (const path of ["/api/v1/identity/verify", "/api/v1/identity", "/api/v1/identity/made-up-route", "/api/v1/adapters/run"]) {
        const answer = await send(`http://127.0.0.1:${api.port}${path}`, "POST", "{not json", headers);
        expect(parsed(answer), path).toEqual(NOT_FOUND);
      }
      expect(adapterRuns.calls).toEqual([]);
    } finally {
      await api.close();
    }
  }, 60_000);
});

describe("a Studio started without a router secret keeps the identity routes", () => {
  test("identity verify for a scratch folder answers 200 with the verdict about that folder", async () => {
    const workspace = tempDir("amc-host-routes-single-");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const scratch = tempDir("amc-host-routes-single-scratch-");
    const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "test-admin-token" });
    try {
      const answer = await send(`http://127.0.0.1:${api.port}/api/v1/identity/verify`, "POST", JSON.stringify({ hostDir: scratch }),
        { "x-amc-admin-token": "test-admin-token" });
      expect(answer.status, answer.body).toBe(200);
      expect(JSON.parse(answer.body)).toMatchObject({
        ok: true,
        data: { valid: false, reason: "identity config missing", path: join(scratch, "identity", "identity.yaml") }
      });
    } finally {
      await api.close();
    }
  }, 60_000);
});

describe("the host-mode refusal predicate", () => {
  test("covers the command bridge, every identity path and exactly the adapter run path", () => {
    const refused = [
      "/cli", "/cli/exec", "/cli/batch",
      "/api/v1/identity", "/api/v1/identity/", "/api/v1/identity/verify", "/api/v1/identity/init",
      "/api/v1/identity/provider/add-oidc", "/api/v1/identity/provider/add-saml", "/api/v1/identity/mapping/add",
      "/api/v1/identity/scim/token/create", "/api/v1/identityx", "/api/v1/adapters/run"
    ];
    const served = [
      "/api/v1/adapters/runs", "/api/v1/adapters/run/x", "/api/v1/adapters/run/", "/api/v1/adapters", "/api/v1/adapters/list",
      "/api/v1/identit", "/api/v1/score/status", "/clix", "/api/cli/exec", "/"
    ];
    for (const path of refused) expect(isHostModeRefusedPath(path), path).toBe(true);
    for (const path of served) expect(isHostModeRefusedPath(path), path).toBe(false);
  });
});
