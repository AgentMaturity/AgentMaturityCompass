import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { linkSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";
import { initWorkspace } from "../src/workspace.js";

const key = credentialRef("OPENAI_API_KEY");
const fixtureValue = "training-only-vault-sentinel-2026";
const pass = "synthetic-passphrase-opaque-2026";
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "amc-operator-store-"));
  const file = join(root, ".credentials.yaml");
  const env = { AMC_VAULT_PASSPHRASE: pass, AMC_HOME: root };
  const open = (given: NodeJS.ProcessEnv = env) => new LocalCredentialsService({ homeDir: root, env: given,
    projectDir: null, includeDotenv: false, watch: false });
  const raw = () => readFileSync(file, "utf8");
  return { root, file, env, open, raw };
}

test("provider keys and rotating grants stay encrypted through set, refresh and unset", async () => {
  const f = fixture();
  const store = f.open();
  await store.set(key, fixtureValue);
  expect(f.raw().includes(fixtureValue)).toBe(false);
  expect(f.raw().includes(pass)).toBe(false);
  expect(f.raw()).toContain("aes-256-gcm");
  if (process.platform !== "win32") expect(statSync(f.file).mode & 0o777).toBe(0o600);
  const ref = credentialRef("MCP_SESSION");
  await store.modify(ref, async current => ({ value: fixtureValue + "-refresh", result: current }));
  expect(f.raw().includes(fixtureValue)).toBe(false);
  await store.close();
  const reopened = f.open();
  expect(reopened.resolve(key)).toBe(fixtureValue);
  expect(reopened.resolve(ref)).toBe(fixtureValue + "-refresh");
  expect(await reopened.unset(key)).toBe(true);
  await reopened.close();
  expect(f.open().resolve(key)).toBeNull();
  expect(f.raw().includes(fixtureValue)).toBe(false);
  expect(() => f.open({ AMC_VAULT_PASSPHRASE: "wrong-password" })).toThrow(/credential vault/i);
  const digest = createHash("sha256").update(f.raw()).digest("hex");
  expect(() => f.open({})).toThrow(/credential vault/i);
  expect(createHash("sha256").update(f.raw()).digest("hex")).toBe(digest);
});

test("without an unlock, a new store never falls back to a plain write", async () => {
  const f = fixture();
  const store = f.open({});
  await expect(store.set(key, fixtureValue)).rejects.toThrow(/passphrase/i);
  expect(readdirSync(f.root)).not.toContain(".credentials.yaml");
  await store.close();
});

test("a second name for a legacy file is refused and the original stays intact", () => {
  const f = fixture();
  writeFileSync(f.file, `OPENAI_API_KEY: ${fixtureValue}\n`, { mode: 0o600 });
  linkSync(f.file, join(f.root, "second-name"));
  expect(() => f.open()).toThrow(/link/i);
  expect(f.raw()).toContain(fixtureValue);
});

test("amc vault unlock migrates the legacy operator store only on success and leaves .env alone", async () => {
  const f = fixture(), project = join(f.root, "project");
  const dotenv = join(f.root, ".env");
  writeFileSync(dotenv, "INDEPENDENT=outside\n", { mode: 0o600 });
  writeFileSync(f.file, `# private comment\nOPENAI_API_KEY: ${fixtureValue}\n`, { mode: 0o600 });
  const old = f.raw();
  const original = process.env.AMC_VAULT_PASSPHRASE;
  process.env.AMC_VAULT_PASSPHRASE = pass;
  try { initWorkspace({ workspacePath: project, trustBoundaryMode: "isolated" }); }
  finally { if (original === undefined) delete process.env.AMC_VAULT_PASSPHRASE; else process.env.AMC_VAULT_PASSPHRASE = original; }
  const cli = (phrase: string) => spawnSync(process.execPath, [resolve("dist/cli.js"), "vault", "unlock"], {
    cwd: project, encoding: "utf8", timeout: 45000, env: { PATH: process.env.PATH, HOME: f.root, ...f.env, AMC_VAULT_PASSPHRASE: phrase }
  });
  expect(cli("wrong-password").status).not.toBe(0);
  expect(f.raw()).toBe(old);
  const result = cli(pass);
  expect(result.status, result.stderr).toBe(0);
  expect((result.stdout + result.stderr).includes(fixtureValue)).toBe(false);
  expect(f.raw().includes(fixtureValue)).toBe(false);
  expect(f.raw()).not.toContain("private comment");
  expect(readFileSync(dotenv, "utf8")).toBe("INDEPENDENT=outside\n");
  const store = f.open();
  expect(store.resolve(key)).toBe(fixtureValue);
  await store.close();
}, 90000);
