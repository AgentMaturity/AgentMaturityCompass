import { createServer, type IncomingMessage, type ServerResponse, request as httpRequest } from "node:http";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { canonicalize } from "../src/utils/json.js";
import { applyMembershipRolesFromSource, revokeMembershipRolesFromSource, disableHostUser, grantMembership, revokeMembershipRole, workspaceRolesForUser, createHostUser, createWorkspaceRecord, findHostUserById, initHostDb, openHostDb, rolesForUserIdInWorkspace } from "../src/workspaces/hostDb.js";
import { hostWorkspaceDir } from "../src/workspaces/workspacePaths.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";
import {
  identityInitCli,
  identityMappingAddCli,
  identityProviderAddOidcCli,
  identityProviderAddSamlCli,
  scimInitCli,
  scimTokenCreateCli
} from "../src/identity/identityCli.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { loadIdentityConfig, saveIdentityConfig } from "../src/identity/identityConfig.js";
import { getHostVaultSecret } from "../src/identity/hostVault.js";
import YAML from "yaml";

const roots: string[] = [];

function newDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function b64url(input: Buffer | string): string {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input, "utf8");
  return bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function parseSetCookie(headers: Record<string, string | string[] | undefined>): string {
  const raw = headers["set-cookie"];
  if (Array.isArray(raw)) {
    return raw[0] ?? "";
  }
  return String(raw ?? "");
}

async function pickPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
  const addr = server.address();
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  if (!addr || typeof addr === "string") {
    throw new Error("failed to allocate port");
  }
  return addr.port;
}

async function httpCall(params: {
  url: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  const rawBody = params.body ?? "";
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      params.url,
      {
        method: params.method,
        headers: {
          connection: "close",
          ...(rawBody
            ? {
                "content-length": String(Buffer.byteLength(rawBody))
              }
            : {}),
          ...(params.headers ?? {})
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers as Record<string, string | string[] | undefined>,
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    );
    req.on("error", rejectPromise);
    if (rawBody) {
      req.write(rawBody);
    }
    req.end();
  });
}

function initHostWorkspace(prefix: string): { hostDir: string; workspaceDir: string } {
  const hostDir = newDir(prefix);
  process.env.AMC_HOST_VAULT_PASSPHRASE = "identity-host-passphrase";
  process.env.AMC_VAULT_PASSPHRASE = "identity-workspace-passphrase";
  initHostDb(hostDir);
  createWorkspaceRecord({
    hostDir,
    workspaceId: "default",
    name: "Default Workspace"
  });
  const workspaceDir = hostWorkspaceDir(hostDir, "default");
  initWorkspace({
    workspacePath: workspaceDir,
    trustBoundaryMode: "isolated"
  });
  return { hostDir, workspaceDir };
}

function jwtSignRs256(params: {
  privateKeyPem: string;
  kid: string;
  payload: Record<string, unknown>;
}): string {
  const header = {
    alg: "RS256",
    typ: "JWT",
    kid: params.kid
  };
  const encodedHeader = b64url(JSON.stringify(header));
  const encodedPayload = b64url(JSON.stringify(params.payload));
  const input = `${encodedHeader}.${encodedPayload}`;
  const signature = sign("sha256", Buffer.from(input, "utf8"), params.privateKeyPem);
  return `${input}.${b64url(signature)}`;
}

function createFakeOidcProvider(params: {
  issuerBase: string;
  clientId: string;
  clientSecret: string;
  kid?: string;
  emailVerified?: boolean | "missing";
  /** Claims added to every ID token, read at token time so one provider can answer with different ones. */
  extraClaims?: () => Record<string, unknown>;
}): {
  server: ReturnType<typeof createServer>;
  close: () => Promise<void>;
} {
  const kid = params.kid ?? "oidc-test-kid";
  // P2-07 admits RS256, PS256 and ES256 only; EdDSA is refused.
  const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateKeyPem = keyPair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const publicJwk = keyPair.publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  const codeNonce = new Map<string, string>();

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", params.issuerBase);
    if (url.pathname === "/.well-known/openid-configuration") {
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          issuer: params.issuerBase,
          authorization_endpoint: `${params.issuerBase}/authorize`,
          token_endpoint: `${params.issuerBase}/token`,
          jwks_uri: `${params.issuerBase}/jwks`
        })
      );
      return;
    }
    if (url.pathname === "/jwks") {
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          keys: [
            {
              ...publicJwk,
              kid,
              alg: "RS256",
              use: "sig"
            }
          ]
        })
      );
      return;
    }
    if (url.pathname === "/authorize") {
      const state = url.searchParams.get("state") ?? "";
      const nonce = url.searchParams.get("nonce") ?? "";
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      const code = `code_${randomUUID().replace(/-/g, "")}`;
      codeNonce.set(code, nonce);
      const next = new URL(redirectUri);
      next.searchParams.set("code", code);
      next.searchParams.set("state", state);
      res.statusCode = 302;
      res.setHeader("location", next.toString());
      res.end();
      return;
    }
    if (url.pathname === "/token") {
      const body = await new Promise<string>((resolvePromise) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        req.on("end", () => resolvePromise(Buffer.concat(chunks).toString("utf8")));
      });
      const form = new URLSearchParams(body);
      if (form.get("client_id") !== params.clientId || form.get("client_secret") !== params.clientSecret) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "invalid_client" }));
        return;
      }
      const code = form.get("code") ?? "";
      const nonce = codeNonce.get(code) ?? "missing";
      const now = Math.floor(Date.now() / 1000);
      const payload: Record<string, unknown> = {
        iss: params.issuerBase,
        aud: params.clientId,
        iat: now,
        exp: now + 600,
        sub: "oidc-user-1",
        name: "OIDC User",
        nonce,
        groups: ["amc-ws-default-owner"]
      };
      if (params.emailVerified !== "missing") {
        payload.email_verified = params.emailVerified ?? true;
      }
      if (code === "badnonce") {
        payload.nonce = "wrong-nonce";
      }
      if (code !== "noemail") {
        payload.email = "sso-user@example.com";
      }
      Object.assign(payload, params.extraClaims?.() ?? {});
      const idToken = jwtSignRs256({
        privateKeyPem,
        kid,
        payload
      });
      const finalToken =
        code === "badsig"
          ? `${idToken.slice(0, idToken.lastIndexOf(".") + 1)}${b64url(Buffer.from("tampered", "utf8"))}`
          : idToken;
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          access_token: "fake-access-token",
          token_type: "Bearer",
          id_token: finalToken
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end("not found");
  });

  return {
    server,
    close: async () => {
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  };
}

function buildCompactSamlResponse(params: {
  idpIssuer: string;
  audience: string;
  inResponseTo: string;
  subject: string;
  email: string;
  groups: string[];
  privateKeyPem: string;
}): string {
  const base = {
    issuer: params.idpIssuer,
    audience: params.audience,
    inResponseTo: params.inResponseTo,
    subject: params.subject,
    email: params.email,
    name: "SAML User",
    groups: params.groups,
    notBefore: Date.now() - 60_000,
    notOnOrAfter: Date.now() + 5 * 60_000
  };
  const payloadBytes = Buffer.from(
    canonicalize({
      ...base,
      signature: undefined
    }),
    "utf8"
  );
  const signature = sign(null, payloadBytes, params.privateKeyPem);
  const assertion = {
    ...base,
    signature: b64url(signature)
  };
  return Buffer.from(JSON.stringify(assertion), "utf8").toString("base64");
}

async function repeatOidcLogin(routerPort: number, providerId: string, previous = "") {
  const sessionCookie = previous.split(";")[0] ?? "";
  const login = await httpCall({ url: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/${providerId}/login`,
    method: "GET", headers: { cookie: sessionCookie } });
  expect(login.status).toBe(302);
  const authorizeUrl = String(login.headers.location ?? "");
  const authorize = await httpCall({ url: authorizeUrl, method: "GET" });
  const retry = () => httpCall({ url: String(authorize.headers.location ?? ""), method: "GET",
    headers: { cookie: [sessionCookie, parseSetCookie(login.headers).split(";")[0]].filter(Boolean).join("; ") } });
  const callback = await retry();
  return { retry, acrValues: new URL(authorizeUrl).searchParams.get("acr_values"), status: callback.status, body: callback.body,
    cookie: parseSetCookie(callback.headers), session: parseSetCookie(callback.headers).includes("amc_session=") };
}

async function mappingHost() {
  vi.stubEnv("AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK", "1");
  const { hostDir } = initHostWorkspace("amc-sign-in-mapping-");
  const routerPort = await pickPort(), oidcPort = await pickPort();
  const issuer = `http://127.0.0.1:${oidcPort}`;
  const clientSecretFile = join(hostDir, "client");
  writeFileSync(clientSecretFile, "identity-test-client");
  identityInitCli(hostDir);
  identityProviderAddOidcCli({ hostDir, providerId: "roles", displayName: "Role fixture", issuer,
    clientId: "test-client", clientSecretFile, redirectUri: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/roles/callback` });
  identityMappingAddCli({ hostDir, group: "editors", workspaceId: "default", roles: ["OPERATOR", "AUDITOR"] });
  identityMappingAddCli({ hostDir, group: "readers", workspaceId: "default", roles: ["VIEWER"] });
  identityMappingAddCli({ hostDir, group: "admins", hostAdmin: true });
  const target = { hostDir, username: "sso-user@example.com", workspaceId: "default" };
  let claims: Record<string, unknown> = {};
  const provider = createFakeOidcProvider({ issuerBase: issuer, clientId: "test-client", clientSecret: "identity-test-client",
    extraClaims: () => claims });
  await new Promise<void>(ready => provider.server.listen(oidcPort, "127.0.0.1", ready));
  const host = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: routerPort, defaultWorkspaceId: "default" });
  return {
    target,
    roles: () => workspaceRolesForUser(target),
    login(groups: string[], fields: Record<string, unknown> = {}, previous = "") {
      claims = { groups, ...fields };
      return repeatOidcLogin(routerPort, "roles", previous);
    },
    workspaces(cookie: string) {
      return httpCall({ url: `http://127.0.0.1:${routerPort}/host/api/workspaces`, method: "GET", headers: { cookie } });
    },
    async close() { await host.close(); await provider.close(); },
  };
}

describe("enterprise identity (OIDC/SAML/SCIM)", () => {
  test("OIDC replaces group roles on every completed sign-in, even when no group remains", async () => {
    const f = await mappingHost();
    try {
      const first = await f.login(["editors"]);
      expect(first.status).toBe(302);
      expect(f.roles()).toEqual(["AUDITOR", "OPERATOR"]);
      expect((await f.login(["readers"])).status).toBe(302);
      expect(f.roles()).toEqual(["VIEWER"]);
      expect((await f.login([])).status).toBe(302);
      expect(f.roles()).toEqual([]);
      expect((await f.workspaces(first.cookie)).body).not.toContain('"workspaceId":"default"');
    } finally { await f.close(); }
  }, 40_000);

  test("an independent manual grant survives removal from the same group until manually revoked", async () => {
    const f = await mappingHost();
    try {
      expect((await f.login(["editors"])).status).toBe(302);
      const selected = { ...f.target, role: "AUDITOR" as const };
      grantMembership(selected);
      expect((await f.login(["readers"])).status).toBe(302);
      expect(f.roles()).toEqual(["AUDITOR", "VIEWER"]);
      revokeMembershipRole(selected);
      expect((await f.login(["editors"])).status).toBe(302);
      expect((await f.login([])).status).toBe(302);
      expect(f.roles()).toEqual([]);
    } finally { await f.close(); }
  }, 40_000);

  test("a provider cannot reactivate a locally disabled account", async () => {
    const f = await mappingHost();
    try {
      const first = await f.login(["readers"]);
      expect(first.status).toBe(302);
      disableHostUser(f.target.hostDir, f.target.username);
      const attempt = await f.login(["admins", "editors"]);
      expect(attempt.status).toBe(401);
      expect(attempt.session).toBe(false);
      expect((await f.workspaces(first.cookie)).status).toBe(401);
      expect(f.roles()).toEqual([]);
    } finally { await f.close(); }
  }, 40_000);

  test("a failed informational digest refresh leaves a committed sign-in usable", async () => {
    const f = await mappingHost();
    const files = await import("../src/utils/fs.js");
    const { default: Database } = await import("better-sqlite3");
    const write = files.writeFileAtomic;
    let failed = false;
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const digest = vi.spyOn(files, "writeFileAtomic").mockImplementation((path, data, mode) => {
      if (!failed && path === join(f.target.hostDir, "host.db.sha256")) {
        const db = new Database(join(f.target.hostDir, "host.db"), { readonly: true });
        try {
          if (db.prepare("SELECT 1 FROM host_audit WHERE event_type = 'OIDC_LOGIN_COMPLETED'").get()) {
            failed = true;
            throw new Error("test-only digest write failure");
          }
        } finally { db.close(); }
      }
      return write(path, data, mode);
    });
    try {
      const success = await f.login(["readers"]);
      expect(failed).toBe(true);
      expect(success.status).toBe(302);
      expect(success.session).toBe(true);
      expect(warning).toHaveBeenCalledWith(expect.stringContaining("host database digest"), { code: "AMC_HOST_DIGEST_UNAVAILABLE" });
      expect(f.roles()).toEqual(["VIEWER"]);
      expect((await f.workspaces(success.cookie)).status).toBe(200);
    } finally { digest.mockRestore(); warning.mockRestore(); await f.close(); }
  }, 40_000);

  test.each(["session", "audit"])("a failed %s write after mapping rolls back all new privileges", async fault => {
    const f = await mappingHost();
    try {
      const first = await f.login([]);
      expect(first.status).toBe(302);
      const handle = openHostDb(f.target.hostDir);
      try {
        const insertion = fault === "session" ? "host_sessions" : "host_audit WHEN NEW.event_type = 'OIDC_LOGIN_COMPLETED'";
        handle.db.exec(`CREATE TRIGGER fail_commit BEFORE INSERT ON ${insertion}
          BEGIN SELECT RAISE(ABORT, 'test identity write failure'); END`);
      } finally { handle.close(); }
      const refused = await f.login(["editors", "admins"], {}, first.cookie);
      expect(refused.status).toBe(401);
      expect(refused.session).toBe(false);
      expect((await refused.retry()).status).toBe(400);
      expect(f.roles()).toEqual([]);
      const prior = await f.workspaces(first.cookie);
      expect(prior.status).toBe(200);
      expect(prior.body).not.toContain('"workspaceId":"default"');
      const rows = openHostDb(f.target.hostDir);
      try {
        expect(rows.db.prepare("SELECT COUNT(*) AS n FROM host_sessions WHERE revoked = 0").get()).toEqual({ n: 1 });
      } finally { rows.close(); }
    } finally { await f.close(); }
  }, 40_000);

  test("refresh removes old noncanonical sign-in sources without displacing directory or direct roles", async () => {
    const f = await mappingHost();
    try {
      expect((await f.login(["editors"])).status).toBe(302);
      const { hostDir, workspaceId } = f.target;
      const handle = openHostDb(hostDir);
      let userId: string;
      try {
        userId = (handle.db.prepare("SELECT user_id FROM users WHERE username_lc = ?").get(f.target.username) as {user_id:string}).user_id;
        // Previously AMC trimmed the user binding while retaining the raw source text.
        handle.db.prepare("UPDATE membership_sources SET source_id = ? WHERE user_id = ? AND source_type = 'SSO_GROUP'")
          .run("roles: oidc-user-1 ", userId);
      } finally { handle.close(); }
      grantMembership({ ...f.target, role: "VIEWER" });
      const directory = { hostDir, userId, sourceId: "finance", sourceType: "SCIM_GROUP" as const };
      applyMembershipRolesFromSource({ ...directory, workspaceId, roles: ["AUDITOR"] });
      expect((await f.login([])).status).toBe(302);
      expect(f.roles()).toEqual(["AUDITOR", "VIEWER"]);
      revokeMembershipRolesFromSource(directory);
      expect(f.roles()).toEqual(["VIEWER"]);
      applyMembershipRolesFromSource({ ...directory, workspaceId, roles: ["AUDITOR"] });
      expect((await f.login(["editors"])).status).toBe(302);
      revokeMembershipRolesFromSource(directory);
      expect(f.roles()).toEqual(["AUDITOR", "OPERATOR", "VIEWER"]);
      expect((await f.login([])).status).toBe(302);
      expect(f.roles()).toEqual(["VIEWER"]);
    } finally { await f.close(); }
  }, 40_000);

  test("a failed group update cannot partially grant host or workspace privileges", async () => {
    const f = await mappingHost();
    try {
      const first = await f.login([]);
      expect(first.status).toBe(302);
      identityMappingAddCli({ hostDir: f.target.hostDir, group: "broken", workspaceId: "missing", roles: ["OWNER"] });
      const broken = await f.login(["admins", "editors", "broken"]);
      expect(broken.status).toBe(401);
      expect(broken.session).toBe(false);
      expect(f.roles()).toEqual([]);
      expect((await f.workspaces(first.cookie)).body).not.toContain('"workspaceId":"default"');
    } finally { await f.close(); }
  }, 40_000);

  test("OIDC provider add bootstraps host identity config on a fresh host", () => {
    const hostDir = newDir("amc-identity-oidc-fresh-");
    process.env.AMC_HOST_VAULT_PASSPHRASE = "identity-host-passphrase";
    const clientSecretFile = join(hostDir, "oidc-secret.txt");
    writeFileSync(clientSecretFile, "oidc-secret-value");

    const out = identityProviderAddOidcCli({
      hostDir,
      providerId: "okta",
      issuer: "https://okta.example.com/oauth2/default",
      clientId: "amc-client",
      clientSecretFile,
      redirectUri: "https://amc.example.com/host/api/auth/oidc/okta/callback"
    });
    const config = loadIdentityConfig(hostDir);

    expect(out.path).toContain("identity.yaml");
    expect(config.identity.providers.map((provider) => provider.id)).toContain("okta");
  });

  test("OIDC auth code + PKCE flow creates session and mapped workspace roles", async () => {
    const { hostDir } = initHostWorkspace("amc-identity-oidc-");
    const routerPort = await pickPort();
    const oidcPort = await pickPort();
    const issuer = `http://127.0.0.1:${oidcPort}`;
    const clientSecretFile = join(hostDir, "oidc-secret.txt");
    writeFileSync(clientSecretFile, "super-secret-client");

    identityInitCli(hostDir);
    identityProviderAddOidcCli({
      hostDir,
      providerId: "testoidc",
      displayName: "Test OIDC",
      issuer,
      clientId: "amc-client",
      clientSecretFile,
      redirectUri: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/testoidc/callback`
    });
    identityMappingAddCli({
      hostDir,
      group: "amc-ws-default-owner",
      workspaceId: "default",
      roles: ["OWNER", "AUDITOR"]
    });

    const provider = createFakeOidcProvider({
      issuerBase: issuer,
      clientId: "amc-client",
      clientSecret: "super-secret-client"
    });
    await new Promise<void>((resolvePromise) => provider.server.listen(oidcPort, "127.0.0.1", () => resolvePromise()));
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port: routerPort,
      defaultWorkspaceId: "default"
    });

    try {
      // P2-07: an HTTP identity provider is refused unless the loopback development opt-in is set.
      const refused = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/testoidc/login`,
        method: "GET"
      });
      expect(refused.status).toBe(400);
      expect(refused.headers.location).toBeUndefined();

      // This fake IdP is the test's subject and listens on literal 127.0.0.1 over HTTP.
      vi.stubEnv("AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK", "1");
      const login = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/testoidc/login`,
        method: "GET"
      });
      expect(login.status).toBe(302);
      const oidcCookie = parseSetCookie(login.headers).split(";")[0] ?? "";
      expect(oidcCookie).toContain("amc_oidc_state=");
      const providerRedirect = String(login.headers.location ?? "");
      expect(providerRedirect).toContain("/authorize");
      expect(new URL(providerRedirect).searchParams.has("acr_values"), "no required level: none is asked for").toBe(false);

      const authorize = await httpCall({
        url: providerRedirect,
        method: "GET"
      });
      expect(authorize.status).toBe(302);
      const callbackUrl = String(authorize.headers.location ?? "");
      expect(callbackUrl).toContain("/host/api/auth/oidc/testoidc/callback");

      const callback = await httpCall({
        url: callbackUrl,
        method: "GET",
        headers: {
          cookie: oidcCookie
        }
      });
      expect(callback.status).toBe(302);
      const sessionCookie = parseSetCookie(callback.headers);
      expect(sessionCookie).toContain("amc_session=");

      const me = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/me`,
        method: "GET",
        headers: {
          cookie: sessionCookie
        }
      });
      expect(me.status).toBe(200);
      expect(me.body).toContain("sso-user@example.com");

      const workspaces = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/workspaces`,
        method: "GET",
        headers: {
          cookie: sessionCookie
        }
      });
      expect(workspaces.status).toBe(200);
      expect(workspaces.body).toContain("\"workspaceId\":\"default\"");

      expect(callback.body.includes("super-secret-client")).toBe(false);
      expect(me.body.includes("super-secret-client")).toBe(false);
    } finally {
      await host.close();
      await provider.close();
    }
  }, 40_000);

  test("OIDC rejects identity tokens without an affirmative email_verified claim", async () => {
    const { hostDir } = initHostWorkspace("amc-identity-oidc-email-proof-");
    const routerPort = await pickPort();
    const oidcPort = await pickPort();
    const issuer = `http://127.0.0.1:${oidcPort}`;
    const clientSecretFile = join(hostDir, "oidc-secret.txt");
    writeFileSync(clientSecretFile, "oidc-email-proof-secret");

    identityInitCli(hostDir);
    identityProviderAddOidcCli({
      hostDir,
      providerId: "oidcemailproof",
      displayName: "OIDC Email Proof",
      issuer,
      clientId: "oidc-email-proof-client",
      clientSecretFile,
      redirectUri: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/oidcemailproof/callback`
    });

    const provider = createFakeOidcProvider({
      issuerBase: issuer,
      clientId: "oidc-email-proof-client",
      clientSecret: "oidc-email-proof-secret",
      emailVerified: "missing"
    });
    await new Promise<void>((resolvePromise) => provider.server.listen(oidcPort, "127.0.0.1", () => resolvePromise()));
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port: routerPort,
      defaultWorkspaceId: "default"
    });

    try {
      // This fake IdP is the test's subject and listens on literal 127.0.0.1 over HTTP.
      vi.stubEnv("AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK", "1");
      const login = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/oidcemailproof/login`,
        method: "GET"
      });
      expect(login.status).toBe(302);
      const oidcCookie = parseSetCookie(login.headers).split(";")[0] ?? "";
      const authorize = await httpCall({
        url: String(login.headers.location ?? ""),
        method: "GET"
      });
      expect(authorize.status).toBe(302);
      const callback = await httpCall({
        url: String(authorize.headers.location ?? ""),
        method: "GET",
        headers: {
          cookie: oidcCookie
        }
      });
      // P2-07 reports "OIDC email not verified", which the router answers 403 like a missing email.
      expect(callback.status).toBe(403);
      expect(callback.body).toContain("email not verified");
      expect(parseSetCookie(callback.headers)).not.toContain("amc_session=");
    } finally {
      await host.close();
      await provider.close();
    }
  }, 40_000);

  test("OIDC rejects bad state, bad nonce/signature, and missing email", async () => {
    const { hostDir } = initHostWorkspace("amc-identity-oidc-sec-");
    const routerPort = await pickPort();
    const oidcPort = await pickPort();
    const issuer = `http://127.0.0.1:${oidcPort}`;
    const clientSecretFile = join(hostDir, "oidc-secret.txt");
    writeFileSync(clientSecretFile, "oidc-sec-secret");

    identityInitCli(hostDir);
    identityProviderAddOidcCli({
      hostDir,
      providerId: "oidcsec",
      displayName: "OIDC Security",
      issuer,
      clientId: "oidc-sec-client",
      clientSecretFile,
      redirectUri: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/oidcsec/callback`
    });

    const provider = createFakeOidcProvider({
      issuerBase: issuer,
      clientId: "oidc-sec-client",
      clientSecret: "oidc-sec-secret"
    });
    await new Promise<void>((resolvePromise) => provider.server.listen(oidcPort, "127.0.0.1", () => resolvePromise()));
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port: routerPort,
      defaultWorkspaceId: "default"
    });

    try {
      // This fake IdP is the test's subject and listens on literal 127.0.0.1 over HTTP.
      vi.stubEnv("AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK", "1");
      const login = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/oidcsec/login`,
        method: "GET"
      });
      expect(login.status).toBe(302);
      const oidcCookie1 = parseSetCookie(login.headers).split(";")[0] ?? "";
      const state = new URL(String(login.headers.location ?? "")).searchParams.get("state") ?? "";
      expect(state.length).toBeGreaterThan(0);

      const wrongState = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/oidcsec/callback?code=badnonce&state=wrongstate`,
        method: "GET",
        headers: {
          cookie: oidcCookie1
        }
      });
      expect(wrongState.status).toBe(400);

      const badNonce = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/oidcsec/callback?code=badnonce&state=${encodeURIComponent(state)}`,
        method: "GET",
        headers: {
          cookie: oidcCookie1
        }
      });
      expect(badNonce.status).toBe(401);

      const login2 = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/oidcsec/login`,
        method: "GET"
      });
      const oidcCookie2 = parseSetCookie(login2.headers).split(";")[0] ?? "";
      const state2 = new URL(String(login2.headers.location ?? "")).searchParams.get("state") ?? "";
      const badSig = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/oidcsec/callback?code=badsig&state=${encodeURIComponent(state2)}`,
        method: "GET",
        headers: {
          cookie: oidcCookie2
        }
      });
      expect(badSig.status).toBe(401);

      const login3 = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/oidcsec/login`,
        method: "GET"
      });
      const oidcCookie3 = parseSetCookie(login3.headers).split(";")[0] ?? "";
      const state3 = new URL(String(login3.headers.location ?? "")).searchParams.get("state") ?? "";
      const noEmail = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/oidcsec/callback?code=noemail&state=${encodeURIComponent(state3)}`,
        method: "GET",
        headers: {
          cookie: oidcCookie3
        }
      });
      expect([401, 403]).toContain(noEmail.status);
    } finally {
      await host.close();
      await provider.close();
    }
  }, 40_000);

  test("OIDC refuses a sign-in whose acr is not exactly the required one or whose amr lacks a required value, and asks the provider for the required acr", async () => {
    const { hostDir } = initHostWorkspace("amc-identity-oidc-level-");
    const routerPort = await pickPort();
    const oidcPort = await pickPort();
    const issuer = `http://127.0.0.1:${oidcPort}`;
    const clientSecretFile = join(hostDir, "oidc-secret.txt");
    writeFileSync(clientSecretFile, "oidc-level-secret");
    identityInitCli(hostDir);
    const add = (providerId: string, level: { requiredAcr?: string; requiredAmr?: string[] }) => identityProviderAddOidcCli({ hostDir, providerId,
      issuer, clientId: "oidc-level-client", clientSecretFile, redirectUri: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/${providerId}/callback`, ...level });
    add("acrlevel", { requiredAcr: "urn:example:loa:mfa" });
    add("amrlevel", { requiredAmr: ["pwd", "otp"] });
    expect(loadIdentityConfig(hostDir).identity.providers.find((row) => row.id === "acrlevel")).toMatchObject({ oidc: { requiredAcr: "urn:example:loa:mfa" } });

    let claims: Record<string, unknown> = {};
    const provider = createFakeOidcProvider({ issuerBase: issuer, clientId: "oidc-level-client", clientSecret: "oidc-level-secret", extraClaims: () => claims });
    await new Promise<void>((resolvePromise) => provider.server.listen(oidcPort, "127.0.0.1", () => resolvePromise()));
    const host = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: routerPort, defaultWorkspaceId: "default" });
    const signIn = async (providerId: string, tokenClaims: Record<string, unknown>) => {
      claims = tokenClaims;
      return repeatOidcLogin(routerPort, providerId);
    };

    try {
      // This fake IdP is the test's subject and listens on literal 127.0.0.1 over HTTP.
      vi.stubEnv("AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK", "1");
      for (const [label, tokenClaims] of [["a lower acr", { acr: "urn:example:loa:pwd" }], ["no acr", {}], ["an acr list", { acr: ["urn:example:loa:mfa"] }]] as const) {
        const refused = await signIn("acrlevel", tokenClaims);
        expect(refused.acrValues, label).toBe("urn:example:loa:mfa");
        expect(refused.status, label).toBe(401);
        expect(refused.body, label).toContain("OIDC authentication level insufficient");
        expect(refused.session, label).toBe(false);
      }
      const acrOk = await signIn("acrlevel", { acr: "urn:example:loa:mfa" });
      expect(acrOk.status, acrOk.body).toBe(302);
      expect(acrOk.session).toBe(true);

      for (const [label, tokenClaims] of [["only a password", { amr: ["pwd"] }], ["no amr", {}], ["amr as a string", { amr: "pwd otp" }], ["mixed claim", { amr: ["pwd", "otp", 1] }]] as const) {
        const refused = await signIn("amrlevel", tokenClaims);
        expect(refused.acrValues, label).toBeNull();
        expect(refused.status, label).toBe(401);
        expect(refused.body, label).toContain("OIDC authentication level insufficient");
        expect(refused.session, label).toBe(false);
      }
      // A second provider's user is a second identity: one email address belongs to one provider's subject.
      const amrOk = await signIn("amrlevel", { amr: ["otp", "pwd", "hwk"], email: "amr-user@example.com", sub: "oidc-user-2" });
      expect(amrOk.status, amrOk.body).toBe(302);
      expect(amrOk.session).toBe(true);

      // Each level refusal leaves one host audit row with the provider and a reason code and nothing from the token;
      // each completed sign-in records the level the verified ID token stated.
      const handle = openHostDb(hostDir);
      const rows = (() => {
        try {
          return handle.db.prepare("SELECT event_type, meta_json FROM host_audit WHERE event_type IN ('OIDC_LOGIN_REFUSED', 'OIDC_LOGIN_COMPLETED') ORDER BY ts, rowid")
            .all() as Array<{ event_type: string; meta_json: string }>;
        } finally { handle.close(); }
      })();
      const refusedRows = rows.filter((row) => row.event_type === "OIDC_LOGIN_REFUSED").map((row) => JSON.parse(row.meta_json) as Record<string, unknown>);
      expect(refusedRows).toEqual([...Array(3).fill({ providerId: "acrlevel", reason: "AUTHENTICATION_LEVEL_INSUFFICIENT" }),
        ...Array(4).fill({ providerId: "amrlevel", reason: "AUTHENTICATION_LEVEL_INSUFFICIENT" })]);
      for (const row of rows.filter((item) => item.event_type === "OIDC_LOGIN_REFUSED")) {
        expect(row.meta_json).not.toMatch(/eyJ|urn:example|pwd|otp/);
      }
      const completed = rows.filter((row) => row.event_type === "OIDC_LOGIN_COMPLETED").map((row) => JSON.parse(row.meta_json) as Record<string, unknown>);
      expect(completed).toEqual([expect.objectContaining({ providerId: "acrlevel", acr: "urn:example:loa:mfa", amr: null }),
        expect.objectContaining({ providerId: "amrlevel", acr: null, amr: ["otp", "pwd", "hwk"] })]);
    } finally {
      await host.close();
      await provider.close();
    }
  }, 60_000);

  test("the add-oidc route answers a misspelled provider setting with 400, not a server error", async () => {
    const { handleIdentityRoute } = await import("../src/api/identityRouter.js");
    const server = createServer((req, res) => { void handleIdentityRoute(req.url ?? "", req.method ?? "", req, res, process.cwd()); });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const { port } = server.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/identity/provider/add-oidc`, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ hostDir: "unused-host", providerId: "misspelled",
          issuer: "https://idp.example", clientId: "client", clientSecretFile: "unused-secret.txt", redirectUri: "https://amc.example/cb", requireAcr: "x" }) });
      expect(response.status).toBe(400);
      expect((await response.json() as { error: string }).error).toContain("Unknown OIDC provider setting: requireAcr");
    } finally {
      await new Promise((done) => server.close(done));
    }
  });

  test("the add-oidc route answers a malformed level setting with 400 that names the setting, and sets a valid level", async () => {
    const { hostDir } = initHostWorkspace("amc-identity-oidc-level-route-");
    const clientSecretFile = join(hostDir, "oidc-secret.txt");
    writeFileSync(clientSecretFile, "route-level-client-secret");
    identityInitCli(hostDir);
    const { handleIdentityRoute } = await import("../src/api/identityRouter.js");
    const server = createServer((req, res) => { void handleIdentityRoute(req.url ?? "", req.method ?? "", req, res, process.cwd()); });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const base = { hostDir, providerId: "routelevel", issuer: "https://idp.example", clientId: "route-client", clientSecretFile,
      redirectUri: "https://amc.example/host/api/auth/oidc/routelevel/callback" };
    const oidc = () => {
      const provider = loadIdentityConfig(hostDir).identity.providers.find((row) => row.id === "routelevel");
      return provider?.type === "OIDC" ? provider.oidc : undefined;
    };
    try {
      const { port } = server.address() as { port: number };
      const post = (body: Record<string, unknown>) => fetch(`http://127.0.0.1:${port}/api/v1/identity/provider/add-oidc`, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      for (const [setting, bad] of [["requiredAcr", { requiredAcr: "" }], ["requiredAmr", { requiredAmr: [] }]] as const) {
        const refused = await post({ ...base, ...bad });
        expect(refused.status, setting).toBe(400);
        const { error } = await refused.json() as { error: string };
        expect(error, setting).toContain(`Invalid OIDC provider setting: ${setting}`);
        expect(error, setting).not.toContain("route-level-client-secret");
        expect(oidc(), setting).toBeUndefined();
      }
      const added = await post({ ...base, requiredAcr: "urn:example:loa:mfa", requiredAmr: ["pwd", "otp"] });
      expect(added.status, await added.clone().text()).toBe(201);
      expect(oidc()).toMatchObject({ requiredAcr: "urn:example:loa:mfa", requiredAmr: ["pwd", "otp"] });
    } finally {
      await new Promise((done) => server.close(done));
    }
  });

  test("the OIDC add and configure commands keep sign-in requirements through rotation and refuse an empty method", () => {
    const { hostDir } = initHostWorkspace("amc-identity-oidc-command-");
    identityInitCli(hostDir);
    const clientSecretFile = join(hostDir, "oidc-secret.txt");
    const configure = (command: string[], ...options: string[]) => spawnSync(process.execPath, [
      resolve("dist/cli.js"), ...command, "--host-dir", hostDir, "--id", "methods",
      "--issuer", "https://idp.example", "--client-id", "app", "--client-secret-file", clientSecretFile,
      "--redirect-uri", "https://amc.example/host/api/auth/oidc/methods/callback", ...options
    ], { encoding: "utf8", cwd: hostDir, timeout: 60_000 });
    const level = { requiredAcr: "urn:example:mfa", requiredAmr: ["pwd", "otp"] };
    const provider = () => loadIdentityConfig(hostDir).identity.providers.find(row => row.id === "methods");
    writeFileSync(clientSecretFile, "initial-fixture-secret");
    const added = configure(["identity", "provider", "add", "oidc"], "--required-acr", level.requiredAcr, "--required-amr", "pwd, otp");
    expect(added.status, added.stderr).toBe(0);
    expect(provider()).toMatchObject({ oidc: level });

    writeFileSync(clientSecretFile, "rotated-fixture-secret");
    const rotated = configure(["sso", "configure", "oidc"]);
    expect(rotated.status, rotated.stderr).toBe(0);
    expect(provider()).toMatchObject({ oidc: level });

    writeFileSync(clientSecretFile, "rejected-fixture-secret");
    const refused = configure(["sso", "configure", "oidc"], "--required-amr", "pwd,,otp");
    expect(refused.status).toBe(1);
    expect(refused.stdout + refused.stderr).toContain("requiredAmr");
    expect(refused.stdout + refused.stderr).not.toContain("rejected-fixture-secret");
    const compact = configure(["sso", "configure", "saml"], "--required-amr", "otp");
    expect(compact.status).toBe(1);
    expect(compact.stdout + compact.stderr).toContain("require an OIDC provider");
    expect(provider()).toMatchObject({ oidc: level });
    expect(getHostVaultSecret(hostDir, "identity/methods/oidc/clientSecret")).toBe("rotated-fixture-secret");
  }, 200_000);

  test("re-adding an OIDC provider keeps its required level unless told otherwise, and a bad setting changes nothing", () => {
    const { hostDir } = initHostWorkspace("amc-identity-oidc-level-keep-");
    const clientSecretFile = join(hostDir, "oidc-secret.txt");
    writeFileSync(clientSecretFile, "first-secret");
    identityInitCli(hostDir);
    const base = { hostDir, providerId: "keeplevel", issuer: "https://idp.example", clientId: "keep-client", clientSecretFile,
      redirectUri: "https://amc.example/host/api/auth/oidc/keeplevel/callback" };
    const oidc = () => {
      const provider = loadIdentityConfig(hostDir).identity.providers.find((row) => row.id === "keeplevel");
      return provider?.type === "OIDC" ? provider.oidc : undefined;
    };
    identityProviderAddOidcCli({ ...base, requiredAcr: "urn:example:loa:mfa", requiredAmr: ["otp"] });

    // Rotating the secret without repeating the flags must keep the existing level.
    writeFileSync(clientSecretFile, "second-secret");
    identityProviderAddOidcCli(base);
    expect(oidc()).toMatchObject({ requiredAcr: "urn:example:loa:mfa", requiredAmr: ["otp"] });
    expect(getHostVaultSecret(hostDir, "identity/keeplevel/oidc/clientSecret")).toBe("second-secret");

    // A malformed setting or a misspelled key is refused before the stored secret or the config changes.
    writeFileSync(clientSecretFile, "third-secret");
    for (const bad of [{ requiredAmr: [] }, { requiredAmr: "otp" }, { requiredAcr: "" }, { requireAcr: "urn:example:loa:pwd" }, { required_amr: ["pwd"] }]) {
      expect(() => identityProviderAddOidcCli({ ...base, ...bad } as Parameters<typeof identityProviderAddOidcCli>[0]), JSON.stringify(bad)).toThrow();
      expect(getHostVaultSecret(hostDir, "identity/keeplevel/oidc/clientSecret"), JSON.stringify(bad)).toBe("second-secret");
      expect(oidc(), JSON.stringify(bad)).toMatchObject({ requiredAcr: "urn:example:loa:mfa", requiredAmr: ["otp"] });
    }

    // An explicit null removes a setting.
    identityProviderAddOidcCli({ ...base, requiredAcr: null, requiredAmr: null });
    expect(oidc()?.requiredAcr).toBeUndefined();
    expect(oidc()?.requiredAmr).toBeUndefined();

    // A misspelled level key in a hand-written config is refused, not silently dropped.
    const { path } = identityProviderAddOidcCli(base);
    const written = YAML.parse(readFileSync(path, "utf8")) as { identity: { providers: Array<{ oidc: Record<string, unknown> }> } };
    written.identity.providers[0]!.oidc.requireAcr = "urn:example:loa:mfa";
    writeFileSync(path, YAML.stringify(written));
    expect(() => loadIdentityConfig(hostDir)).toThrow(/requireAcr/);
  });

  test("SAML ACS path verifies signed compact assertion and grants mapped roles", async () => {
    const { hostDir } = initHostWorkspace("amc-identity-saml-");
    const routerPort = await pickPort();
    const idpPort = await pickPort();
    const idpIssuer = `http://127.0.0.1:${idpPort}`;
    const keyPair = generateKeyPairSync("ed25519");
    const idpPrivatePem = keyPair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const idpPublicPem = keyPair.publicKey.export({ format: "pem", type: "spki" }).toString();
    const certPath = join(hostDir, "idp-cert.pem");
    writeFileSync(certPath, idpPublicPem);

    identityInitCli(hostDir);
    identityProviderAddSamlCli({
      hostDir,
      providerId: "samltest",
      displayName: "SAML Test",
      entryPoint: `${idpIssuer}/saml/login`,
      issuer: idpIssuer,
      idpCertFile: certPath,
      spEntityId: `http://127.0.0.1:${routerPort}/host/api/auth/saml/samltest/metadata`,
      acsUrl: `http://127.0.0.1:${routerPort}/host/api/auth/saml/samltest/acs`
    });
    identityMappingAddCli({
      hostDir,
      group: "amc-ws-default-owner",
      workspaceId: "default",
      roles: ["OWNER", "AUDITOR"]
    });

    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port: routerPort,
      defaultWorkspaceId: "default"
    });
    try {
      const signIn = async (groups: string[]) => {
        const login = await httpCall({
          url: `http://127.0.0.1:${routerPort}/host/api/auth/saml/samltest/login`,
          method: "GET"
        });
        expect(login.status).toBe(302);
        const redirectUrl = new URL(String(login.headers.location ?? ""));
        const relayState = redirectUrl.searchParams.get("RelayState") ?? "";
        const requestRaw = redirectUrl.searchParams.get("SAMLRequest") ?? "";
        const requestJson = JSON.parse(Buffer.from(requestRaw, "base64").toString("utf8")) as {
          requestId: string;
        };
        const samlResponse = buildCompactSamlResponse({
          idpIssuer,
          audience: `http://127.0.0.1:${routerPort}/host/api/auth/saml/samltest/metadata`,
          inResponseTo: requestJson.requestId,
          subject: "saml-user-1",
          email: "saml-user@example.com",
          groups,
          privateKeyPem: idpPrivatePem
        });
        return httpCall({
          url: `http://127.0.0.1:${routerPort}/host/api/auth/saml/samltest/acs`,
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded"
          },
          body: `SAMLResponse=${encodeURIComponent(samlResponse)}&RelayState=${encodeURIComponent(relayState)}`
        });
      };
      const acs = await signIn(["amc-ws-default-owner"]);
      expect(acs.status).toBe(302);
      const cookie = parseSetCookie(acs.headers);
      const me = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/me`,
        method: "GET",
        headers: { cookie }
      });
      expect(me.status).toBe(200);
      expect(me.body).toContain("saml-user@example.com");
      const member = { hostDir, username: "saml-user@example.com", workspaceId: "default" };
      expect(workspaceRolesForUser(member)).toEqual(["AUDITOR", "OWNER"]);
      expect((await signIn([])).status).toBe(302);
      expect(workspaceRolesForUser(member)).toEqual([]);
    } finally {
      await host.close();
    }
  }, 40_000);

  test("compact sign-in ACS refuses a signed assertion without an expiry and creates no session", async () => {
    const { hostDir } = initHostWorkspace("amc-identity-saml-noexp-");
    const routerPort = await pickPort();
    const idpIssuer = `http://127.0.0.1:${await pickPort()}`;
    const keyPair = generateKeyPairSync("ed25519");
    const idpPrivatePem = keyPair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const certPath = join(hostDir, "idp-cert.pem");
    writeFileSync(certPath, keyPair.publicKey.export({ format: "pem", type: "spki" }).toString());
    const audience = `http://127.0.0.1:${routerPort}/host/api/auth/saml/samltest/metadata`;
    identityInitCli(hostDir);
    identityProviderAddSamlCli({
      hostDir,
      providerId: "samltest",
      displayName: "Compact Test",
      entryPoint: `${idpIssuer}/saml/login`,
      issuer: idpIssuer,
      idpCertFile: certPath,
      spEntityId: audience,
      acsUrl: `http://127.0.0.1:${routerPort}/host/api/auth/saml/samltest/acs`
    });
    identityMappingAddCli({ hostDir, group: "amc-ws-default-owner", workspaceId: "default", roles: ["OWNER"] });
    const host = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: routerPort, defaultWorkspaceId: "default" });
    try {
      const login = await httpCall({ url: `http://127.0.0.1:${routerPort}/host/api/auth/saml/samltest/login`, method: "GET" });
      expect(login.status).toBe(302);
      const redirectUrl = new URL(String(login.headers.location ?? ""));
      const relayState = redirectUrl.searchParams.get("RelayState") ?? "";
      const requestJson = JSON.parse(Buffer.from(redirectUrl.searchParams.get("SAMLRequest") ?? "", "base64").toString("utf8")) as { requestId: string };
      const base = {
        issuer: idpIssuer,
        audience,
        inResponseTo: requestJson.requestId,
        subject: "saml-noexp-1",
        email: "saml-noexp@example.com",
        groups: ["amc-ws-default-owner"],
        notBefore: Date.now() - 60_000
      };
      const signature = sign(null, Buffer.from(canonicalize({ ...base, signature: undefined }), "utf8"), idpPrivatePem);
      const samlResponse = Buffer.from(JSON.stringify({ ...base, signature: b64url(signature) }), "utf8").toString("base64");
      const acs = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/saml/samltest/acs`,
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: `SAMLResponse=${encodeURIComponent(samlResponse)}&RelayState=${encodeURIComponent(relayState)}`
      });
      expect(acs.status).toBe(401);
      expect(acs.body).toContain("invalid SAML response");
      expect(acs.headers["set-cookie"]).toBeUndefined();
      const { listHostUsers } = await import("../src/workspaces/hostDb.js");
      expect(listHostUsers(hostDir).some((user) => user.username.includes("saml-noexp"))).toBe(false);
    } finally {
      await host.close();
    }
  }, 40_000);

  test("SCIM users/groups provisioning applies and revokes workspace memberships by group source", async () => {
    const { hostDir } = initHostWorkspace("amc-identity-scim-");
    const routerPort = await pickPort();

    identityInitCli(hostDir);
    identityMappingAddCli({
      hostDir,
      group: "amc-ws-default-viewer",
      workspaceId: "default",
      roles: ["VIEWER"]
    });
    const config = loadIdentityConfig(hostDir);
    config.identity.scim.enabled = true;
    config.identity.scim.auth.requireHttps = false;
    saveIdentityConfig(hostDir, config);
    const token = scimTokenCreateCli({
      hostDir,
      name: "scim-test"
    }).token;

    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port: routerPort,
      defaultWorkspaceId: "default"
    });
    try {
      const created = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/scim/v2/Users`,
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/scim+json"
        },
        body: JSON.stringify({
          userName: "provisioned@example.com",
          displayName: "Provisioned User",
          emails: [{ value: "provisioned@example.com", primary: true }]
        })
      });
      expect(created.status).toBe(201);
      const createdBody = JSON.parse(created.body) as { id: string };
      const userId = createdBody.id;
      expect(typeof userId).toBe("string");

      const groupCreate = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/scim/v2/Groups`,
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/scim+json"
        },
        body: JSON.stringify({
          displayName: "amc-ws-default-viewer",
          members: [{ value: userId }]
        })
      });
      expect(groupCreate.status).toBe(201);
      let roles = rolesForUserIdInWorkspace({
        hostDir,
        userId,
        workspaceId: "default"
      });
      expect(roles).toContain("VIEWER");

      const group = JSON.parse(groupCreate.body) as { id: string };
      const groupPatch = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/scim/v2/Groups/${encodeURIComponent(group.id)}`,
        method: "PATCH",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/scim+json"
        },
        body: JSON.stringify({
          Operations: [{ op: "remove", path: "members", value: [{ value: userId }] }]
        })
      });
      expect(groupPatch.status).toBe(200);
      roles = rolesForUserIdInWorkspace({
        hostDir,
        userId,
        workspaceId: "default"
      });
      expect(roles).not.toContain("VIEWER");

      const deleteUser = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/scim/v2/Users/${encodeURIComponent(userId)}`,
        method: "DELETE",
        headers: {
          authorization: `Bearer ${token}`
        }
      });
      expect(deleteUser.status).toBe(204);
      const stored = findHostUserById(hostDir, userId);
      expect(stored?.disabled).toBe(true);
    } finally {
      await host.close();
    }
  }, 40_000);

  test("SCIM init enables provisioning without resetting existing SSO providers", () => {
    const { hostDir } = initHostWorkspace("amc-identity-scim-init-");
    const clientSecretFile = join(hostDir, "oidc-secret.txt");
    const tokenFile = join(hostDir, "scim-token.txt");
    writeFileSync(clientSecretFile, "oidc-secret-value");

    identityInitCli(hostDir);
    identityProviderAddOidcCli({
      hostDir,
      providerId: "okta",
      issuer: "https://okta.example.com/oauth2/default",
      clientId: "amc-client",
      clientSecretFile,
      redirectUri: "https://amc.example.com/host/api/auth/oidc/okta/callback"
    });

    const out = scimInitCli({
      hostDir,
      requireHttps: false,
      tokenName: "okta-scim",
      outFile: tokenFile
    });
    const config = loadIdentityConfig(hostDir);

    expect(out.enabled).toBe(true);
    expect(out.requireHttps).toBe(false);
    expect(out.token?.tokenId).toBeTruthy();
    expect(readFileSync(tokenFile, "utf8").trim()).toBe(out.token?.token);
    expect(config.identity.scim.enabled).toBe(true);
    expect(config.identity.scim.auth.requireHttps).toBe(false);
    expect(config.identity.providers.map((provider) => provider.id)).toContain("okta");
  });

  test("lease-auth cannot call host identity/scim endpoints and users without membership cannot access workspace routes", async () => {
    const { hostDir, workspaceDir } = initHostWorkspace("amc-identity-isolation-");
    createHostUser({
      hostDir,
      username: "nomember@example.com",
      password: "no-member-pass",
      isHostAdmin: false
    });
    identityInitCli(hostDir);
    const config = loadIdentityConfig(hostDir);
    config.identity.scim.enabled = true;
    config.identity.scim.auth.requireHttps = false;
    saveIdentityConfig(hostDir, config);

    const routerPort = await pickPort();
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port: routerPort,
      defaultWorkspaceId: "default"
    });
    try {
      const lease = issueLeaseForCli({
        workspace: workspaceDir,
        workspaceId: "default",
        agentId: "default",
        ttl: "30m",
        scopes: "gateway:llm",
        routes: "/openai",
        models: "*",
        rpm: 60,
        tpm: 100000
      }).token;
      const blockedHost = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/providers`,
        method: "GET",
        headers: {
          "x-amc-lease": lease
        }
      });
      expect(blockedHost.status).toBe(403);
      const blockedScim = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/scim/v2/Users`,
        method: "GET",
        headers: {
          "x-amc-lease": lease
        }
      });
      expect(blockedScim.status).toBe(403);

      const login = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/login`,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: "nomember@example.com",
          password: "no-member-pass"
        })
      });
      expect(login.status).toBe(200);
      const cookie = parseSetCookie(login.headers);
      const workspaceAccess = await httpCall({
        url: `http://127.0.0.1:${routerPort}/w/default/api/status`,
        method: "GET",
        headers: {
          cookie
        }
      });
      expect(workspaceAccess.status).toBe(403);
    } finally {
      await host.close();
    }
  }, 40_000);

  test("tampered identity config signature fails closed for auth/scim endpoints", async () => {
    const { hostDir } = initHostWorkspace("amc-identity-tamper-");
    const routerPort = await pickPort();
    identityInitCli(hostDir);
    writeFileSync(
      join(hostDir, "identity", "identity.yaml"),
      `${readFileSync(join(hostDir, "identity", "identity.yaml"), "utf8")}\n# tampered\n`
    );

    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port: routerPort,
      defaultWorkspaceId: "default"
    });
    try {
      const authProviders = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/providers`,
        method: "GET"
      });
      expect(authProviders.status).toBe(503);
      const passwordLogin = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/login`,
        method: "POST",
        body: JSON.stringify({ username: "admin", password: "admin-pass-123" })
      });
      expect(passwordLogin.status).toBe(503);
      const session = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/me`,
        method: "GET"
      });
      expect(session.status).toBe(503);
      const scim = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/scim/v2/Users`,
        method: "GET"
      });
      expect(scim.status).toBe(503);
    } finally {
      await host.close();
    }
  }, 40_000);

  test("responses do not leak client secrets, SCIM token, or private key markers", async () => {
    const { hostDir } = initHostWorkspace("amc-identity-secrets-");
    const routerPort = await pickPort();
    const oidcPort = await pickPort();
    const issuer = `http://127.0.0.1:${oidcPort}`;
    const clientSecret = "ultra-secret-value";
    const clientSecretFile = join(hostDir, "oidc-secret.txt");
    writeFileSync(clientSecretFile, clientSecret);

    identityInitCli(hostDir);
    identityProviderAddOidcCli({
      hostDir,
      providerId: "secretcheck",
      issuer,
      clientId: "secret-client",
      clientSecretFile,
      redirectUri: `http://127.0.0.1:${routerPort}/host/api/auth/oidc/secretcheck/callback`
    });
    const cfg = loadIdentityConfig(hostDir);
    cfg.identity.scim.enabled = true;
    cfg.identity.scim.auth.requireHttps = false;
    saveIdentityConfig(hostDir, cfg);
    const scimToken = scimTokenCreateCli({
      hostDir,
      name: "secret-scim"
    }).token;
    const provider = createFakeOidcProvider({
      issuerBase: issuer,
      clientId: "secret-client",
      clientSecret
    });
    await new Promise<void>((resolvePromise) => provider.server.listen(oidcPort, "127.0.0.1", () => resolvePromise()));
    const host = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port: routerPort,
      defaultWorkspaceId: "default"
    });
    try {
      const providers = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/api/auth/providers`,
        method: "GET"
      });
      const scimResp = await httpCall({
        url: `http://127.0.0.1:${routerPort}/host/scim/v2/ServiceProviderConfig`,
        method: "GET",
        headers: {
          authorization: `Bearer ${scimToken}`
        }
      });
      const combined = `${providers.body}\n${scimResp.body}`;
      expect(combined.includes(clientSecret)).toBe(false);
      expect(combined.includes(scimToken)).toBe(false);
      expect(combined.includes("BEGIN PRIVATE KEY")).toBe(false);
    } finally {
      await host.close();
      await provider.close();
    }
  }, 40_000);
});
