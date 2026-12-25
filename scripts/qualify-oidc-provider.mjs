// Source-checkout qualification only. No external account, live issuer, or application data.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { chromium, webkit } from "@playwright/test";

const [fixtureRoot, kind = "chromium"] = process.argv.slice(2);
if (!fixtureRoot || !["chromium", "webkit"].includes(kind))
  throw new Error("Use the pinned fixture directory and chromium or webkit. See docs/SSO_OIDC.md.");
const version = "9.16.1";
const manifest = JSON.parse(readFileSync(resolve(fixtureRoot, "node_modules/oidc-provider/package.json"), "utf8"));
assert.equal(manifest.version, version);
const requireFixture = createRequire(resolve(fixtureRoot, "package.json"));
const driver = kind === "webkit" ? webkit : chromium;
const executablePath = driver.executablePath();
const runDir = mkdtempSync(join(tmpdir(), "amc-oidc-"));
for (const key of Object.keys(process.env))
  if (!["PATH", "USER", "SystemRoot", "LANG"].includes(key)) delete process.env[key];
Object.assign(process.env, {
  HOME: runDir,
  TMPDIR: runDir,
  AMC_HOME: join(runDir, "state"),
  AMC_CONTROL_CHECKPOINT_DIR: join(runDir, "checkpoints"),
});
try {
  await qualify();
} catch (error) {
  // A framework error can include a callback URL, an authorization code or form data.
  console.error("Local OpenID Connect browser qualification failed.", error.name);
  process.exitCode = 1;
} finally {
  rmSync(runDir, { recursive: true, force: true });
}

async function qualify() {
  const { Provider } = await import(pathToFileURL(requireFixture.resolve("oidc-provider")).href);
  const local = (p) => import(pathToFileURL(resolve("dist/" + p + ".js")).href);
  const token = () => randomBytes(32).toString("hex");
  process.env.AMC_HOST_VAULT_PASSPHRASE = token();
  process.env.AMC_VAULT_PASSPHRASE = token();
  const hostDir = join(runDir, "host");
  mkdirSync(hostDir, { mode: 0o700 });
  const { initHostDb, createWorkspaceRecord, workspaceRolesForUser } = await local("workspaces/hostDb");
  const { hostWorkspaceDir } = await local("workspaces/workspacePaths");
  const { startWorkspaceRouter } = await local("workspaces/workspaceRouter");
  const { identityInitCli, identityProviderAddOidcCli, identityMappingAddCli } = await local("identity/identityCli");
  const { initWorkspace } = await local("workspace");
  const listen = async (s, ip) => {
    await new Promise((ok, no) => s.once("error", no).listen(0, ip, ok));
    return s.address().port;
  };
  const unusedPort = async (ip = "127.0.0.1") => {
    const s = createServer(),
      port = await listen(s, ip);
    await new Promise((ok) => s.close(ok));
    return port;
  };
  initHostDb(hostDir);
  createWorkspaceRecord({ hostDir, workspaceId: "default", name: "Example Workspace" });
  initWorkspace({ workspacePath: hostWorkspaceDir(hostDir, "default"), trustBoundaryMode: "isolated" });
  const idpPort = await unusedPort("::1"),
    routerPort = await unusedPort(),
    issuer = "http://[::1]:" + idpPort,
    app = "http://127.0.0.1:" + routerPort;

  const providerId = "loop",
    redirectUri = app + "/host/api/auth/oidc/loop/callback",
    login = app + "/host/api/auth/oidc/loop/login";
  const clientSecret = token(),
    clientId = "test-amc",
    clientSecretFile = join(runDir, "client.private");
  writeFileSync(clientSecretFile, clientSecret, { mode: 0o600 });
  identityInitCli(hostDir);
  identityProviderAddOidcCli({
    hostDir,
    providerId,
    displayName: "Loopback Test Provider",
    issuer,
    clientId,
    clientSecretFile,
    redirectUri,
  });
  identityMappingAddCli({ hostDir, group: "case-review", workspaceId: "default", roles: ["AUDITOR"] });
  identityMappingAddCli({ hostDir, group: "case-view", workspaceId: "default", roles: ["VIEWER"] });
  let groups = ["case-review"],
    emailVerified = true;
  const username = "test-signin@example.invalid";
  const provider = new Provider(issuer, {
    clients: [
      {
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "client_secret_post",
        response_types: ["code"],
        grant_types: ["authorization_code"],
      },
    ],
    conformIdTokenClaims: false,
    claims: { openid: ["sub"], email: ["email", "email_verified"], profile: ["name"], groups: ["groups"] },
    scopes: ["openid", "email", "profile", "groups"],
    cookies: { keys: [token()] },
    pkce: { required: () => true },
    async findAccount(ctx, sub) {
      return {
        accountId: sub,
        async claims() {
          return { sub, email: username, email_verified: emailVerified, name: "Test identity", groups };
        },
      };
    },
  });
  const idp = createServer(provider.callback());
  const report = {
    browser: kind,
    idp: "oidc-provider@" + version,
    auth: "client_secret_post",
    login: [],
    backchannel: {},
  };
  idp.on("request", (req, res) => {
    const path = new URL(req.url, issuer).pathname;
    res.on("finish", () => {
      if (["/.well-known/openid-configuration", "/token", "/jwks"].includes(path)) {
        const tag = path + " " + res.statusCode;
        report.backchannel[tag] = (report.backchannel[tag] ?? 0) + 1;
      }
    });
  });
  await new Promise((ok, no) => idp.once("error", no).listen(idpPort, "::1", ok));
  let host, browser;
  try {
    host = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: routerPort, defaultWorkspaceId: "default" });
    const initial = await fetch(login, { redirect: "manual" });
    report.loopbackDefault = initial.status;
    assert.equal(initial.status, 400);
    await initial.body?.cancel();
    process.env.AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK = "1";
    browser = await driver.launch({ headless: true, executablePath });
    const roles = () => workspaceRolesForUser({ hostDir, username, workspaceId: "default" });
    const list = async (context) => {
      const r = await context.request.get(app + "/host/api/workspaces", { maxRedirects: 0 });
      const text = await r.text();
      assert.equal(text.includes(clientSecret), false);
      return { status: r.status(), hasDefault: text.includes('"workspaceId":"default"') };
    };
    async function signin(groupList, verified = true) {
      groups = groupList;
      emailVerified = verified;
      const context = await browser.newContext({ serviceWorkers: "block" });
      await context.route("**/*", (route) =>
        [issuer, app].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort()
      );
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      let callbackStatus = null,
        pkce = false,
        sentNonce = false,
        callbackLocation;
      page.on("response", (r) => {
        const url = new URL(r.url());
        if (url.origin === issuer && url.pathname === "/auth") {
          pkce =
            url.searchParams.get("code_challenge_method") === "S256" &&
            url.searchParams.get("code_challenge")?.length === 43;
          sentNonce = !!url.searchParams.get("nonce");
        }
        if (url.origin === app && url.pathname.endsWith("/callback")) {
          callbackStatus = r.status();
          callbackLocation = r.url();
        }
      });
      await page.goto(login, { waitUntil: "domcontentloaded" });
      await page.locator("input[name=login]").fill("example-fixture");
      await page.locator("input[name=password]").fill("local-fictional");
      await page.locator("button[type=submit]").first().click();
      await page.locator('input[value="consent"]').waitFor({ state: "attached" });
      const callback = page.waitForResponse((r) => r.url().startsWith(redirectUri + "?"));
      await page.locator('form:has(input[value="consent"]) button').first().click();
      await callback;
      await page.waitForLoadState("domcontentloaded");
      const me = await context.request.get(app + "/host/api/auth/me", { maxRedirects: 0 });
      const self = await me.text();
      assert(!self.includes(clientSecret));
      const record = {
        groups,
        verified,
        callbackStatus,
        pkce,
        sentNonce,
        me: me.status(),
        correct: self.includes(username),
        roles: roles(),
        workspace: await list(context),
      };
      if (verified && callbackStatus === 302) {
        const again = await context.request.get(callbackLocation, { maxRedirects: 0 });
        record.replay = again.status();
      }
      report.login.push(record);
      return context;
    }
    const first = await signin(["case-review"]);
    assert.equal(report.login[0].callbackStatus, 302);
    assert.equal(report.login[0].me, 200);
    await signin(["case-view"]);
    report.firstAfterChange = await list(first);
    await signin([]);
    report.firstAfterRemoval = await list(first);
    await signin(["case-review"], false);

    assert.deepEqual(report.login[0].roles, ["AUDITOR"]);
    assert.deepEqual(report.login[1].roles, ["VIEWER"]);
    assert.deepEqual(report.login[2].roles, []);
    assert.equal(report.firstAfterRemoval.hasDefault, false);
    assert.equal(report.login[3].callbackStatus, 403);
    assert(report.login.slice(0, 3).every((r) => r.pkce && r.sentNonce && r.correct && r.replay === 400));
    assert.equal(report.login[3].workspace.hasDefault, false);
    assert.equal(report.login[0].workspace.hasDefault, true);
    assert.equal(report.login[1].workspace.hasDefault, true);
    assert.equal(report.login[2].workspace.hasDefault, false);
    assert.equal(report.firstAfterChange.hasDefault, true);
    assert.equal(report.backchannel["/token 200"], 4);
    assert(report.backchannel["/jwks 200"] >= 1);
    assert(report.backchannel["/.well-known/openid-configuration 200"] >= 1);
    console.log(JSON.stringify(report));
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      try {
        if (host) await host.close();
      } finally {
        idp.closeAllConnections();
        idp.close();
      }
    }
  }
}
