// WP36 (AXR-04, AXR-05, DXB-14, DXC-38): AMC-held secrets never reach a launched process's argv, a model-run shell,
// the SDK child or stored evidence, and a sandboxed run reports the container's real exit status.
// Studio liveness is the only stubbed seam for the adapter run; docker is a fake binary on PATH that records what it got.
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToolRegistry } from "../src/tools/toolRegistry.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { bashTool } from "../src/tools/builtin/bashTool.js";
import { bridgedCliChildEnv, commandEnv, isAmcSecretEnv, runtimeChildEnv, stripAmcSecrets, stripProviderKeys } from "../src/utils/providerKeys.js";
import { initWorkspace } from "../src/workspace.js";
import { adaptersConfigureCli } from "../src/adapters/adapterCli.js";
import { runAdapterCommand } from "../src/adapters/adapterRunner.js";
import { openLedger } from "../src/ledger/ledger.js";
import { AMCNativeClient } from "../src/sdk/nativeAgentClient.js";
import { ensureBlobKey } from "../src/storage/blobs/blobKeys.js";
import { workspacePathSha256 } from "../src/lifecycle/signedControlJournalRecords.js";
import { activateKillSwitch } from "../src/runtime/killSwitch.js";

vi.mock("../src/studio/studioSupervisor.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/studio/studioSupervisor.js")>(),
  studioStatus: () => ({ running: true, vaultUnlocked: true,
    state: { host: "127.0.0.1", gatewayPort: 9, proxyPort: 9, dashboardPort: 9 } as never })
}));

const SECRETS = {
  AMC_VAULT_PASSPHRASE: "wp36-vault-passphrase-value",
  AMC_NOTARY_PASSPHRASE: "wp36-notary-passphrase-value",
  AMC_BACKUP_PASSPHRASE: "wp36-backup-passphrase-value",
  AMC_RELEASE_SIGNING_KEY: "wp36-release-signing-key-value",
  GH_TOKEN: "wp36-unlisted-github-token-value"
} as const;

const dirs: string[] = [];
const tempDir = (prefix: string): string => { const dir = mkdtempSync(join(tmpdir(), prefix)); dirs.push(dir); return dir; };
afterEach(() => {
  vi.unstubAllEnvs();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("DXB-14: the unconfined shell gets an allow-listed environment", () => {
  test("`env` shows none of AMC's secrets nor an unlisted token, and PATH still works", async () => {
    for (const [name, value] of Object.entries(SECRETS)) vi.stubEnv(name, value);
    const workspace = tempDir("amc-wp36-bash-");
    const registry = new ToolRegistry();
    registry.define(bashTool());
    const pipeline = new ToolPipeline({ registry, workspace });
    const outcome = await pipeline.execute({ name: "bash", agentId: "alice", arguments: { command: "env; ls / >/dev/null && echo ls-ok" }, requestedMode: "EXECUTE" });
    expect(outcome.exitCode).toBe(0);
    for (const [name, value] of Object.entries(SECRETS)) {
      expect(outcome.output).not.toContain(name);
      expect(outcome.output).not.toContain(value);
    }
    expect(outcome.output).toMatch(/^PATH=/m);
    expect(outcome.output).toContain("ls-ok");
  });

  test.each([false, true])("the model shell gets the parent's absolute checkpoint root (explicit override %s)", async explicit => {
    const workspace = tempDir("amc-wp36-model-workspace-");
    const home = realpathSync(tempDir("amc-wp36-model-home-"));
    const amcHome = realpathSync(tempDir("amc-wp36-model-amc-home-"));
    const checkpointRoot = join(amcHome, explicit ? "operator-checkpoints" : "control-checkpoints");
    vi.stubEnv("HOME", home);
    vi.stubEnv("AMC_HOME", relative(process.cwd(), amcHome));
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", explicit ? relative(process.cwd(), checkpointRoot) : undefined);
    for (const [name, value] of Object.entries(SECRETS)) vi.stubEnv(name, value);

    const registry = new ToolRegistry();
    registry.define(bashTool());
    const pipeline = new ToolPipeline({ registry, workspace });
    const result = await pipeline.execute({ name: "bash", agentId: "alice", arguments: { command: "env" }, requestedMode: "EXECUTE" });
    expect(result.exitCode, JSON.stringify(result.denied)).toBe(0);
    const amcVariables = result.output.split("\n").filter(line => line.startsWith("AMC_"));
    // Each shell prints its variables in its own order.
    expect(amcVariables.sort()).toEqual([`AMC_CONTROL_CHECKPOINT_DIR=${checkpointRoot}`, "AMC_STARTED_BY_AI=1"]);
    expect(result.output).not.toContain("GH_TOKEN");
  });

  test.each(["account", "amc"])("a model shell child reads the parent's %s mirror-only kill after the upgrade", async homeKind => {
    const workspace = realpathSync(tempDir("amc-wp36-kill-workspace-"));
    const home = realpathSync(tempDir("amc-wp36-kill-home-"));
    const amcHome = tempDir("amc-wp36-kill-amc-home-");
    const checkpointRoot = homeKind === "account" ? join(home, ".amc", "control-checkpoints") : join(realpathSync(amcHome), "control-checkpoints");
    vi.stubEnv("HOME", home);
    vi.stubEnv("AMC_HOME", amcHome);
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", checkpointRoot);
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    mkdirSync(join(checkpointRoot, workspacePathSha256(workspace)), { recursive: true });
    const record = await activateKillSwitch({ workspace, issuedBy: "fixture-owner", scope: { kind: "provider", id: "fixture-provider" },
      mode: "stop_all", reason: "fixture retained from an older release", incidentId: null });
    rmSync(join(workspace, ".amc", "runtime", "kill-switch"), { recursive: true });
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", undefined);
    mkdirSync(join(workspace, "subdirectory"));

    const script = `import { killSwitchDenial } from ${JSON.stringify(new URL("../src/runtime/killSwitch.ts", import.meta.url).href)};
      const denial = killSwitchDenial(process.argv[1], { kind: "model", agentId: "alice", providerId: "fixture-provider" });
      process.stdout.write(JSON.stringify({ root: process.env.AMC_CONTROL_CHECKPOINT_DIR, denial }) + "\\n");`;
    const command = [process.execPath, "--import", import.meta.resolve("tsx"), "--input-type=module", "--eval", script, "--", workspace]
      .map(part => `'${part.replaceAll("'", "'\\''")}'`).join(" ");
    const registry = new ToolRegistry();
    registry.define(bashTool());
    const result = await new ToolPipeline({ registry, workspace })
      .execute({ name: "bash", agentId: "alice", arguments: { command, workdir: "subdirectory" }, requestedMode: "EXECUTE" });
    expect(result.exitCode, JSON.stringify({ denied: result.denied, output: result.output })).toBe(0);
    // The tool puts its process's stderr after stdout. Node can emit its SQLite warning there.
    expect(JSON.parse(result.output.split("\n", 1)[0]!)).toEqual({ root: checkpointRoot, denial: expect.stringContaining(record.killId) });
  });

  test("launched agents (wrap, adapters, probes) lose AMC's own secrets as well as the provider keys", () => {
    const env = stripProviderKeys({ ...SECRETS, AMC_VAULT_PASSPHRASE_FILE: "/x", AMC_NOTARY_AUTH_SECRET: "s", OPENAI_API_KEY: "k", AMC_TOKEN: "agent-bridge-token", PATH: "/bin" });
    expect(Object.keys(env).sort()).toEqual(["AMC_TOKEN", "GH_TOKEN", "PATH"]);
    // A diagnosed runtime that calls its provider directly keeps its own key, never AMC's secrets.
    expect(Object.keys(stripAmcSecrets({ ...SECRETS, OPENAI_API_KEY: "k" })).sort()).toEqual(["GH_TOKEN", "OPENAI_API_KEY"]);
  });
});

describe("secrets the WP36 name pattern missed (secsweep 2026-10-31)", () => {
  test("only the trusted runtime child keeps the operator credential vault mount", () => {
    const parent = { AMC_CREDENTIALS_PASSPHRASE_FILE: "/run/secrets/credentials", PATH: "/bin" };
    for (const child of [stripProviderKeys(parent), stripAmcSecrets(parent), bridgedCliChildEnv(parent)])
      expect(child.AMC_CREDENTIALS_PASSPHRASE_FILE).toBeUndefined();
    expect(runtimeChildEnv(parent, true)).toMatchObject(parent);
  });
  test("the Postgres URL file and the privacy hash salt reach no launched agent; the AMC runtime child keeps them", () => {
    const parent = { AMC_POSTGRES_URL_FILE: "/run/secrets/pg-url", AMC_PRIVACY_HASH_SALT: "wp36-salt-value", PATH: "/bin" };
    expect(Object.keys(stripProviderKeys(parent))).toEqual(["PATH"]);
    expect(Object.keys(stripAmcSecrets(parent))).toEqual(["PATH"]);
    expect(runtimeChildEnv(parent)).toMatchObject({ AMC_POSTGRES_URL_FILE: "/run/secrets/pg-url", AMC_PRIVACY_HASH_SALT: "wp36-salt-value" });
  });

  test("the PKCS#11 PIN reaches no launched agent or bridged child; the AMC runtime child, which signs, keeps it", () => {
    const pins = { AMC_PKCS11_PIN: "wp36-pin-value", AMC_PKCS11_PIN_FILE: "/run/secrets/hsm-pin" };
    const parent = { ...pins, AMC_PKCS11_MODULE: "/usr/lib/softhsm.so", AMC_PKCS11_PROTECTION: "hsm", PATH: "/bin" };
    for (const name of Object.keys(pins)) expect(isAmcSecretEnv(name), name).toBe(true);
    for (const name of ["AMC_PKCS11_MODULE", "AMC_PKCS11_PROTECTION", "AMC_PKCS11_PINNED_SLOT"]) expect(isAmcSecretEnv(name), name).toBe(false);
    expect(Object.keys(stripProviderKeys(parent)).sort()).toEqual(["AMC_PKCS11_MODULE", "AMC_PKCS11_PROTECTION", "PATH"]);
    expect(Object.keys(stripAmcSecrets(parent)).sort()).toEqual(["AMC_PKCS11_MODULE", "AMC_PKCS11_PROTECTION", "PATH"]);
    expect(runtimeChildEnv(parent, false)).toMatchObject(pins);
    expect(Object.keys(bridgedCliChildEnv(parent)).filter(name => name in pins)).toEqual([]);
  });
});

describe("AXR-04 / AXR-05: SANDBOX adapter runs", () => {
  function fakeDocker(exitCode: number): { bin: string; out: string } {
    const root = tempDir("amc-wp36-docker-");
    const bin = join(root, "bin"); const out = join(root, "out");
    mkdirSync(bin); mkdirSync(out);
    const script = join(bin, "docker");
    writeFileSync(script, `#!/bin/sh
case "$1" in
  --version) echo "Docker version 0.0.0-fake"; exit 0;;
  run) printf '%s\\n' "$@" > '${out}/argv'; env > '${out}/env'; exit ${exitCode};;
esac
exit 0
`);
    chmodSync(script, 0o755);
    return { bin, out };
  }

  function sandboxWorkspace(): string {
    const workspace = tempDir("amc-wp36-sbx-");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    adaptersConfigureCli({ workspace, agentId: "default", adapterId: "generic-cli", route: "/openai", model: "fixture-model", mode: "SANDBOX" });
    // A fresh workspace creates its blob key on the first non-inline row, which rewrites the vault mid-launch and
    // (correctly) ends the lease's vault continuity. A workspace that has stored evidence before already has one.
    ensureBlobKey(workspace);
    return workspace;
  }

  test("the container's nonzero exit is the run's exit code", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", SECRETS.AMC_VAULT_PASSPHRASE);
    const docker = fakeDocker(3);
    vi.stubEnv("PATH", `${docker.bin}:${process.env.PATH ?? ""}`);
    const workspace = sandboxWorkspace();
    const result = await runAdapterCommand({ workspace, agentId: "default", adapterId: "generic-cli", mode: "SANDBOX", command: ["node", "-e", "process.exit(3)"] });
    expect(result.exitCode).toBe(3);
  });

  test("the lease is in no argv or ledger row; only adapter keys enter the container; the attestation names keys and the lease id", async () => {
    for (const [name, value] of Object.entries(SECRETS)) vi.stubEnv(name, value);
    const docker = fakeDocker(0);
    vi.stubEnv("PATH", `${docker.bin}:${process.env.PATH ?? ""}`);
    const workspace = sandboxWorkspace();
    const result = await runAdapterCommand({ workspace, agentId: "default", adapterId: "generic-cli", mode: "SANDBOX", command: ["node", "-v"] });
    expect(result.exitCode).toBe(0);

    const dockerEnv = readFileSync(join(docker.out, "env"), "utf8");
    const lease = /^AMC_LEASE=(.+)$/m.exec(dockerEnv)?.[1];
    expect(lease, "docker receives the lease through its inherited environment").toBeTruthy();
    const argv = readFileSync(join(docker.out, "argv"), "utf8");
    expect(argv).not.toContain(lease!);
    const names = argv.split("\n").flatMap((line, i, all) => all[i - 1] === "-e" ? [line.split("=")[0]!] : []);
    expect(names).toContain("AMC_LEASE");
    for (const name of [...Object.keys(SECRETS), "PATH", "HOME"]) expect(names, name).not.toContain(name);

    const ledger = openLedger(workspace);
    try {
      const rows = ledger.getAllEvents();
      for (const row of rows) {
        expect(row.payload_inline ?? "").not.toContain(lease!);
        expect(row.meta_json).not.toContain(lease!);
        for (const value of Object.values(SECRETS)) expect(`${row.payload_inline ?? ""}${row.meta_json}`).not.toContain(value);
      }
      const attestation = rows.map((row) => JSON.parse(row.meta_json) as Record<string, unknown>)
        .find((meta) => meta.auditType === "SANDBOX_EXECUTION_ENABLED");
      expect(attestation?.envKeys).toContain("AMC_LEASE");
      expect(attestation?.leaseId).toMatch(/^lease_[0-9a-f]+$/);
    } finally { ledger.close(); }
  });
});

describe("DXC-38: the SDK child gets an explicit environment by default", () => {
  async function childEnv(options: { env?: NodeJS.ProcessEnv; inheritEnv?: boolean }): Promise<Record<string, string>> {
    const dir = tempDir("amc-wp36-sdk-");
    const dump = join(dir, "env.json");
    const script = join(dir, "child.mjs");
    writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env)); process.exit(0);\n`);
    await expect(AMCNativeClient.start({ workspace: dir, provider: "stub", command: [process.execPath, script], timeoutMs: 5_000, ...options } as never)).rejects.toThrow();
    expect(existsSync(dump)).toBe(true);
    return JSON.parse(readFileSync(dump, "utf8")) as Record<string, string>;
  }

  test("an unlisted parent variable is not inherited; explicit env, PATH and the runtime's own AMC_* settings are", async () => {
    vi.stubEnv("OPENAI_API_KEY", "wp36-parent-only-openai-key");
    vi.stubEnv("GH_TOKEN", SECRETS.GH_TOKEN);
    // The child is the AMC runtime, which signs its evidence with the vault: AMC's own settings are its to read.
    vi.stubEnv("AMC_VAULT_PASSPHRASE", SECRETS.AMC_VAULT_PASSPHRASE);
    const env = await childEnv({ env: { WP36_EXPLICIT: "yes" } });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.WP36_EXPLICIT).toBe("yes");
    expect(env.PATH).toBe(process.env.PATH);
    expect(env.AMC_VAULT_PASSPHRASE).toBe(SECRETS.AMC_VAULT_PASSPHRASE);
  });

  test("inheritEnv: true opts in to the parent environment", async () => {
    vi.stubEnv("WP36_PARENT_ONLY", "inherited");
    const env = await childEnv({ inheritEnv: true });
    expect(env.WP36_PARENT_ONLY).toBe("inherited");
  });

  test.each([false, true])("relative inherited checkpoint locations survive the SDK child cwd (inheritEnv=%s)", async inheritEnv => {
    const home = process.env.HOME!;
    const expected = { HOME: home, USERPROFILE: home, AMC_HOME: join(home, "amc"), AMC_CONTROL_CHECKPOINT_DIR: join(home, "store") };
    for (const [key, path] of Object.entries(expected)) vi.stubEnv(key, relative(process.cwd(), path));
    const env = await childEnv({ inheritEnv });
    for (const [key, path] of Object.entries(expected)) expect(env[key], key).toBe(path);
    expect(process.env.AMC_HOME).toBe(relative(process.cwd(), expected.AMC_HOME));
  });

  test("explicit SDK child environment paths retain child-relative and unset semantics", async () => {
    vi.stubEnv("AMC_HOME", "../inherited-amc");
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", "../inherited-store");
    const env = await childEnv({ env: { AMC_HOME: "child-owned", AMC_CONTROL_CHECKPOINT_DIR: undefined } });
    expect(env.AMC_HOME).toBe("child-owned");
    expect(env.AMC_CONTROL_CHECKPOINT_DIR).toBeUndefined();
  });
});

describe("every secret-looking AMC_* variable the source reads stays out of model commands and the SDK child", () => {
  // Found independently of AMC's own pattern: a name that looks like a credential, less protocol tags, digests,
  // public keys, diagnostic codes and redaction markers, which are not environment variables.
  const looksSecret = /PASSPHRASE|PASSWORD|SECRET|PRIVATE_KEY|SIGNING_KEY|API_KEY|LICENSE_KEY|TOKEN|AUTH_|CREDENTIALS_FILE|LEASE$/;
  const notEnv = /_V\d+(_|$)|SHA256|PUBLIC_KEY|PUBKEY|REDACTED|^AMC_CREDENTIAL_|^AMC_SECRET_ENV_PATTERN$|_$/;
  const sourceNames = (): string[] => {
    const names = new Set<string>();
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith(".ts")) for (const match of readFileSync(path, "utf8").matchAll(/\bAMC_[A-Z0-9_]+/g)) names.add(match[0]);
      }
    };
    walk(join(import.meta.dirname, "..", "src"));
    return [...names].filter((name) => looksSecret.test(name) && !notEnv.test(name)).sort();
  };
  // The SDK child is the AMC runtime: it signs with the vault and reads the credential store (documented exemption).
  const RUNTIME_CHILD_EXEMPT = ["AMC_CREDENTIALS_FILE", "AMC_CREDENTIALS_PASSPHRASE_FILE", "AMC_VAULT_PASSPHRASE", "AMC_VAULT_PASSPHRASE_FILE"];

  test("the scan finds AMC's secrets, and wrapped agents keep only the agent-facing AMC_TOKEN", () => {
    const names = sourceNames();
    expect(names.length).toBeGreaterThanOrEqual(30);
    for (const name of ["AMC_VAULT_PASSPHRASE", "AMC_RELEASE_SIGNING_KEY", "AMC_INDUSTRY_PACKS_LICENSE_PRIVATE_KEY", "AMC_NOTARY_AUTH_SECRET", "AMC_A4_SESSION_TOKEN_FILE"]) {
      expect(names).toContain(name);
    }
    const kept = Object.keys(stripProviderKeys(Object.fromEntries(names.map((name) => [name, "v"]))));
    expect(kept).toEqual(["AMC_TOKEN"]);
  });

  test("none reaches an unconfined bash command; only the runtime's own vault and credential path reach the SDK child", async () => {
    const names = sourceNames();
    const value = (name: string): string => `wp36-scan-${name.toLowerCase()}`;
    for (const name of names) vi.stubEnv(name, value(name));
    const workspace = tempDir("amc-wp36-scan-");
    const registry = new ToolRegistry();
    registry.define(bashTool());
    const outcome = await new ToolPipeline({ registry, workspace }).execute({ name: "bash", agentId: "alice", arguments: { command: "env" }, requestedMode: "EXECUTE" });
    for (const name of names) expect(outcome.output, name).not.toContain(value(name));

    const dir = tempDir("amc-wp36-scan-sdk-");
    const dump = join(dir, "env.json"), script = join(dir, "child.mjs");
    writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env)); process.exit(0);\n`);
    await expect(AMCNativeClient.start({ workspace: dir, provider: "stub", command: [process.execPath, script], timeoutMs: 5_000 } as never)).rejects.toThrow();
    const childEnv = JSON.parse(readFileSync(dump, "utf8")) as Record<string, string>;
    const reached = names.filter((name) => childEnv[name] !== undefined);
    expect(reached).toEqual(RUNTIME_CHILD_EXEMPT.filter((name) => names.includes(name)));
  });
});

test("a runtime child enables the shell proxy once and keeps certificate checks on", () => {
  const env = runtimeChildEnv({ HTTPS_PROXY: "http://proxy.example.org", NODE_TLS_REJECT_UNAUTHORIZED: "0", NODE_OPTIONS: "--no-warnings" }, true);
  expect(env.NODE_USE_ENV_PROXY).toBe("1");
  expect(env.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined();
  expect(env.NODE_OPTIONS).toContain("--no-warnings ");
  expect(runtimeChildEnv(env, true).NODE_OPTIONS).toBe(env.NODE_OPTIONS);
});

test("only a child inheriting the full environment receives password store sessions", () => {
  const places = { OP_ACCOUNT: "account", OP_CONNECT_HOST: "host", BITWARDENCLI_APPDATA_DIR: "dir", PASSWORD_STORE_DIR: "store", GNUPGHOME: "home" };
  const keys = ["BW_SESSION", "BW_PASSWORD", "BW_CLIENTID", "BW_CLIENTSECRET", "OP_SESSION", "OP_SESSION_acct", "OP_SERVICE_ACCOUNT_TOKEN", "OP_CONNECT_TOKEN"];
  const parent = { ...places, ...Object.fromEntries(keys.flatMap(name => [[name, "value"], [name.toLowerCase(), "value"]])) };
  for (const clean of [stripProviderKeys, stripAmcSecrets]) expect(clean(parent)).toEqual(places);
  expect(commandEnv(parent)).toEqual({});
  expect(runtimeChildEnv(parent, false)).toEqual({});
  expect(runtimeChildEnv(parent, true)).toEqual(parent);
});
