import { fixtureLogin } from "../helpers/ownerFactor.js";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve } from "node:path";
import { sessionsDir } from "../../src/auth/sessionRecords.js";
import { sessionCookie } from "../../src/auth/sessionTokens.js";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { closeSqlitePool } from "../../src/storage/sqlitePool.js";
import { appendHumanActionEvent, verifyHumanActionLog } from "../../src/auth/humanLog.js";
import * as authApi from "../../src/auth/authApi.js";
import { loadKeyProvider } from "../../src/keys/purposeProviders.js";
import { lockVault } from "../../src/vault/vault.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE, nativeCsrfTokenForSession } from "../../src/studio/nativeAdmission.js";
import { openLedger } from "../../src/ledger/ledger.js";

const PASS = "owned-human-studio-passphrase", roots: Array<{ root: string; workspace: string }> = [];
const servers: Array<Awaited<ReturnType<typeof startStudioApiServer>>> = [];
afterEach(async () => {
  vi.restoreAllMocks(); syncBuiltinESMExports();
  try { for (const server of servers.splice(0)) await server.close(); }
  finally {
    for (const f of roots.splice(0)) { closeSqlitePool("ledger:" + resolve(f.workspace) + ":" + join(f.workspace, ".amc/evidence.sqlite")); lockVault(f.workspace); fs.rmSync(f.root, { recursive: true, force: true }); }
    vi.unstubAllEnvs();
  }
});
function fixture() {
  const root = fs.mkdtempSync(join(tmpdir(), "amc-human-studio-")), workspace = join(root, "workspace"); roots.push({ root, workspace });
  vi.stubEnv("AMC_HOME", join(root, "home")); vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "controls")); vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS);
  vi.stubEnv("AMC_NO_SIGN", "0"); vi.stubEnv("AMC_SESSION_STORE", "sqlite"); vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const owner = authApi.initUsersConfig({ workspace, username: "owner", password: "owned-owner-password" }).owner;
  const session = authApi.createSession({ workspace, user: owner });
  appendHumanActionEvent({ workspace, type: "OWNED_BASE", payload: {} });
  const dir = join(workspace, ".amc", "studio", "audit"), paths = ["human.log", "human.seal.json", "human.seal.sig"].map(name => join(dir, name));
  const snapshot = () => paths.map(path => fs.readFileSync(path));
  const entries = () => fs.readFileSync(paths[0]!, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const target = join(workspace, ".amc", "cache", "owned-old-cache.json"); fs.mkdirSync(join(workspace, ".amc", "cache"), { recursive: true });
  const putCache = () => { fs.writeFileSync(target, "owned old cache"); fs.utimesSync(target, new Date("2000-01-01"), new Date("2000-01-01")); };
  putCache();
  return { root, workspace, owner, session, paths, target, putCache, snapshot, entries, provider: loadKeyProvider(workspace, "file") };
}
async function server(f: ReturnType<typeof fixture>) {
  const api = await startStudioApiServer({ workspace: f.workspace, host: "127.0.0.1", port: 0, token: "owned-human-admin" }); servers.push(api); return api;
}
function postPrune(api: Awaited<ReturnType<typeof server>>, session: ReturnType<typeof authApi.createSession>) {
  return fetch(api.url + "/ops/maintenance/prune", { method: "POST", headers: { "content-type": "application/json", origin: api.url,
    cookie: "amc_session=" + session.token, [NATIVE_CSRF_HEADER]: nativeCsrfTokenForSession(session.payload), [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE }, body: "{}" });
}
function primaryCount(f: ReturnType<typeof fixture>, type: string) {
  const ledger = openLedger(f.workspace, { readonly: true });
  try { return ledger.getAllEvents().filter(row => JSON.parse(row.meta_json).auditType === type).length; }
  finally { ledger.close(); }
}
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };
function pauseHuman(f: ReturnType<typeof fixture>) {
  const entered = deferred(), gate = deferred(), real = f.provider.sign.bind(f.provider); let used = false;
  const spy = vi.spyOn(f.provider, "sign").mockImplementation(async (...args) => {
    const signed = await real(...args);
    if (!used && args[0].id === "artifact-seal") { used = true; entered.resolve(); await gate.promise; }
    return signed;
  });
  return { entered, gate, spy };
}
async function reached(wait: ReturnType<typeof pauseHuman>, pending: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("owned human Sign admission did not reach its controlled pause within 2000ms")), 2_000); });
  try {
    expect(await Promise.race([wait.entered.promise.then(() => "signed"), pending.then(() => "returned", () => "rejected"), timeout])).toBe("signed");
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

test.each(["roles", "tracked-token"] as const)("actual maintenance primary effect and audit survive late %s loss without a secondary HTTP denial", async change => {
  const f = fixture(), api = await server(f), before = f.snapshot(), wait = pauseHuman(f), pending = postPrune(api, f.session);
  try {
    await reached(wait, pending); expect(fs.existsSync(f.target)).toBe(false);
    // LIVE-VAULT-17: the last active OWNER cannot be demoted, so a second one exists before the owner loses the role.
    if (change === "roles") { authApi.addUser({ workspace: f.workspace, username: "backup-owner", password: "backup-owner-pass-123", roles: ["OWNER"] }); authApi.setUserRoles({ workspace: f.workspace, username: "owner", roles: ["VIEWER"] }); }
    else authApi.revokeSessionByToken({ workspace: f.workspace, token: f.session.token });
    expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: f.session.token }).ok).toBe(false);
    wait.gate.resolve(); const response = await pending, body = await response.json();
    expect(response.status).toBe(200); expect(body.removedGenericCacheFiles).toContain(".amc/cache/owned-old-cache.json");
    expect(body.studioAuditEventId).toEqual(expect.any(String)); expect(body.studioAuditReceiptId).toEqual(expect.any(String));
    expect(primaryCount(f, "OPS_MAINTENANCE_PRUNE")).toBe(1); expect(f.snapshot()).toEqual(before);
    expect(wait.spy.mock.calls.filter(([ref]) => ref.id === "artifact-seal")).toHaveLength(1);
    expect(fs.existsSync(join(f.workspace, ".amc", ".human-action-log.lock"))).toBe(false);
    vi.restoreAllMocks();
    const owner = change === "roles" ? authApi.setUserRoles({ workspace: f.workspace, username: "owner", roles: ["OWNER"] }) : f.owner;
    const fresh = authApi.createSession({ workspace: f.workspace, user: owner }); f.putCache();
    const positive = await postPrune(api, fresh); expect(positive.status).toBe(200); await positive.json();
    expect(f.entries().at(-1)).toMatchObject({ type: "HUMAN_OPS_ACTION", username: "owner" });
    expect(verifyHumanActionLog(f.workspace).ok).toBe(true); expect(primaryCount(f, "OPS_MAINTENANCE_PRUNE")).toBe(2);
  } finally { wait.gate.resolve(); await Promise.allSettled([pending]); }
});

test("actual failed login retains its 401 and primary historical audit after real human Sign transport refusal", async () => {
  const f = fixture(), api = await server(f), before = f.snapshot(), real = f.provider.sign.bind(f.provider), fault = new Error("owned file transport refusal after real crypto");
  let crypto = 0;
  const calls = vi.spyOn(f.provider, "sign").mockImplementation(async (...args) => {
    const answer = await real(...args);
    if (args[0].id === "artifact-seal") { expect(answer).toHaveLength(64); crypto++; throw fault; }
    return answer;
  });
  const response = await fetch(api.url + "/auth/login", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "wrong-owned-password" }) });
  expect(response.status).toBe(401); await response.json(); expect(crypto).toBe(1);
  expect(calls.mock.calls.filter(([ref]) => ref.id === "artifact-seal")).toHaveLength(1); expect(f.snapshot()).toEqual(before);
  expect(primaryCount(f, "HUMAN_LOGIN_FAILED")).toBe(1);
  vi.restoreAllMocks();
  const again = await fetch(api.url + "/auth/login", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "wrong-owned-password" }) });
  expect(again.status).toBe(401); await again.json();
  expect(f.entries().at(-1)).toMatchObject({ type: "HUMAN_LOGIN_FAILED", username: "owner" });
  expect(verifyHumanActionLog(f.workspace).ok).toBe(true); expect(primaryCount(f, "HUMAN_LOGIN_FAILED")).toBe(2);
});

test.each(["malformed", "cannot retire"] as const)("a previous sign-in that is %s must not produce a successful replacement audit", async problem => {
  const f = fixture(), api = await server(f);
  const files = await import("../../src/utils/fs.js");
  const write = files.writeFileAtomic;
  let priorFile = "";
  authApi.forEachSessionRecord(f.workspace, path => { priorFile = path; });
  const issued = vi.spyOn(authApi, "createPasswordSession");
  const incoming = problem === "malformed" ? "%xx" : f.session.token;
  if (problem === "cannot retire") vi.spyOn(files, "writeFileAtomic").mockImplementation((...args) => {
    if (args[0] === priorFile) throw new Error("fixture browser record unavailable");
    return write(...args);
  });
  const login = await fetch(api.url + "/auth/login", { method: "POST",
    headers: { "content-type": "application/json", cookie: "amc_session=" + incoming },
    body: JSON.stringify({ username: "owner", password: "owned-owner-password", ...fixtureLogin(f.workspace) }) });
  expect(login.status).toBe(problem === "malformed" ? 400 : 409);
  expect(primaryCount(f, "HUMAN_LOGIN_SUCCESS")).toBe(0);
  expect(f.entries().some(row => row.type === "HUMAN_LOGIN_SUCCESS")).toBe(false);
  expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: f.session.token }).ok).toBe(true);
  if (problem === "malformed") expect(issued).not.toHaveBeenCalled();
  else {
    const replacement = await issued.mock.results[0]!.value;
    expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: replacement.token }).ok).toBe(false);
    expect(primaryCount(f, "HUMAN_LOGIN_FAILED")).toBe(1);
  }
});

test.each(["amc_session=", "amc_session", "amc_session=invalid", "amc_session=x.y", "amc_session=%", "amc_session=a; amc_session=b"])(
  "a damaged browser cookie (%s) is cleared before issuing a sign-in", async cookie => {
    const f = fixture(), api = await server(f);
    const issued = vi.spyOn(authApi, "createPasswordSession");
    const response = await fetch(api.url + "/auth/login", { method: "POST", headers: { "content-type": "application/json", cookie: cookie.replaceAll("amc_session", sessionCookie(f.workspace)) },
      body: JSON.stringify({ username: "owner", password: "owned-owner-password", ...fixtureLogin(f.workspace) }) });
    expect(response.status).toBe(400);
    expect(response.headers.get("set-cookie")).toContain(`${sessionCookie(f.workspace)}=;`);
    expect(issued).not.toHaveBeenCalled();
    expect(primaryCount(f, "HUMAN_LOGIN_SUCCESS")).toBe(0);
    expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: f.session.token }).ok).toBe(true);
  });

test("two sign-ins replacing the same cookie cannot both deliver a session", async () => {
  const f = fixture(), api = await server(f);
  const username = "parallel-owner-view", password = "owned-operator-pass-123";
  authApi.addUser({ workspace: f.workspace, username, password, roles: ["VIEWER"] });
  const signIn = () => fetch(api.url + "/auth/login", { method: "POST",
    headers: { "content-type": "application/json", cookie: "amc_session=" + f.session.token },
    body: JSON.stringify({ username, password }), signal: AbortSignal.timeout(25_000) });
  const issued = vi.spyOn(authApi, "createPasswordSession");
  const wait = pauseHuman(f), pending = signIn();
  try {
    await reached(wait, pending);
    const proposed = await issued.mock.results[0]!.value;
    expect.soft(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: proposed.token }).ok).toBe(false);
    const latest = await signIn();
    expect(latest.status).toBe(200);
    const current = latest.headers.get("set-cookie")!.split(";", 1)[0]!.replace(/^amc_session(?:_[0-9a-f]{10})?=/, "");
    await latest.json();
    wait.gate.resolve();
    const losing = await pending;
    expect.soft(losing.status).toBe(409);
    expect.soft(losing.headers.has("set-cookie")).toBe(false);
    expect.soft(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: current }).ok).toBe(true);
    expect.soft(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: proposed.token }).ok).toBe(false);
    expect.soft(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: f.session.token }).ok).toBe(false);
    expect(primaryCount(f, "HUMAN_LOGIN_SUCCESS")).toBe(1);
  } finally { wait.gate.resolve(); await Promise.allSettled([pending]); }
}, 60_000);


test("a password reset during the login audit leaves a pending browser grant disabled", async () => {
  const f = fixture(), api = await server(f);
  const username = "reset-during-sign", password = "owned-viewer-pass-726";
  authApi.addUser({ workspace: f.workspace, username, password, roles: ["VIEWER"] });
  const issued = vi.spyOn(authApi, "createPasswordSession"), wait = pauseHuman(f);
  const pending = fetch(api.url + "/auth/login", { method: "POST",
    headers: { "content-type": "application/json", cookie: "amc_session=" + f.session.token },
    body: JSON.stringify({ username, password }) });
  try {
    await reached(wait, pending);
    const next = await issued.mock.results[0]!.value;
    await authApi.setUserPasswordAsync({ workspace: f.workspace, username, password: "replacement-account-secret-709" });
    wait.gate.resolve();
    const response = await pending;
    expect(response.status).toBe(409);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: next.token }).ok).toBe(false);
    expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: f.session.token }).ok).toBe(true);
    expect(primaryCount(f, "HUMAN_LOGIN_SUCCESS")).toBe(0);
  } finally { wait.gate.resolve(); await Promise.allSettled([pending]); }
}, 60_000);

test("an unfinished owner challenge cannot retire a newer sign-in or consume its code", async () => {
  const f = fixture(), api = await server(f);
  const proof = fixtureLogin(f.workspace), credentials = { username: "owner", password: "owned-owner-password" };
  const viewer = { username: "read-only", password: "owned-viewer-password" };
  authApi.addUser({ workspace: f.workspace, ...viewer, roles: ["VIEWER"] });
  const post = (route: string, body: object, cookie?: string) => fetch(api.url + route, { method: "POST",
    headers: { "content-type": "application/json", origin: api.url, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  const step = await post("/auth/login", credentials);
  expect(step.status).toBe(202);
  const check = step.headers.get("set-cookie")!.split(";")[0]!;
  expect(check.startsWith("amc_owner_check=")).toBe(true);
  // The second request began before it had the challenge cookie. Both
  // cookies reach the old tab by the time the person submits the code.
  const other = await post("/auth/login", viewer);
  expect(other.status).toBe(200);
  const next = other.headers.get("set-cookie")!.split(";")[0]!;
  expect(next).toMatch(/^amc_session(?:_[0-9a-f]{10})?=/);
  const stale = await post("/auth/owner-check", proof, check + "; " + next);
  expect(stale.status).toBe(401);
  expect(stale.headers.get("set-cookie")).toBeNull();
  expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: next.replace(/^amc_session(?:_[0-9a-f]{10})?=/, "") }).ok).toBe(true);
  expect((await post("/auth/login", { ...credentials, ...proof }, next)).status).toBe(200);
}, 60_000);

test("failed sign-in counters block activation after verification and restore the previous cookie", async () => {
  const f = fixture();
  const counters = await import("../../src/studio/loginThrottle.js"), create = counters.createLoginThrottle;
  let blocked = false;
  vi.spyOn(counters, "createLoginThrottle").mockImplementation(options => ({
    ...create(options), succeed() { blocked = true; throw new Error("fixture login counter unavailable"); }
  }));
  const api = await server(f);
  const issued = vi.spyOn(authApi, "createPasswordSession");
  const response = await fetch(api.url + "/auth/login", { method: "POST",
    headers: { "content-type": "application/json", cookie: "amc_session=" + f.session.token },
    body: JSON.stringify({ username: "owner", password: "owned-owner-password", ...fixtureLogin(f.workspace) }) });
  expect(blocked).toBe(true);
  expect(response.status).toBe(503);
  expect(response.headers.get("set-cookie")).toBeNull();
  const { token } = await issued.mock.results[0]!.value;
  expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token }).ok).toBe(false);
  expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: f.session.token }).ok).toBe(true);
  expect(f.entries().at(-1)).toMatchObject({ type: "HUMAN_LOGIN_FAILED" });
  expect(primaryCount(f, "HUMAN_LOGIN_FAILED")).toBe(1);
});

test.each([false, true])("a failed activation after authentication records the failed delivery even with restoration refusal %s", async cannotRestore => {
  const f = fixture(), api = await server(f);
  const files = await import("../../src/utils/fs.js"), write = files.writeFileAtomic;
  const issued = vi.spyOn(authApi, "createPasswordSession");
  let staged = "", blocked = false;
  vi.spyOn(files, "writeFileAtomic").mockImplementation((...args) => {
    if (dirname(args[0]) === sessionsDir(f.workspace)) {
      const entry = JSON.parse(String(args[1]));
      if (blocked && cannotRestore) throw new Error("fixture session storage read-only");
      if (entry.pendingLogin) staged = args[0];
      if (args[0] === staged && !entry.revoked) { blocked = true; throw new Error("fixture activation unavailable"); }
    }
    return write(...args);
  });
  const response = await fetch(api.url + "/auth/login", { method: "POST",
    headers: { "content-type": "application/json", cookie: "amc_session=" + f.session.token },
    body: JSON.stringify({ username: "owner", password: "owned-owner-password", ...fixtureLogin(f.workspace) }) });
  expect(blocked).toBe(true);
  expect(response.status).toBe(503);
  expect(response.headers.get("set-cookie")).toBeNull();
  const { token } = await issued.mock.results[0]!.value;
  expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token }).ok).toBe(false);
  expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: f.session.token }).ok).toBe(!cannotRestore);
  expect(f.entries().at(-1)).toMatchObject({ type: "HUMAN_LOGIN_FAILED" });
  expect(primaryCount(f, "HUMAN_LOGIN_FAILED")).toBe(1);
});


test("a required primary audit failure keeps the previous sign-in and publishes no secondary success", async () => {
  const f = fixture(), api = await server(f);
  const ledgerModule = await import("../../src/ledger/ledger.js");
  const open = ledgerModule.openLedger;
  const issued = vi.spyOn(authApi, "createPasswordSession");
  let failed = false;
  const files = await import("../../src/utils/fs.js"), write = files.writeFileAtomic;
  const storage = vi.spyOn(files, "writeFileAtomic").mockImplementation((...args) => {
    if (failed && dirname(args[0]) === sessionsDir(f.workspace) && String(args[1]).includes('"revoked": true'))
      throw new Error("fixture revocation unavailable after the audit failure");
    return write(...args);
  });
  const audit = vi.spyOn(ledgerModule, "openLedger").mockImplementation((...args) => {
    if (args[0] === f.workspace && issued.mock.calls.length && !failed) {
      failed = true;
      throw new Error("fixture primary audit unavailable");
    }
    return open(...args);
  });
  const response = await fetch(api.url + "/auth/login", { method: "POST",
    headers: { "content-type": "application/json", cookie: "amc_session=" + f.session.token },
    body: JSON.stringify({ username: "owner", password: "owned-owner-password", ...fixtureLogin(f.workspace) }) });
  audit.mockRestore(); storage.mockRestore();
  expect(failed).toBe(true);
  expect(response.status).toBeGreaterThanOrEqual(500);
  const { token } = await issued.mock.results[0]!.value;
  expect(response.headers.get("set-cookie") ?? "").not.toContain(token);
  expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token }).ok).toBe(false);
  expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: f.session.token }).ok).toBe(true);
  expect(primaryCount(f, "HUMAN_LOGIN_SUCCESS")).toBe(0);
  expect(f.entries().some(row => row.type === "HUMAN_LOGIN_SUCCESS")).toBe(false);
});

test("login keeps the old sign-in if the new session is revoked during signing", async () => {
  const f = fixture(), api = await server(f), realCreate = authApi.createPasswordSession;
  let issued: Awaited<ReturnType<typeof authApi.createPasswordSession>> | undefined;
  vi.spyOn(authApi, "createPasswordSession").mockImplementation(async (...args) => { const value = await realCreate(...args); issued = value; return value; });
  const wait = pauseHuman(f), pending = fetch(api.url + "/auth/login", { method: "POST", headers: { "content-type": "application/json", cookie: "amc_session=" + f.session.token },
    body: JSON.stringify({ username: "owner", password: "owned-owner-password", ...fixtureLogin(f.workspace) }) });
  try {
    await reached(wait, pending); expect(issued).toBeDefined(); expect(issued!.token).not.toBe(f.session.token);
    authApi.revokeSessionByToken({ workspace: f.workspace, token: issued!.token });
    expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: issued!.token }).ok).toBe(false);
    expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: f.session.token }).ok).toBe(true);
    wait.gate.resolve(); const response = await pending; expect(response.status).toBe(409); await response.json();
    expect(response.headers.get("set-cookie") ?? "").not.toContain("amc_session=" + issued!.token);
    expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token: f.session.token }).ok).toBe(true);
    expect(f.entries().at(-1)).toMatchObject({ type: "HUMAN_LOGIN_FAILED", username: "owner" });
    expect(primaryCount(f, "HUMAN_LOGIN_SUCCESS")).toBe(0);
    expect(primaryCount(f, "HUMAN_LOGIN_FAILED")).toBe(1);
    vi.restoreAllMocks();
    const fresh = await fetch(api.url + "/auth/login", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "owner", password: "owned-owner-password", ...fixtureLogin(f.workspace) }) });
    expect(fresh.status).toBe(200); await fresh.json();
    const token = fresh.headers.get("set-cookie")!.split(";", 1)[0]!.replace(/^amc_session(?:_[0-9a-f]{10})?=/, "");
    expect(authApi.verifyTrackedSessionToken({ workspace: f.workspace, token }).ok).toBe(true);
    expect(f.entries().at(-1)).toMatchObject({ type: "HUMAN_LOGIN_SUCCESS", username: "owner" });
    expect(verifyHumanActionLog(f.workspace).ok).toBe(true); expect(primaryCount(f, "HUMAN_LOGIN_SUCCESS")).toBe(1);
  } finally { wait.gate.resolve(); await Promise.allSettled([pending]); }
});

test("a genuine secondary signature-file publication failure leaves primary cache effect and Ledger audit successful", async () => {
  const f = fixture(), api = await server(f), before = f.snapshot(), original = fs.renameSync, fault = Object.assign(new Error("owned secondary signature EIO"), { code: "EIO" });
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => { if (String(to) === f.paths[2]) throw fault; return original(from, to); }); syncBuiltinESMExports();
  const response = await postPrune(api, f.session), body = await response.json();
  expect(response.status).toBe(200); expect(body.removedGenericCacheFiles).toContain(".amc/cache/owned-old-cache.json"); expect(fs.existsSync(f.target)).toBe(false);
  expect(primaryCount(f, "OPS_MAINTENANCE_PRUNE")).toBe(1); expect(f.snapshot()[0]).not.toEqual(before[0]); expect(f.snapshot()[2]).toEqual(before[2]);
  expect(verifyHumanActionLog(f.workspace).ok).toBe(false); expect(fs.existsSync(join(f.workspace, ".amc", ".human-action-log.lock"))).toBe(false);
});
