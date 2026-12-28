import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, linkSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { expect, test, vi } from "vitest";
import { startAcpStdio } from "../src/acp/acpStdioMain.js";
import { setMode } from "../src/mode/mode.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { bridgedCliChildEnv, commandEnv, runtimeChildEnv, stripProviderKeys } from "../src/utils/providerKeys.js";
import { relockKeyStore, storeKeyForStudio } from "../src/credentials/credentialsVault.js";
import { rememberedStoreKey, rememberStoreKey, rememberVaultPassphrase } from "../src/vault/passphraseStore.js";
import { operatorStoreKey } from "../src/vault/vaultCrypto.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { CredentialsFilePermissionsError } from "../src/credentials/credentialsStoreErrors.js";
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
    projectDir: null, workspace: null, includeDotenv: false, watch: false });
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
  expect(() => f.open({ AMC_VAULT_PASSPHRASE: "wrong-password" })).toThrow(/key store|cannot open the keys/);
  const digest = createHash("sha256").update(f.raw()).digest("hex");
  expect(() => f.open({})).toThrow(/key store|cannot open the keys/);
  expect(createHash("sha256").update(f.raw()).digest("hex")).toBe(digest);
});

const otherWorkspace = "the passphrase of another workspace";
test("a process that can work without saved keys may start while the file is locked, and can say why", async () => {
  const f = fixture(), other = credentialRef("GROQ_API_KEY");
  const first = f.open();
  await first.set(key, fixtureValue);
  await first.close();
  const before = f.raw();
  const env: NodeJS.ProcessEnv = { AMC_VAULT_PASSPHRASE: otherWorkspace, GROQ_API_KEY: "from-the-environment" };
  const open = () => new LocalCredentialsService({ homeDir: f.root, env, projectDir: null, workspace: null, includeDotenv: false, watch: false, allowLocked: true });
  const store = open();
  expect(store.locked?.words).toContain("This workspace cannot open the keys saved on this computer.");
  expect([store.resolve(key), store.resolve(other)]).toEqual([null, "from-the-environment"]);
  // Nothing is written into a file that does not open, and a later look refuses as before.
  await expect(store.set(key, "another-value")).rejects.toThrow(/key store|cannot open the keys/);
  expect(() => store.reload()).toThrow(/key store|cannot open the keys/);
  expect(f.raw()).toBe(before);
  env.AMC_VAULT_PASSPHRASE = pass;
  store.reload();
  expect([store.locked, store.resolve(key)]).toEqual([null, fixtureValue]);
  await store.close();
  if (process.platform === "win32") return;
  chmodSync(f.file, 0o644); // Only a lock is passed over. Any other fault of the file stops the start.
  expect(open).toThrow(CredentialsFilePermissionsError);
});

test("a locked key file stops only a chat whose key may be in it", async () => {
  const f = fixture(), workspace = join(f.root, "workspace");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const first = f.open();
  await first.set(key, fixtureValue);
  await first.close();
  const chat = async (over: { readonly providerId: string; readonly model?: string }) => {
    const { close } = startAcpStdio({ workspace, agentId: "default", systemPrompt: "Answer.", credentialsHome: f.root, credentialsMode: "operator-only",
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: { write: () => true }, ...over });
    await close();
    return "started";
  };
  vi.stubEnv("AMC_VAULT_PASSPHRASE", otherWorkspace);
  vi.stubEnv("OPENAI_API_KEY", undefined);
  try {
    const openai = { providerId: "openai", model: "fixture-model" };
    await expect(chat(openai)).rejects.toThrow(/key store|cannot open the keys/);
    expect(await chat({ providerId: "stub" })).toBe("started");
    vi.stubEnv("OPENAI_API_KEY", "from-the-environment");
    expect(await chat(openai)).toBe("started");
  } finally { vi.unstubAllEnvs(); }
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

test("a read-only guide or credential list cannot migrate a legacy document under an unverified passphrase", async () => {
  const f = fixture();
  const old = `# keep\nOPENAI_API_KEY: ${fixtureValue}\n`;
  writeFileSync(f.file, old, { mode: 0o600 });
  const store = f.open({ AMC_VAULT_PASSPHRASE: "mistyped-passphrase" });
  try {
    expect(store.resolve(key)).toBe(fixtureValue);
    expect(f.raw() === old).toBe(true);
  } finally { await store.close(); }
});

test("a passphrase file can never replace itself or a user-owned .env during migration", async () => {
  const f = fixture();
  const { migrateOperatorCredentials } = await import("../src/credentials/credentialsVault.js");
  const { resolveCredentialsPaths } = await import("../src/credentials/credentialsPaths.js");
  const old = `OPENAI_API_KEY: ${fixtureValue}\n`;
  for (const name of ["AMC_CREDENTIALS_PASSPHRASE_FILE", "AMC_VAULT_PASSPHRASE_FILE", "DOTENV"]) {
    const path = name === "DOTENV" ? join(f.root, ".env") : f.file;
    writeFileSync(path, old, { mode: 0o600 });
    const env = name === "DOTENV" ? f.env : { [name]: path };
    const paths = resolveCredentialsPaths({ homeDir: f.root, path, userEnvPath: join(f.root, ".env") });
    expect(() => migrateOperatorCredentials(paths, env)).toThrow(/separate|same file|\.env/);
    expect(readFileSync(path, "utf8") === old).toBe(true);
  }
});

test("a remembered operator session can reopen and update its encrypted keys without exporting a passphrase", async () => {
  const f = fixture(), project = join(f.root, "workspace");
  const { unlockVault, lockVault } = await import("../src/vault/vault.js");
  const { vi } = await import("vitest");
  const open = () => new LocalCredentialsService({ homeDir: f.root, projectDir: null, workspace: null, includeDotenv: false, watch: false });
  try {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", pass);
    initWorkspace({ workspacePath: project, trustBoundaryMode: "isolated" });
    const store = f.open();
    await store.set(key, fixtureValue);
    await store.close();
    lockVault(project);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined);
    vi.stubEnv("AMC_CREDENTIALS_PASSPHRASE_FILE", undefined);
    vi.spyOn(process, "cwd").mockReturnValue(project);
    expect(() => open()).toThrow(/key store|cannot open the keys/);
    unlockVault(project, pass);
    const reopened = open();
    expect(reopened.resolve(key)).toBe(fixtureValue);
    await reopened.set(key, fixtureValue + "-rotated");
    await reopened.close();
    lockVault(project);
    expect(process.env.AMC_VAULT_PASSPHRASE).toBeUndefined();
    expect(() => open()).toThrow(/key store|cannot open the keys/);
    expect(f.open().resolve(key)).toBe(fixtureValue + "-rotated");
  } finally { vi.restoreAllMocks(); vi.unstubAllEnvs(); }
});

test("master-key names are refused before queueing or refreshing credentials", async () => {
  const f = fixture(), store = f.open();
  try {
    for (const name of ["AMC_VAULT_PASSPHRASE", "amc_vault_passphrase_file", "AMC_CREDENTIALS_PASSPHRASE_FILE"]) {
      const ref = credentialRef(name);
      await expect(store.set(ref, fixtureValue)).rejects.toThrow(/reserved/);
      await expect(store.modify(ref, async () => { throw new Error("should not compute"); })).rejects.toThrow(/reserved/);
      expect(store.resolve(ref)).toBeNull();
    }
    expect(readdirSync(f.root)).not.toContain(".credentials.yaml");
  } finally { await store.close(); }
});

test("a runtime launcher resolves operator file paths before switching to a workspace", async () => {
  const { runtimeChildEnv, bridgedCliChildEnv } = await import("../src/utils/providerKeys.js");
  for (const name of ["AMC_CREDENTIALS_FILE", "AMC_CREDENTIALS_PASSPHRASE_FILE", "AMC_VAULT_PASSPHRASE_FILE"]) {
    const env = { [name]: "private/access" };
    expect(runtimeChildEnv(env)[name]).toBe(resolve("private/access"));
    expect(runtimeChildEnv(env, true)[name]).toBe(resolve("private/access"));
    expect(bridgedCliChildEnv(env)[name]).toBeUndefined();
  }
});

test("an unlock source that changes during read-back leaves the original plaintext bytes untouched", async () => {
  const f = fixture(), original = `OPENAI_API_KEY: ${fixtureValue}\n`;
  const { migrateOperatorCredentials } = await import("../src/credentials/credentialsVault.js");
  const { resolveCredentialsPaths } = await import("../src/credentials/credentialsPaths.js");
  writeFileSync(f.file, original, { mode: 0o600 });
  const first = join(f.root, "first"), replacement = join(f.root, "replacement");
  writeFileSync(first, pass, { mode: 0o600 });
  writeFileSync(replacement, pass + "changed", { mode: 0o600 });
  let reads = 0;
  const env = { get AMC_CREDENTIALS_PASSPHRASE_FILE() { return ++reads === 1 ? first : replacement; } };
  const paths = resolveCredentialsPaths({ homeDir: f.root });
  expect(() => migrateOperatorCredentials(paths, env)).toThrow(/key store|read-back/i);
  expect(reads).toBeGreaterThan(1);
  expect(f.raw() === original).toBe(true);
  expect(migrateOperatorCredentials(paths, { AMC_CREDENTIALS_PASSPHRASE_FILE: first })).toBe(true);
  expect(f.raw().includes(fixtureValue)).toBe(false);
  expect(f.open({ AMC_CREDENTIALS_PASSPHRASE_FILE: first, AMC_VAULT_PASSPHRASE: "unrelated-vault" }).resolve(key)).toBe(fixtureValue);
  const sealed = f.raw().split("\n");
  const envelope = JSON.parse(sealed[1]!);
  envelope.cipher.authTagB64 = Buffer.alloc(16).toString("base64");
  writeFileSync(f.file, sealed[0] + "\n" + JSON.stringify(envelope) + "\n");
  expect(() => f.open({ AMC_CREDENTIALS_PASSPHRASE_FILE: first })).toThrow(/key store|cannot open the keys/);
});

test("changing the vault passphrase renews the remembered key of its own store", async () => {
  const f = fixture(), next = "another-test-passphrase-2026", env = { ...f.env, AMC_VAULT_REMEMBER_FILE: join(f.root, "remember.json") };
  const first = f.open(env);
  await first.set(key, fixtureValue);
  await first.close();
  rememberStoreKey(f.file, operatorStoreKey(pass)!, "file", env);
  const before = f.raw();
  expect(relockKeyStore(otherWorkspace, next, env)).toBe(false);
  expect(f.raw()).toBe(before);
  expect(relockKeyStore(pass, next, env)).toBe(true);
  expect(rememberedStoreKey(f.file, env)).toBe(operatorStoreKey(next));
  expect(() => f.open(env)).toThrow(/cannot open the keys/);
  const opened = f.open({ ...env, AMC_VAULT_PASSPHRASE: next });
  expect(opened.resolve(key)).toBe(fixtureValue);
  await opened.close();
});

test("a second folder can save with the shared store key and the first passphrase still opens both keys", async () => {
  const f = fixture(), other = credentialRef("GROQ_API_KEY"), first = f.open();
  await first.set(key, fixtureValue);
  await first.close();
  const second = f.open({ ...f.env, AMC_VAULT_PASSPHRASE: otherWorkspace, AMC_CREDENTIALS_STORE_KEY: operatorStoreKey(pass)! });
  expect(second.resolve(key)).toBe(fixtureValue);
  await second.set(other, "fixture-second");
  await second.close();
  const reopened = f.open();
  expect([reopened.resolve(key), reopened.resolve(other)]).toEqual([fixtureValue, "fixture-second"]);
  await reopened.close();
  expect(() => f.open({ AMC_VAULT_PASSPHRASE: otherWorkspace })).toThrow(/cannot open the keys/);
});

test.each(["missing", "named", "different"])("a closed key store explains the %s passphrase in the terminal and on the page", async reason => {
  const f = fixture(), first = f.open();
  await first.set(key, fixtureValue);
  await first.close();
  const file = join(f.root, "named");
  writeFileSync(file, otherWorkspace, { mode: 0o600 });
  const env: NodeJS.ProcessEnv = reason === "named" ? { AMC_CREDENTIALS_PASSPHRASE_FILE: file } : reason === "different" ? { AMC_VAULT_PASSPHRASE: otherWorkspace } : {};
  const store = new LocalCredentialsService({ homeDir: f.root, env, projectDir: null, workspace: null, includeDotenv: false, watch: false, allowLocked: true });
  expect(store.locked?.passphrase).toBe(reason);
  const advice = reason === "named" ? "AMC_CREDENTIALS_PASSPHRASE_FILE" : "where the first key was saved";
  expect(store.locked?.words).toContain(reason === "missing" ? "amc up" : advice);
  expect(store.locked?.message).toContain(reason === "missing" ? "own terminal" : advice);
  await store.close();
});

test.each(["allowed", "no kept passphrase", "agent marker", "agent mode", "remember off", "named file", "stale key", "damaged file"])(
  "the key shared with Studio respects the folder and the person (%s)", async kind => {
    const f = fixture(), workspace = join(f.root, "project"), credentials = join(f.root, "remember.json");
    const fileEnv = { ...f.env, AMC_VAULT_REMEMBER_FILE: credentials, AMC_VAULT_REMEMBER: "1" };
    const first = f.open(fileEnv);
    await first.set(key, fixtureValue);
    await first.close();
    try {
      clearAgentMarkersForTest();
      for (const [name, value] of Object.entries(fileEnv)) vi.stubEnv(name, value);
      for (const name of ["AMC_CREDENTIALS_STORE_KEY", "AMC_CREDENTIALS_FILE", "AMC_CREDENTIALS_PASSPHRASE_FILE", "AMC_VAULT_PASSPHRASE_FILE"]) vi.stubEnv(name, undefined);
      initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
      if (kind !== "no kept passphrase") rememberVaultPassphrase(workspace, pass);
      if (kind === "agent marker") vi.stubEnv("AMC_STARTED_BY_AI", "1");
      if (kind === "agent mode") setMode(workspace, "agent");
      if (kind === "remember off") vi.stubEnv("AMC_VAULT_REMEMBER", "0");
      if (kind === "named file") {
        const named = join(f.root, "named");
        writeFileSync(named, pass, { mode: 0o600 });
        vi.stubEnv("AMC_CREDENTIALS_PASSPHRASE_FILE", named);
      }
      if (kind === "stale key") {
        rememberStoreKey(f.file, operatorStoreKey(otherWorkspace)!, "file");
        vi.stubEnv("AMC_VAULT_PASSPHRASE", otherWorkspace);
      }
      if (kind === "damaged file") {
        rememberStoreKey(f.file, operatorStoreKey(pass)!, "file");
        const damaged = "AMC-CREDENTIALS-VAULT/1\n{";
        writeFileSync(f.file, damaged);
        expect(() => f.open(fileEnv)).toThrow(/damaged/);
        expect(relockKeyStore(pass, otherWorkspace, fileEnv)).toBe(false);
        expect(f.raw()).toBe(damaged);
        expect(rememberedStoreKey(f.file)).toBe(operatorStoreKey(pass));
        return;
      }
      expect(storeKeyForStudio(workspace)).toEqual(kind === "allowed" ? { beside: "file" } : {});
      expect(rememberedStoreKey(f.file, fileEnv)).toBe(kind === "allowed" ? operatorStoreKey(pass) : null);
    } finally { vi.unstubAllEnvs(); }
  });

test("a program started for an AI receives no key to the credential store", () => {
  const parent = { AMC_CREDENTIALS_STORE_KEY: "made-up-store-key", PATH: "/bin" };
  for (const child of [stripProviderKeys(parent), commandEnv(parent), stripProviderKeys(runtimeChildEnv(parent, true)), bridgedCliChildEnv(parent)]) {
    expect(child).not.toHaveProperty("AMC_CREDENTIALS_STORE_KEY");
    expect(child.PATH).toBe(parent.PATH);
  }
});

test("vault lock closes the saved keys that this folder's open vault supplied", async () => {
  const f = fixture(), folder = join(f.root, "project"), cwd = process.cwd();
  const { lockVaultNow } = await import("../src/vault/vaultCli.js");
  const { unlockVault } = await import("../src/vault/vault.js");
  try {
    for (const name of ["AMC_CREDENTIALS_STORE_KEY", "AMC_CREDENTIALS_FILE", "AMC_CREDENTIALS_PASSPHRASE_FILE", "AMC_VAULT_PASSPHRASE_FILE"]) vi.stubEnv(name, undefined);
    vi.stubEnv("AMC_HOME", f.root);
    vi.stubEnv("AMC_VAULT_REMEMBER", "0");
    vi.stubEnv("AMC_VAULT_PASSPHRASE", pass);
    initWorkspace({ workspacePath: folder, trustBoundaryMode: "isolated" });
    process.chdir(folder);
    const writer = f.open();
    try { await writer.set(key, fixtureValue); } finally { await writer.close(); }
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    unlockVault(process.cwd(), pass);
    const reader = f.open(process.env);
    try { expect(reader.resolve(key)).toBe(fixtureValue); } finally { await reader.close(); }
    lockVaultNow(process.cwd());
    expect(() => f.open(process.env)).toThrow("This command has no passphrase");
  } finally {
    process.chdir(cwd);
    vi.unstubAllEnvs();
  }
});

test("a passphrase change renews the shared store key beside the folder passphrase", async () => {
  const { relockKeyStore } = await import("../src/credentials/credentialsVault.js");
  const { rememberStoreKey, rememberedStoreKey, rememberVaultPassphrase, getRememberedVaultPassphrase } = await import("../src/vault/passphraseStore.js");
  const { operatorStoreKey } = await import("../src/vault/vaultCrypto.js");
  const f = fixture(), store = f.open(), folder = join(f.root, "other");
  const env = { ...f.env, AMC_VAULT_REMEMBER_FILE: join(f.root, "remembered.json") };
  const next = "new synthetic phrase for this test";
  await store.set(key, fixtureValue);
  await store.close();
  rememberVaultPassphrase(folder, otherWorkspace, env);
  rememberStoreKey(f.file, operatorStoreKey(pass)!, "file", env);
  expect(relockKeyStore(pass, next, env)).toBe(true);
  expect(getRememberedVaultPassphrase(folder, env)?.passphrase).toBe(otherWorkspace);
  const shared = rememberedStoreKey(f.file, env);
  expect(shared).toBe(operatorStoreKey(next));
  expect(() => f.open()).toThrow(/cannot open the keys/);
  const second = f.open({ AMC_VAULT_PASSPHRASE: otherWorkspace, AMC_CREDENTIALS_STORE_KEY: shared! });
  expect(second.resolve(key)).toBe(fixtureValue);
  await second.close();
});
