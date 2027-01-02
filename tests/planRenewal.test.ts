/// <reference types="node" />
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { oidcFetchJson, OAuthRefusal } from "../src/identity/oidc/jwtVerify.js";
import { ownerKey, signInStore, SignInRequired, TryLater } from "../src/identity/chatgpt/keptSignIn.js";

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
function fixture() {
  const workspace = mkdtempSync(join(tmpdir(), "plan-"));
  const homeDir = mkdtempSync(join(tmpdir(), "plan-store-"));
  const env = { AMC_VAULT_PASSPHRASE: randomUUID() };
  const open = () => new LocalCredentialsService({ env, homeDir, projectDir: null, workspace: null, includeDotenv: false, watch: false });
  const original = { v: 1 as const, clientId: "client", subjectHash: "a".repeat(64), refreshToken: randomUUID(), renewedAt: Date.now() };
  return { workspace, homeDir, open, original, store: signInStore(workspace, "first", open), env };
}

test("only allowlisted OAuth codes cross the error boundary", async () => {
  vi.stubEnv("AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK", "1");
  const secret = randomUUID();
  let error = "invalid_grant";
  const server = createServer((_req, res) => { res.writeHead(400); res.end(JSON.stringify({ error, error_description: secret })); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
    await expect(oidcFetchJson(url, { oauthErrors: true })).rejects.toMatchObject({ status: 400, code: error });
    error = secret;
    await expect(oidcFetchJson(url, { oauthErrors: true })).rejects.toMatchObject({ code: null });
  } finally { server.close(); }
});
test("only the same workspace and person can renew, a transient fault keeps the entry, disconnect removes it", async () => {
  const { workspace, homeDir, open, store, original } = fixture();
  await store.save(original);
  expect(await signInStore(workspace, "second", open).read()).toBeNull();
  for (const failure of [new Error(), new OAuthRefusal(500, "invalid_grant"), new OAuthRefusal(400, null)]) {
    const exchange = vi.fn(async () => { throw failure; });
    await expect(store.renew(original, exchange)).rejects.toBeInstanceOf(TryLater);
    expect(exchange).toHaveBeenCalledTimes(1);
    expect((await store.read())?.refreshToken === original.refreshToken).toBe(true);
  }
  const next = randomUUID(), access = randomUUID();
  const result = await store.renew(original, async () => ({ refresh_token: next, access_token: access, expires_in: 3600 }));
  expect(result.saved).toBe(true);
  expect((await store.take())?.refreshToken === next).toBe(true);
  expect(await signInStore(workspace, "first", open).read()).toBeNull();
  for (const file of readdirSync(homeDir, { withFileTypes: true, recursive: true })) if (file.isFile()) {
    const bytes = readFileSync(join(file.parentPath, file.name));
    expect([original.refreshToken, next, access].some(s => bytes.includes(s))).toBe(false);
  }
}, 60_000);

test.each(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated",
  "refresh_token_reused", "invalid_client"])("a final %s drops only the affected entry", async code => {
  const { store, original, open } = fixture();
  const other = credentialRef("UNRELATED");
  const keys = open();
  await keys.set(other, randomUUID());
  await store.save(original);
  await expect(store.renew(original, async () => { throw new OAuthRefusal(400, code); })).rejects.toBeInstanceOf(SignInRequired);
  expect(await store.read()).toBeNull();
  keys.reload();
  expect(!!keys.resolve(other)).toBe(true);
  await keys.close();
});

test("two processes rotate in order and a crash before commit needs one new sign-in", async () => {
  const { spawn } = await import("node:child_process");
  const { workspace, homeDir, store, original, env } = fixture();
  await store.save(original);
  const run = (crash: boolean) => new Promise<number | null>((resolve, reject) => {
    const script = `
      import { signInStore } from "./dist/identity/chatgpt/keptSignIn.js";
      import { LocalCredentialsService } from "./dist/credentials/localCredentialsService.js";
      import { createHash, randomUUID } from "node:crypto";
      const [root,home,mode] = process.argv.slice(1);
      const keys = signInStore(root, "first", () => new LocalCredentialsService({
        env: { AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE }, homeDir: home, projectDir:null, watch:false, includeDotenv:false
      }));
      const expected = await keys.read();
      await keys.renew(expected, async current => {
        await new Promise(r => setTimeout(r,100));
        if (mode === "crash") process.kill(process.pid, "SIGKILL");
        return { refresh_token: createHash("sha256").update(current.refreshToken).digest("hex"), access_token: randomUUID(), expires_in:3600 };
      });
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, workspace, homeDir, crash ? "crash" : "ok"],
      { env: { ...process.env, ...env }, stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", resolve);
  });
  expect(await Promise.all([run(false), run(false)])).toEqual([0, 0]);
  const { createHash } = await import("node:crypto");
  const next = (s: string) => createHash("sha256").update(s).digest("hex");
  expect((await store.read())?.refreshToken === next(next(original.refreshToken))).toBe(true);
  expect(await run(true)).toBeNull();
  await expect(store.renew(original, async () => { throw new OAuthRefusal(400, "refresh_token_reused"); })).rejects.toBeInstanceOf(SignInRequired);
  expect(await store.read()).toBeNull();
}, 60_000);

test("a write failure keeps the new grant only in this run", async () => {
  const { store, original } = fixture();
  await store.save(original);
  const vault = await import("../src/credentials/credentialsVault.js");
  vi.spyOn(vault, "writeCredentialDocument").mockImplementation(() => { throw new Error("ENOSPC"); });
  const replacement = randomUUID();
  const result = await store.renew(original, async () => ({ refresh_token: replacement, access_token: randomUUID(), expires_in: 3600 }));
  expect(result.saved).toBe(false);
  expect(result.entry.refreshToken === replacement).toBe(true);
  expect((await store.read())?.refreshToken === original.refreshToken).toBe(true);
});

test("an entry that somebody changed is no sign-in: a new one replaces it, disconnect removes it, other keys stay", async () => {
  const { workspace, open, store, original } = fixture();
  const ref = credentialRef("AMC_CHATGPT_SIGN_IN_" + ownerKey(workspace, "first").slice(0, 32)), other = credentialRef("UNRELATED");
  const keys = open();
  await keys.set(other, randomUUID());
  const damage = () => keys.modify(ref, async () => ({ value: "{\"v\":2}", result: undefined }));
  await damage();
  expect(await store.read()).toBeNull();
  await expect(store.renew(original, async () => { throw new Error("must not ask"); })).rejects.toBeInstanceOf(SignInRequired);
  await store.save(original);
  expect((await store.read())?.refreshToken === original.refreshToken).toBe(true);
  await damage();
  expect(await store.take()).toBeNull();
  expect(await keys.modify(ref, async raw => ({ result: raw }))).toBeNull();
  keys.reload();
  expect(!!keys.resolve(other)).toBe(true);
  await keys.close();
}, 60_000);
