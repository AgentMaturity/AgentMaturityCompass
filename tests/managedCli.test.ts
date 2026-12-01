/**
 * HP-22: `amc managed show | verify | sign`, called in-process, and the report the console panel will render.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { registerManagedCommands } from "../src/cli-managed-commands.js";
import { managedFloorReport } from "../src/managed/managedReport.js";
import { signToolsConfig, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import { installLayer, layer, layerBase, orgKey, policyBody, removeLayer } from "./helpers/managedLayer.js";

const dirs: string[] = [];
afterEach(() => {
  removeLayer();
  vi.restoreAllMocks();
  process.exitCode = undefined;
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-cli-")));
  dirs.push(dir);
  return dir;
}

async function amc(...args: string[]): Promise<{ out: string; err: string; code: number | undefined }> {
  const out: string[] = [], err: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => { out.push(String(line)); });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => { err.push(String(line)); });
  const program = new Command().exitOverride();
  registerManagedCommands(program);
  await program.parseAsync(["managed", ...args], { from: "user" });
  const code = typeof process.exitCode === "number" ? process.exitCode : undefined;
  vi.restoreAllMocks();
  return { out: out.join("\n"), err: err.join("\n"), code };
}

describe("amc managed show", () => {
  it("says when no floor is installed", async () => {
    // Under a trusted parent: an absent folder under a writable one (Linux's /tmp) is refused, not "not installed".
    const parent = realpathSync(mkdtempSync(join(layerBase(), "amc-hp22-cli-")));
    dirs.push(parent);
    layer.dir = join(parent, "absent");
    expect((await amc("show")).out).toMatch(/No organisation floor is installed/);
    layer.dir = null;
    expect((await amc("show")).out).toMatch(/this platform has no organisation folder/);
  });

  it("lists every setting with the workspace's own value and what the floor clamps", async () => {
    process.env.AMC_VAULT_PASSPHRASE ??= "managed-cli-pass";
    const ws = tempDir();
    initWorkspace({ workspacePath: ws, trustBoundaryMode: "isolated" });
    const doc = YAML.parse(readFileSync(toolsConfigPath(ws), "utf8")) as { tools: { allowedTools: Record<string, unknown>[] } };
    writeFileSync(toolsConfigPath(ws), YAML.stringify({ ...doc, tools: { ...doc.tools, allowedTools: [...doc.tools.allowedTools.filter(tool => tool.name !== "bash"),
      { name: "bash", actionClass: "WRITE_HIGH", nativeSandbox: { kind: "os-native", writableDirectories: ["."], egress: { allowHosts: ["example.com"] } } }] } }));
    signToolsConfig(ws);
    installLayer({ tools: { deny: ["bash"], allowOnly: ["fs.read"], shellEgress: false }, execute: { denyClasses: ["DEPLOY"] }, signing: { required: true },
      models: { allow: [{ provider: "anthropic", origins: ["https://api.anthropic.com"], models: ["claude-*"] }] } },
      { extra: { expiresAt: new Date(Date.now() + 86_400_000).toISOString() } });
    const report = managedFloorReport(ws);
    const byName = Object.fromEntries(report.settings.map(row => [row.setting, row]));
    expect(byName["tools.deny"]).toMatchObject({ floor: ["bash"], source: "managed", clamped: true });
    expect(byName["tools.allowOnly"]).toMatchObject({ clamped: true, source: "managed" });
    expect(byName["tools.shellEgress"]).toMatchObject({ floor: false, workspace: true, clamped: true });
    expect(byName["shell.allowUnconfined"]).toMatchObject({ floor: null, source: "default", clamped: false });
    const text = (await amc("show", "--workspace", ws)).out;
    expect(text).toMatch(/Organisation floor acme-eng #7, issued .*, expires /);
    expect(text).toMatch(/- tools\.shellEgress: organisation false; this workspace true; the floor is stricter here/);
    expect(text).toMatch(/- models\.allow: organisation anthropic at https:\/\/api\.anthropic\.com: claude-\*; this workspace not set/);
    expect(text).toMatch(/- shell\.allowUnconfined: organisation not set; this workspace not set\n/);
    const json = JSON.parse((await amc("show", "--workspace", ws, "--json")).out) as { state: string };
    expect(json.state).toBe("active");
  });

  it("lists sessions.startAuthentication when the floor sets it, and as not set when it does not", async () => {
    installLayer({ sessions: { startAuthentication: "full" } });
    expect((await amc("show")).out).toContain("- sessions.startAuthentication: organisation full; this workspace not set\n");
    expect(managedFloorReport().settings.find(row => row.setting === "sessions.startAuthentication")).toMatchObject({ floor: "full", source: "managed" });
    installLayer({});
    expect((await amc("show")).out).toContain("- sessions.startAuthentication: organisation not set; this workspace not set\n");
  });

  it("explains a refused floor and exits 1, and still reads", async () => {
    installLayer({});
    rmSync(join(layer.dir!, "managed-policy.json"));
    const result = await amc("show");
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/cannot be used: the key pin .* names an organisation policy that is not installed/);
    expect(result.out).toMatch(/The residency check, the runtime firewall and the gateway refuse, and no approval request, retention run or log rotation goes ahead\./);
  });

  it("shows the phase-2 rows, labelling the three that rest on the workspace's own signed files honest-workspace only", async () => {
    installLayer({ tools: { shellEgressHosts: ["pypi.org"] }, firewall: { mode: "block" },
      residency: { rules: [{ ruleId: "eu-only", controlId: "org-1", appliesTo: { dataClasses: ["personal"], jurisdictions: ["EU"] }, allowedJurisdictions: ["EU"], acceptsTransferBasis: false }] },
      requiredHooks: { PreToolUse: [{ matcher: "bash", command: "/usr/local/libexec/acme-guard" }] },
      actionPolicy: { requireRunIntegrityAtLeast: 0.8 }, approvalQuorum: { minApprovals: { DEPLOY: 2 }, maxTtlMinutes: 30 }, retention: { minimumDays: { logs: 183 } } });
    const text = (await amc("show")).out;
    const honest = "(honest-workspace only: it holds only while this workspace's own signed files are honest)";
    expect(text).toContain("- tools.shellEgressHosts: organisation pypi.org; this workspace not set\n");
    expect(text).toContain("- residency.rules: organisation eu-only; this workspace not set\n");
    expect(text).toContain("- firewall.mode: organisation block; this workspace not set\n");
    expect(text).toContain("- requiredHooks: organisation PreToolUse: /usr/local/libexec/acme-guard; this workspace not set\n");
    expect(text).toContain(`- actionPolicy ${honest}: organisation {"requireRunIntegrityAtLeast":0.8}; this workspace not set\n`);
    expect(text).toContain(`- approvalQuorum ${honest}: organisation {"minApprovals":{"DEPLOY":2},"maxTtlMinutes":30}; this workspace not set\n`);
    expect(text.endsWith(`- retention.minimumDays ${honest}: organisation {"logs":183}; this workspace not set`)).toBe(true);
    expect(text).not.toMatch(/- firewall\.mode \(honest-workspace only/);
    const json = JSON.parse((await amc("show", "--json")).out) as { settings: Array<{ setting: string; floor: unknown; limit?: string }> };
    const byName = Object.fromEntries(json.settings.map(row => [row.setting, row]));
    expect(byName["firewall.mode"]).toEqual({ setting: "firewall.mode", floor: "block", workspace: null, source: "managed", clamped: false });
    expect(byName["requiredHooks"]?.floor).toEqual(["PreToolUse: /usr/local/libexec/acme-guard"]);
    for (const setting of ["actionPolicy", "approvalQuorum", "retention.minimumDays"]) expect(byName[setting]?.limit).toBe("honest-workspace only");
    expect(json.settings.filter(row => row.limit !== undefined).map(row => row.setting)).toEqual(["actionPolicy", "approvalQuorum", "retention.minimumDays"]);
  });
});

describe("amc managed sign and verify", () => {
  it("signs, adds a second key for a rotation, and verifies against a pin file or key ids", async () => {
    const dir = tempDir();
    const [oldKey, newKey] = [orgKey(), orgKey()];
    writeFileSync(join(dir, "old.pem"), oldKey.privateKeyPem);
    writeFileSync(join(dir, "new.pem"), newKey.privateKeyPem);
    writeFileSync(join(dir, "policy.json"), JSON.stringify(policyBody({ tools: { deny: ["web_fetch"] } })));
    expect((await amc("sign", join(dir, "policy.json"), "--key", join(dir, "old.pem"), "--out", join(dir, "signed.json"))).out).toMatch(/Wrote .*signed\.json, signed by/);
    await amc("sign", join(dir, "policy.json"), "--key", join(dir, "new.pem"), "--out", join(dir, "both.json"), "--add-to", join(dir, "signed.json"));
    writeFileSync(join(dir, "roots.json"), JSON.stringify({ type: "amc.managed-roots", version: 1, roots: [oldKey.keyId, newKey.keyId], threshold: 2 }));
    expect((await amc("verify", join(dir, "both.json"), "--roots", join(dir, "roots.json"))).out).toMatch(/Verified organisation policy acme-eng #7: issued .*, no expiry, signed by/);
    const json = JSON.parse((await amc("verify", join(dir, "both.json"), "--root", newKey.keyId, "--json")).out) as { signerKeyIds: string[] };
    expect(json.signerKeyIds).toEqual([newKey.keyId]);
    const failed = await amc("verify", join(dir, "signed.json"), "--roots", join(dir, "roots.json"));
    expect(failed.code).toBe(1);
    expect(failed.err).toMatch(/1 valid signature\(s\) by pinned keys; 2 required/);
    expect((await amc("verify", join(dir, "both.json"))).err).toMatch(/Give either --roots/);
    expect((await amc("sign", join(dir, "policy.json"), "--key", join(dir, "policy.json"), "--out", join(dir, "x.json"))).code).toBe(1);
  });
});
