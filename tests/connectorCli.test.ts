import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, test, vi } from "vitest";
import { registerIntegrationsCommands } from "../src/cli-integrations-commands.js";
import { initIntegrationsConfig, integrationsConfigPath, integrationsConfigSigPath, loadIntegrationsConfig, updateIntegrationsConfigAsync, verifyIntegrationsConfigSignature } from "../src/integrations/integrationStore.js";
import { setMode } from "../src/mode/mode.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-connector-cli-")));
  roots.push(root);
  vi.stubEnv("AMC_HOME", join(root, "home"));
  const workspace = join(root, "workspace");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initIntegrationsConfig(workspace);
  return workspace;
}

async function cli(root: string, ...args: string[]): Promise<string> {
  const lines: unknown[] = [];
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
  const log = vi.spyOn(console, "log").mockImplementation(line => { lines.push(line); });
  const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
  registerIntegrationsCommands(program.command("integrations"));
  try {
    await program.parseAsync(["integrations", ...args], { from: "user" });
    return lines.join("\n");
  } finally {
    cwd.mockRestore();
    log.mockRestore();
  }
}

const add = ["add", "operations", "--type", "teams", "--url", "https://teams.example.com",
  "--secret-ref", "vault:integrations/operations/credential", "--link-base-url", "https://amc.example.com",
  "--event", "APPROVAL_REQUEST_CREATED", "--event", "APPROVAL_DECISION_RECORDED"];

describe("amc integrations connector commands", () => {
  test("signs an added connector, lists its routes and signs removal without leaving a dangling route", async () => {
    const root = workspace();
    await cli(root, ...add);
    expect(verifyIntegrationsConfigSignature(root)).toMatchObject({ valid: true });
    const listing = await cli(root, "list");
    expect(JSON.parse(listing)).toContainEqual({ id: "operations", type: "teams", enabled: true,
      routedEvents: ["APPROVAL_DECISION_RECORDED", "APPROVAL_REQUEST_CREATED"] });
    expect(listing).not.toContain("vault:integrations/operations");
    await expect(cli(root, ...add)).rejects.toThrow("A channel with that ID already exists.");
    await cli(root, "remove", "operations");
    expect(verifyIntegrationsConfigSignature(root)).toMatchObject({ valid: true });
    const config = loadIntegrationsConfig(root).integrations;
    expect(config.channels.map(channel => channel.id)).toEqual(["ops-webhook", "ops-slack"]);
    expect(config.routing.APPROVAL_REQUEST_CREATED).toEqual(["ops-webhook"]);
    await expect(cli(root, "remove", "ops-slack")).rejects.toThrow("Connector not found.");
  });

  test("prints a dry-run Teams request without needing a vault credential, a queue or a network", async () => {
    const root = workspace();
    await cli(root, ...add);
    lockVault(root);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network call from dry run."));
    const dry = await cli(root, "test", "--channel", "operations", "--dry-run");
    expect(JSON.parse(dry)).toMatchObject({ method: "POST", url: "https://teams.example.com/[vault-webhook]",
      headers: { "content-type": "application/json" } });
    expect(dry).toContain(new Date().toISOString().slice(0, 10));
    expect(dry).toContain("application/vnd.microsoft.card.adaptive");
    expect(dry).not.toContain("vault:integrations/operations");
    expect(fetch).not.toHaveBeenCalled();
    expect(existsSync(join(root, ".amc", "integration-delivery.sqlite"))).toBe(false);
  });

  test("defaults to the supported event routes and previews the exact credential-free HTTPS endpoint", async () => {
    const root = workspace();
    const options = ["add", "sink", "--type", "https_json", "--url", "https://siem.example.com/events",
      "--secret-ref", "vault:integrations/sink/credential", "--link-base-url", "https://amc.example.com"];
    await expect(cli(root, ...options, "--event", "CUSTOM")).rejects.toThrow("Unknown connector event.");
    await expect(cli(root, ...options, "--url", "https://siem.example.com/events?token=never-print-this"))
      .rejects.toThrow(/^Invalid connector settings\./);
    await cli(root, ...options);
    const { routing } = loadIntegrationsConfig(root).integrations;
    expect(routing.GUARD_DENIED).toEqual(["sink"]);
    expect(routing.INTEGRATION_TEST).toBeUndefined();
    await expect(cli(root, "test", "--dry-run")).rejects.toThrow("Choose a connector with `--channel <id>`.");
    await expect(cli(root, "test", "--channel", "ops-slack", "--dry-run")).rejects.toThrow("Choose an enabled connector.");
    const dry = JSON.parse(await cli(root, "test", "--channel", "sink", "--dry-run")) as { url: string; body: string };
    expect(dry.url).toBe("https://siem.example.com/events");
    expect(JSON.parse(dry.body)).toMatchObject({ eventName: "INTEGRATION_TEST", link: "https://amc.example.com/" });
    await cli(root, "remove", "sink");
    expect(loadIntegrationsConfig(root).integrations.routing.GUARD_DENIED).toBeUndefined();
  });

  test("explains the vault namespace and requires a signed explicit nonstandard port", async () => {
    const root = workspace();
    await expect(cli(root, ...add, "--secret-ref", "vault:notary/auth")).rejects.toThrow(/vault:integrations\/<channel-id>\/<name>/);
    await expect(cli(root, ...add, "--url", "https://127.0.0.1")).rejects.toThrow(/Invalid connector settings/);
    await expect(cli(root, ...add, "--url", "https://teams.example.com:8443")).rejects.toThrow(/Invalid connector settings/);
    await cli(root, ...add, "--url", "https://teams.example.com:8443", "--port", "8443");
    expect(loadIntegrationsConfig(root).integrations.channels.find(channel => channel.id === "operations"))
      .toMatchObject({ type: "teams", port: 8443 });
    setMode(root, "agent");
    await expect(cli(root, "test", "--channel", "operations", "--dry-run")).rejects.toThrow(/owner mode/);
  });

  test("requires a signed configuration and keeps the last configured channel", async () => {
    const root = workspace();
    await cli(root, ...add);
    await updateIntegrationsConfigAsync(root, ({ integrations }) => ({
      integrations: { ...integrations, channels: integrations.channels.filter(row => row.id === "operations") }
    }));
    await expect(cli(root, "remove", "operations")).rejects.toThrow("Keep at least one configured integration channel.");
    expect(verifyIntegrationsConfigSignature(root)).toMatchObject({ valid: true });
    const signaturePath = integrationsConfigSigPath(root);
    rmSync(signaturePath);
    await expect(cli(root, "list")).rejects.toThrow("Signed integrations configuration is missing.");
    writeFileSync(signaturePath, "not a signature");
    await expect(cli(root, "list")).rejects.toThrow("The integrations configuration signature could not be read.");
  });

  test("refuses an agent-mode mutation or changed unsigned configuration without rewriting either file", async () => {
    const root = workspace();
    const bodyPath = integrationsConfigPath(root);
    const sigPath = integrationsConfigSigPath(root);
    const originalBody = readFileSync(bodyPath, "utf8");
    const originalSig = readFileSync(sigPath, "utf8");
    setMode(root, "agent");
    await expect(cli(root, ...add)).rejects.toThrow(/agent mode/);
    expect(readFileSync(bodyPath, "utf8")).toBe(originalBody);
    setMode(root, "owner");
    const edited = `${originalBody}\n# unsigned edit\n`;
    writeFileSync(bodyPath, edited);
    await expect(cli(root, ...add)).rejects.toThrow(/signature/);
    await expect(cli(root, "list")).rejects.toThrow(/configuration.*verifies|signature/);
    expect(readFileSync(bodyPath, "utf8")).toBe(edited);
    expect(readFileSync(sigPath, "utf8")).toBe(originalSig);
  });
});
