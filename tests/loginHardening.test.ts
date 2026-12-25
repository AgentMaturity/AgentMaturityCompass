import { fixtureLogin, hostFixtureLogin } from "./helpers/ownerFactor.js";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

// Pass-through spies, so one case can make the users loader or the host password login fail its own way (LIVE-RUNTIME-06).
const spies = vi.hoisted(() => ({ authenticateUser: vi.fn(), authenticateHostUser: vi.fn(), localPasswordLogin: vi.fn(), throttleFails: [] as unknown[][] }));
vi.mock("../src/auth/authApi.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/auth/authApi.js")>();
  spies.authenticateUser.mockImplementation(actual.authenticateUser);
  return { ...actual, authenticateUser: spies.authenticateUser };
});
// SR-11: records what each login route reports to the throttle's fail(); the throttle itself is the real one.
vi.mock("../src/studio/loginThrottle.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/studio/loginThrottle.js")>();
  const createLoginThrottle: typeof actual.createLoginThrottle = (options) => {
    const throttle = actual.createLoginThrottle(options);
    return { ...throttle, fail: (...args) => { spies.throttleFails.push(args); throttle.fail(...args); } };
  };
  return { ...actual, createLoginThrottle };
});
// Records every host password check, so a refusal by the identity policy can be shown to happen before any password is verified.
vi.mock("../src/workspaces/hostDb.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/workspaces/hostDb.js")>();
  spies.authenticateHostUser.mockImplementation(actual.authenticateHostUser);
  return { ...actual, authenticateHostUser: spies.authenticateHostUser };
});
vi.mock("../src/identity/identityApi.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/identity/identityApi.js")>();
  spies.localPasswordLogin.mockImplementation(actual.localPasswordLogin);
  return { ...actual, localPasswordLogin: spies.localPasswordLogin };
});

const { initWorkspace } = await import("../src/workspace.js");
const { addUser, initUsersConfig, revokeUser } = await import("../src/auth/authApi.js");
const { startStudioApiServer } = await import("../src/studio/studioServer.js");
const { createHostUser, createWorkspaceRecord, disableHostUser, grantMembership, initHostDb, openHostDb } = await import("../src/workspaces/hostDb.js");
const { loadIdentityConfig, saveIdentityConfig } = await import("../src/identity/identityConfig.js");
const { hostWorkspaceDir } = await import("../src/workspaces/workspacePaths.js");
const { issueLeaseForCli } = await import("../src/leases/leaseCli.js");
const { startWorkspaceRouter } = await import("../src/workspaces/workspaceRouter.js");
const { readsAsAnotherPath } = await import("../src/workspaces/workspaceStudioProxy.js");

const roots: string[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function newDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolvePromise) => probe.listen(0, "127.0.0.1", () => resolvePromise()));
  const address = probe.address();
  await new Promise<void>((resolvePromise) => probe.close(() => resolvePromise()));
  return typeof address === "object" && address ? address.port : 0;
}

function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
  const raw = JSON.stringify(body);
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(url, { method: "POST", headers: { connection: "close", "content-type": "application/json", "content-length": Buffer.byteLength(raw), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
    });
    req.on("error", rejectPromise);
    req.end(raw);
  });
}

async function studio(): Promise<{ url: string; workspace: string }> {
  const workspace = newDir("amc-login-hardening-");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace, username: "owner", password: "owner-password" });
  addUser({ workspace, username: "viewer", password: "viewer-password", roles: ["VIEWER"] });
  // One trusted proxy (loopback is named as one), so a forwarded address is a different client of the same Studio.
  const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "admin-token-login-hardening",
    allowedCidrs: ["127.0.0.1/32", "::1/128", "10.0.0.0/8"], trustedProxyHops: 1, trustedProxyCidrs: ["127.0.0.1/32"] });
  closers.push(() => api.close());
  return { url: api.url, workspace };
}

async function hostRouter(trustedProxyHops = 0, trustedProxyCidrs: string[] = []): Promise<{ url: string; hostDir: string }> {
  const hostDir = newDir("amc-login-hardening-host-");
  initHostDb(hostDir);
  createHostUser({ hostDir, username: "admin", password: "admin-pass-123", isHostAdmin: true });
  createHostUser({ hostDir, username: "member", password: "member-pass-123", isHostAdmin: false });
  createWorkspaceRecord({ hostDir, workspaceId: "ws-a", name: "Workspace A" });
  initWorkspace({ workspacePath: hostWorkspaceDir(hostDir, "ws-a"), trustBoundaryMode: "isolated" });
  grantMembership({ hostDir, username: "member", workspaceId: "ws-a", role: "VIEWER" });
  const port = await freePort();
  const router = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port, defaultWorkspaceId: "ws-a", trustedProxyHops, trustedProxyCidrs, allowedCidrs: ["10.0.0.0/8"] });
  closers.push(() => router.close());
  return { url: `http://127.0.0.1:${port}`, hostDir };
}

describe("Studio login throttle per (account, address)", () => {
  test("Studio preserves a refused login across restart and isolates other accounts", async () => {
    const { url, workspace } = await studio();
    const bad = { username: "owner", password: "wrong" };
    for (let i = 0; i < 10; i++) expect((await post(url + "/auth/login", bad)).status).toBe(401);
    expect((await post(url + "/auth/login", bad)).status).toBe(429);
    await closers.pop()!();
    const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "admin-token-login-hardening" });
    closers.push(() => api.close());
    const locked = await post(api.url + "/auth/login", { username: "owner", password: "owner-password" });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers["retry-after"])).toBeGreaterThan(0);
    expect((await post(api.url + "/auth/login", { username: "viewer", password: "viewer-password" })).status).toBe(200);
  });
  test("Host preserves a refused login across restart", async () => {
    const { url, hostDir } = await hostRouter();
    const bad = { username: "admin", password: "wrong" };
    for (let i = 0; i < 10; i++) expect((await post(url + "/host/api/login", bad)).status).toBe(401);
    expect((await post(url + "/host/api/login", bad)).status).toBe(429);
    await closers.pop()!();
    const port = await freePort();
    const router = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port, defaultWorkspaceId: "ws-a" });
    closers.push(() => router.close());
    const locked = await post("http://127.0.0.1:" + port + "/host/api/login",
      { username: "admin", password: "admin-pass-123", ...hostFixtureLogin(hostDir) });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers["retry-after"])).toBeGreaterThan(0);
  });
  test("10 wrong passwords lock that address out of that account; another address and another account are unaffected", async () => {
    const { url, workspace } = await studio();
    const here = { "x-forwarded-for": "10.9.9.8" }; // a client the trusted proxy names
    for (let i = 0; i < 10; i += 1) {
      expect((await post(`${url}/auth/login`, { username: "owner", password: "wrong" }, here)).status).toBe(401);
    }
    const refused = await post(`${url}/auth/login`, { username: "owner", password: "owner-password" }, here);
    expect(refused.status, "the right password from the throttled address is refused").toBe(429);
    expect(JSON.parse(refused.body)).toEqual({ error: "too many failed logins for this account from this address" });
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(800);

    const elsewhere = await post(`${url}/auth/login`, { username: "owner", password: "owner-password", ...fixtureLogin(workspace) }, { "x-forwarded-for": "10.9.9.9" });
    expect(elsewhere.status, "the owner at another address signs in").toBe(200);
    expect((await post(`${url}/auth/login`, { username: "viewer", password: "viewer-password" })).status).toBe(200);
  }, 60_000);
});

// SR-1: X-Forwarded-For counted whenever the peer was in the client allow list, so any allowed client could rotate it and
// get a fresh limiter bucket and throttle pair per request. Now only a named proxy's header counts.
describe("forwarded addresses from a peer that is no named proxy", () => {
  test("an allowed client rotating X-Forwarded-For keeps one key: the per-address login limiter still trips", async () => {
    const workspace = newDir("amc-login-spoof-");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    initUsersConfig({ workspace, username: "owner", password: "owner-password" });
    const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "admin-token-login-spoof",
      allowedCidrs: ["127.0.0.1/32", "::1/128", "10.0.0.0/8"], trustedProxyHops: 1 });
    closers.push(() => api.close());
    for (let i = 0; i < 20; i += 1) {
      expect((await post(`${api.url}/auth/login`, { username: "owner", password: "owner-password" }, { "x-forwarded-for": `10.7.0.${i + 1}` })).status).toBe(202);
    }
    const next = await post(`${api.url}/auth/login`, { username: "owner", password: "owner-password" }, { "x-forwarded-for": "10.7.1.1" });
    expect(next.status).toBe(429);
    expect(JSON.parse(next.body)).toEqual({ error: "too many login attempts" });
  }, 60_000);

  // SR-11, coordinator correction: with proxy hops declared and no named proxy, loopback only delayed, so behind a
  // same-host proxy AMC does not trust (every outside client arrives from loopback) guesses were unlimited.
  test("on Studio, 10 wrong passwords from loopback with no named proxy are refused, not only delayed", async () => {
    const workspace = newDir("amc-login-shared-");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    initUsersConfig({ workspace, username: "owner", password: "owner-password" });
    const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "admin-token-login-shared", trustedProxyHops: 1 });
    closers.push(() => api.close());
    for (let i = 0; i < 10; i += 1) expect((await post(`${api.url}/auth/login`, { username: "owner", password: "wrong" })).status).toBe(401);
    const refused = await post(`${api.url}/auth/login`, { username: "owner", password: "owner-password" });
    expect(refused.status).toBe(429);
    expect(JSON.parse(refused.body)).toEqual({ error: "too many failed logins for this account from this address" });
  }, 60_000);
});

describe("failed logins reach the throttle with their address trust", () => {
  test("Studio and all three host-router failure paths pass the resolved trust", async () => {
    spies.throttleFails.length = 0;
    const forwarded = (client: string) => ({ "x-forwarded-for": client }); // loopback is the named proxy in both servers
    const { url } = await studio();
    for (const headers of [forwarded("10.9.8.1"), {}]) expect((await post(`${url}/auth/login`, { username: "owner", password: "wrong" }, headers)).status).toBe(401);
    const host = await hostRouter(1, ["127.0.0.1/32"]);
    for (const headers of [forwarded("10.5.9.1"), {}]) {
      expect((await post(`${host.url}/host/api/login`, { username: "admin", password: "wrong" }, headers)).status).toBe(401);
    }
    for (const headers of [forwarded("10.5.9.2"), {}]) { // a local password service failure cannot skip the throttle
      spies.localPasswordLogin.mockImplementationOnce(() => { throw new Error("identity sessions not initialised"); });
      expect((await post(`${host.url}/host/api/login`, { username: "member", password: "wrong" }, headers)).status).toBe(401);
    }
    for (const headers of [forwarded("10.5.9.3"), {}]) expect((await post(`${host.url}/w/ws-a/login`, { username: "member", password: "wrong" }, headers)).status).toBe(401);
    expect(spies.throttleFails).toEqual([["owner", "10.9.8.1", true], ["owner", "127.0.0.1", false], ["admin", "10.5.9.1", true], ["admin", "127.0.0.1", false],
      ["member", "10.5.9.2", true], ["member", "127.0.0.1", false], ["member", "10.5.9.3", true], ["member", "127.0.0.1", false]]);
  }, 60_000);

  // SR-11: an untrusted refusal used to count every failure, so 30 failures through the named proxy refused the account on
  // every untrusted address, loopback included. Those failures now feed neither that count nor loopback's own window.
  test("after 30 failures through the named proxy, the owner still signs in from loopback", async () => {
    const { url, workspace } = await studio();
    for (let i = 0; i < 30; i += 1) {
      expect((await post(`${url}/auth/login`, { username: "owner", password: "wrong" }, { "x-forwarded-for": `10.9.7.${i + 1}` })).status).toBe(401);
    }
    const started = Date.now();
    expect((await post(`${url}/auth/login`, { username: "owner", password: "owner-password", ...fixtureLogin(workspace) })).status).toBe(200);
    expect(Date.now() - started, "the username cap still delays").toBeGreaterThanOrEqual(1_900);
  }, 120_000);
});

describe("host router login throttle", () => {
  // SR-2, both modes: a named proxy's clients are told apart; without one, every client shares loopback's own window.
  test("behind a named proxy the throttled pair is refused and another forwarded client signs in", async () => {
    const { url, hostDir } = await hostRouter(1, ["127.0.0.1/32"]);
    for (let i = 0; i < 10; i += 1) {
      expect((await post(`${url}/host/api/login`, { username: "admin", password: "wrong" }, { "x-forwarded-for": "10.5.0.1" })).status).toBe(401);
    }
    expect((await post(`${url}/host/api/login`, { username: "admin", password: "admin-pass-123" }, { "x-forwarded-for": "10.5.0.1" })).status).toBe(429);
    expect((await post(`${url}/host/api/login`, { username: "admin", password: "admin-pass-123", ...hostFixtureLogin(hostDir) }, { "x-forwarded-for": "10.5.0.2" })).status).toBe(200);
  }, 60_000);

  // SR-11, coordinator correction: the peer is loopback (its X-Forwarded-For counts for nothing), which keeps a refusing window.
  test("with proxy hops but no named proxy, 10 wrong passwords from loopback are refused, not only delayed", async () => {
    const { url } = await hostRouter(1);
    for (let i = 0; i < 10; i += 1) {
      expect((await post(`${url}/host/api/login`, { username: "admin", password: "wrong" }, { "x-forwarded-for": `10.5.0.${i + 1}` })).status).toBe(401);
    }
    expect((await post(`${url}/host/api/login`, { username: "admin", password: "admin-pass-123" }, { "x-forwarded-for": "10.5.1.1" })).status).toBe(429);
  }, 60_000);

  test("/host/api/login refuses the throttled pair and serves another account", async () => {
    const { url } = await hostRouter();
    for (let i = 0; i < 10; i += 1) {
      expect((await post(`${url}/host/api/login`, { username: "admin", password: "wrong" })).status).toBe(401);
    }
    const refused = await post(`${url}/host/api/login`, { username: "admin", password: "admin-pass-123" });
    expect(refused.status).toBe(429);
    expect(refused.headers["retry-after"]).toBeDefined();
    expect((await post(`${url}/host/api/login`, { username: "member", password: "member-pass-123" })).status).toBe(200);
  }, 60_000);

  test("the workspace login route shares the host-account throttle", async () => {
    const { url } = await hostRouter();
    for (let i = 0; i < 10; i += 1) {
      expect((await post(`${url}/w/ws-a/login`, { username: "member", password: "wrong" })).status).toBe(401);
    }
    expect((await post(`${url}/w/ws-a/login`, { username: "member", password: "member-pass-123" })).status).toBe(429);
    expect((await post(`${url}/host/api/login`, { username: "member", password: "member-pass-123" })).status).toBe(429);
  }, 60_000);
});

describe("login responses name neither internal errors nor account status (LIVE-RUNTIME-06)", () => {
  test("a users-config load failure and a revoked user both answer exactly invalid credentials", async () => {
    const { url, workspace } = await studio();
    spies.authenticateUser.mockReturnValueOnce({ ok: false, user: null, error: "Error: ENOENT /secret/path/users.yaml" });
    const loaderFailure = await post(`${url}/auth/login`, { username: "owner", password: "owner-password" });
    expect(loaderFailure.status).toBe(401);
    expect(loaderFailure.body).toBe("{\"error\":\"invalid credentials\"}");

    revokeUser({ workspace, username: "viewer" });
    const revoked = await post(`${url}/auth/login`, { username: "viewer", password: "viewer-password" });
    expect(revoked.status).toBe(401);
    expect(revoked.body).toBe("{\"error\":\"invalid credentials\"}");
  }, 60_000);

  test("a disabled host user answers invalid credentials on the host and workspace login routes", async () => {
    const { url, hostDir } = await hostRouter();
    disableHostUser(hostDir, "member");
    for (const path of ["/host/api/login", "/w/ws-a/login"]) {
      const disabled = await post(`${url}${path}`, { username: "member", password: "member-pass-123" });
      expect(disabled.status, path).toBe(401);
      expect(JSON.parse(disabled.body), path).toEqual({ error: "invalid credentials" });
    }
  }, 60_000);

  test("a host login that throws never puts its message in the body", async () => {
    const { url } = await hostRouter();
    spies.localPasswordLogin.mockImplementationOnce(() => { throw new Error("/secret/path"); });
    const failed = await post(`${url}/host/api/login`, { username: "admin", password: "wrong" });
    expect(failed.status).toBe(401);
    expect(failed.body).not.toContain("/secret/path");
  }, 60_000);
});

describe("the session cookie is Secure only behind a trusted hop (formerly LIVE-VAULT-10)", () => {
  test("x-forwarded-proto from a peer that is not a trusted hop leaves the cookie without Secure", async () => {
    const workspace = newDir("amc-login-secure-");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    initUsersConfig({ workspace, username: "owner", password: "owner-password" });
    const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "admin-token-login-secure" });
    closers.push(() => api.close());
    const login = await post(`${api.url}/auth/login`, { username: "owner", password: "owner-password", ...fixtureLogin(workspace) }, { "x-forwarded-proto": "https" });
    expect(login.status).toBe(200);
    expect(String(login.headers["set-cookie"] ?? "")).not.toContain("Secure");
  }, 60_000);
});

describe("the workspace login route honours the host setting that turns password sign-in off", () => {
  const refusedText = "local password login disabled by identity policy";
  afterEach(() => { vi.unstubAllEnvs(); });

  function setPasswordLogin(hostDir: string, passwordLoginEnabled: boolean): void {
    vi.stubEnv("AMC_HOST_VAULT_PASSPHRASE", "login-hardening-host-passphrase");
    const config = loadIdentityConfig(hostDir);
    saveIdentityConfig(hostDir, { ...config, identity: { ...config.identity, localAuth: { ...config.identity.localAuth, passwordLoginEnabled } } });
  }

  function failedLoginRows(hostDir: string): number {
    const handle = openHostDb(hostDir);
    try {
      return (handle.db.prepare("SELECT COUNT(*) AS n FROM host_audit WHERE event_type = 'HUMAN_LOGIN_FAILED'").get() as { n: number }).n;
    } finally {
      handle.close();
    }
  }

  function cookiePairs(setCookie: string | string[] | undefined): string {
    return (Array.isArray(setCookie) ? setCookie : [String(setCookie ?? "")]).map((cookie) => cookie.split(";")[0]).join("; ");
  }

  test("with password sign-in off, every workspace login alias answers 403 like the host route, for a right and a wrong password, and sets no cookie", async () => {
    const { url, hostDir } = await hostRouter();
    setPasswordLogin(hostDir, false);
    const host = await post(`${url}/host/api/login`, { username: "member", password: "member-pass-123" });
    expect(host.status).toBe(403);
    expect(JSON.parse(host.body)).toEqual({ error: refusedText });
    const throttleFailsBefore = spies.throttleFails.length;
    spies.authenticateHostUser.mockClear();
    for (const path of ["/w/ws-a/login", "/w/ws-a/api/login", "/w/ws-a/auth/login"]) {
      for (const password of ["member-pass-123", "wrong-password"]) {
        const refused = await post(`${url}${path}`, { username: "member", password });
        expect(refused.status, `${path} ${password}`).toBe(403);
        expect(JSON.parse(refused.body), `${path} ${password}`).toEqual({ error: refusedText });
        expect(refused.headers["set-cookie"], `${path} ${password}`).toBeUndefined();
      }
    }
    expect(spies.authenticateHostUser, "the policy refused before any host password was verified").not.toHaveBeenCalled();
    expect(spies.throttleFails.length, "no password was checked, so none counted as a failure").toBe(throttleFailsBefore);
    expect(failedLoginRows(hostDir), "no password was checked, so no failed sign-in was recorded").toBe(0);
  }, 60_000);

  test("with local sign-in turned off as a whole, the host and workspace login routes answer 403 and check no password", async () => {
    const { url, hostDir } = await hostRouter();
    vi.stubEnv("AMC_HOST_VAULT_PASSPHRASE", "login-hardening-host-passphrase");
    const config = loadIdentityConfig(hostDir);
    saveIdentityConfig(hostDir, { ...config, identity: { ...config.identity, localAuth: { ...config.identity.localAuth, enabled: false } } });
    spies.authenticateHostUser.mockClear();
    for (const path of ["/host/api/login", "/w/ws-a/login"]) {
      const refused = await post(`${url}${path}`, { username: "member", password: "member-pass-123" });
      expect(refused.status, path).toBe(403);
      expect(JSON.parse(refused.body), path).toEqual({ error: refusedText });
      expect(refused.headers["set-cookie"], path).toBeUndefined();
    }
    expect(spies.authenticateHostUser, "the policy refused before any host password was verified").not.toHaveBeenCalled();
  }, 60_000);

  test("a host with no identity config file still signs in to a workspace with a password", async () => {
    const { url } = await hostRouter();
    const login = await post(`${url}/w/ws-a/login`, { username: "member", password: "member-pass-123" });
    expect(login.status).toBe(200);
    expect(String(login.headers["set-cookie"] ?? "")).toContain("amc_session");
  }, 60_000);

  test("with password sign-in off, a caller who holds a host session still gets a workspace session", async () => {
    const { url, hostDir } = await hostRouter();
    setPasswordLogin(hostDir, true);
    const host = await post(`${url}/host/api/login`, { username: "member", password: "member-pass-123" });
    expect(host.status).toBe(200);
    setPasswordLogin(hostDir, false);
    const login = await post(`${url}/w/ws-a/login`, {}, { cookie: cookiePairs(host.headers["set-cookie"]) });
    expect(login.status).toBe(200);
    expect(String(login.headers["set-cookie"] ?? "")).toContain("amc_session");
  }, 60_000);

  describe("an address that Studio would read as another path than the router checked", () => {
    const slash = "/";
    const backslash = "\\";
    const dot = ".";
    // Leads the router passes on as a path that Studio reads differently, with and without the prefix the router strips.
    const oddPrefixes = ["", "/api"].flatMap((api) => [api + slash + slash + "x" + slash, api + slash + backslash + "x" + slash,
      api + slash + dot + "a" + slash + dot + dot + slash, api + slash + dot + "login" + slash + dot + dot + slash]);
    const notFound = JSON.stringify({ error: "not found" });

    // The path option is sent as written; a URL string would be normalised by the client first.
    function send(port: number, method: string, path: string, body: unknown, headers: Record<string, string>): Promise<{ status: number; body: string; setCookie: string[] }> {
      const raw = body === undefined ? "" : JSON.stringify(body);
      const bodyHeaders: Record<string, string> = body === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(raw)) };
      return new Promise((resolvePromise, rejectPromise) => {
        const req = httpRequest({ host: "127.0.0.1", port, method, path, headers: { connection: "close", ...bodyHeaders, ...headers } }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), setCookie: ([] as string[]).concat(res.headers["set-cookie"] ?? []) }));
        });
        req.on("error", rejectPromise);
        req.end(raw);
      });
    }

    // A bootstrapped host's default workspace has its own users file with an owner; the caller holds a lease or a host session.
    async function workspaceWithOwnerFile(): Promise<{ port: number; lease: string; hostCookie: string }> {
      const { url, hostDir } = await hostRouter();
      const workspace = hostWorkspaceDir(hostDir, "ws-a");
      initUsersConfig({ workspace, username: "workspace-owner", password: "workspace-owner-pass-123" });
      const lease = issueLeaseForCli({ workspace, workspaceId: "ws-a", agentId: "default", ttl: "1h", scopes: "gateway:llm", routes: "/openai",
        models: "*", rpm: 1000, tpm: 1000000, maxCostUsdPerDay: null }).token;
      setPasswordLogin(hostDir, true);
      const host = await post(`${url}/host/api/login`, { username: "member", password: "member-pass-123" });
      expect(host.status).toBe(200);
      setPasswordLogin(hostDir, false);
      return { port: Number(new URL(url).port), lease, hostCookie: cookiePairs(host.headers["set-cookie"]) };
    }

    test("with password sign-in off, a workspace owner's password sent there is refused by the router with 404 and gives no session", async () => {
      const { port, lease, hostCookie } = await workspaceWithOwnerFile();
      spies.authenticateUser.mockClear();
      const answers: string[] = [];
      for (const [caller, headers] of [["lease", { "x-amc-lease": lease }], ["host session", { cookie: hostCookie }]] as Array<[string, Record<string, string>]>) {
        for (const prefix of oddPrefixes) {
          const answer = await send(port, "POST", `/w/ws-a${prefix}auth/login`, { username: "workspace-owner", password: "workspace-owner-pass-123" }, headers);
          const session = answer.setCookie.some((cookie) => cookie.startsWith("amc_session="));
          answers.push(`${caller} ${JSON.stringify(prefix)}: ${answer.status} ${answer.body} session=${session}`);
        }
      }
      expect(answers).toEqual(answers.map((line) => `${line.slice(0, line.indexOf(":"))}: 404 ${notFound} session=false`));
      expect(spies.authenticateUser, "no workspace users-file password was checked").not.toHaveBeenCalled();
    }, 120_000);

    test("a workspace page asked for there is answered 404 by the router, with or without a path after it", async () => {
      const { port, lease } = await workspaceWithOwnerFile();
      const answers: string[] = [];
      for (const path of [`/w/ws-a${slash}${slash}x/users`, `/w/ws-a/api${slash}${slash}x/users`, `/w/ws-a${slash}${slash}`,
        `/w/ws-a${slash}${dot}a${slash}${dot}${dot}${slash}users`]) {
        const answer = await send(port, "GET", path, undefined, { "x-amc-lease": lease });
        answers.push(`${JSON.stringify(path)}: ${answer.status} ${answer.body}`);
      }
      expect(answers).toEqual(answers.map((line) => `${line.slice(0, line.indexOf(":"))}: 404 ${notFound}`));
    }, 120_000);

    test("ordinary sign-in, sign-out, health, an /api/v1 read, a console asset and an ordinary address the guard lets through answer as before", async () => {
      const { url } = await hostRouter();
      const port = Number(new URL(url).port);
      const login = await post(`${url}/w/ws-a/login`, { username: "member", password: "member-pass-123" });
      expect(login.status).toBe(200);
      const cookie = cookiePairs(login.headers["set-cookie"]);
      expect(cookie).toContain("amc_session=");
      const read = await send(port, "GET", "/w/ws-a/api/v1/adapters/list", undefined, { cookie });
      expect(read.status, read.body).toBe(200);
      expect((await send(port, "GET", "/w/ws-a/healthz", undefined, {})).status).toBe(200);
      expect((await send(port, "GET", "/w/ws-a/console/assets/app.js", undefined, {})).status).toBe(200);
      const later = await send(port, "GET", `/w/ws-a/x${slash}${slash}y`, undefined, {});
      expect(`${later.status} ${later.body}`).toBe(`401 ${JSON.stringify({ error: "missing workspace session" })}`);
      const logout = await send(port, "POST", "/w/ws-a/logout", {}, { cookie });
      expect(logout.status).toBe(200);
      expect(JSON.parse(logout.body)).toEqual({ ok: true });
    }, 120_000);
  });
});

// The host router cuts the workspace path from the once-parsed address and Studio parses that string again. The router's
// address guard must refuse exactly the cut workspace paths that the second parse reads differently, whatever the URL
// parser of the running Node does with them.
describe("the router's address guard refuses exactly the cut workspace paths that a second parse reads differently", () => {
  function cutLikeTheRouter(address: string): string | undefined {
    const match = /^\/w\/([^/]+)(\/.*)?$/.exec(new URL(address, "http://router.internal").pathname);
    if (!match) return undefined;
    const rest = match[2] ?? "/";
    if (rest === "/api/v1" || rest.startsWith("/api/v1/")) return rest;
    return rest.startsWith("/api/") ? rest.slice("/api".length) : rest;
  }

  function secondParse(path: string): string | undefined {
    try {
      return new URL(path, "http://workspace.internal").pathname;
    } catch {
      return undefined;
    }
  }

  test("for a set of request addresses built in code", () => {
    const slash = "/";
    const backslash = "\\";
    const tab = "\t";
    const dot = ".";
    const prefixes = ["", "/api", "/api/v1", "/x/..", "/."];
    const leads = [slash, slash + slash, slash + backslash, slash + backslash + backslash, slash + tab + slash, slash + "%2F", slash + "%5C"];
    const tails = ["x/auth/login", "", "auth" + slash + slash + "login", "@x/y", ":x/y", "%2e%2e" + slash + slash + "y",
      dot + "a" + slash + dot + dot + slash + "auth" + slash + "login", dot + "a" + slash + dot + slash + "auth" + slash + "login",
      dot + "login" + slash + dot + dot + slash + "auth" + slash + "login", "auth" + slash + "login"];
    let refused = 0;
    let allowed = 0;
    for (const prefix of prefixes) {
      for (const lead of leads) {
        for (const tail of tails) {
          const address = `/w/ws-a${prefix}${lead}${tail}`;
          const cut = cutLikeTheRouter(address);
          if (cut === undefined) continue;
          const differs = secondParse(cut) !== cut;
          const refuses = readsAsAnotherPath(cut);
          if (refuses) refused += 1;
          else allowed += 1;
          expect(refuses, JSON.stringify({ address, cut })).toBe(differs);
        }
      }
    }
    expect(refused, "some addresses are cut to a path the guard refuses").toBeGreaterThan(0);
    expect(allowed, "some addresses are cut to a path the guard lets through").toBeGreaterThan(0);
    expect(readsAsAnotherPath(`/${dot}a/${dot}${dot}/auth/login`)).toBe(true);
    expect(readsAsAnotherPath("/auth/login")).toBe(false);
  });
});
