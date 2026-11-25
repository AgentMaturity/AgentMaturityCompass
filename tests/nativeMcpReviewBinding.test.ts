import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, expect, test, vi } from "vitest";
import { selectSupportedNativeTools } from "../src/agent/nativeToolCapabilities.js";
import { allowlistWithMcpGrants } from "../src/mcp/mcpAddReview.js";
import { listScopedMcpConfigs, resolveScopedMcpSelection, scopedMcpDirs, writeScopedMcpConfig, type McpScope } from "../src/mcp/mcpScopes.js";
import { projectNativeMcpEvidence } from "../src/mcp/nativeMcpAudit.js";
import { nativeMcpToolName } from "../src/mcp/nativeMcpClient.js";
import { prepareFileSignatureWithAuditor } from "../src/org/orgSigner.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { loadNativeMcpConfiguration, nextProjectMcpReviewGeneration, requireReviewedNativeMcpGrants, resolveNativeMcpServer } from "../src/setup/nativeMcpConfig.js";
import { initToolsConfig, loadToolsConfig, loadVerifiedToolsConfigSnapshot, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

const directories: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});
const config = { schemaVersion: 1 as const,
  server: { id: "fixture", transport: "streamable-http" as const, url: "https://fixture.invalid/mcp", origin: "https://fixture.invalid" },
  grants: [{ name: "lookup", actionClass: "READ_ONLY" as const }], expectedCatalogDigest: "a".repeat(64) };
const pinned = { ...config, pin: { catalog: { identitySha256: "b".repeat(64), resourcesSha256: "c".repeat(64),
  instructionsSha256: null, tools: [{ name: "lookup", sha256: "d".repeat(64) }] } } };
const selection = { granted: [{ name: "lookup", amcName: nativeMcpToolName("fixture", "lookup") }], skipped: [] };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "amc-mcp-review-binding-"));
  directories.push(root);
  const workspace = join(root, "workspace"), home = join(root, "amc-home");
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "mcp-review-binding-fixture");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  trustFolderForTest(workspace);
  const dirs = scopedMcpDirs(workspace);
  async function publish(scope: McpScope, value: typeof config) {
    const written = writeScopedMcpConfig(dirs, scope, value, true);
    const bytes = readFileSync(written.path);
    const signature = await prepareFileSignatureWithAuditor(workspace, written.path, bytes, "BUNDLE");
    signature.assertCurrent();
    writeFileSync(`${written.path}.sig`, signature.signatureBytes, { mode: 0o600 });
    return { ...written, bytes, signature: signature.signatureBytes };
  }
  function signTools(digest?: string) {
    initToolsConfig(workspace, YAML.parse(allowlistWithMcpGrants(loadToolsConfig(workspace), config, selection, "READ_ONLY", digest)));
  }
  return { workspace, dirs, publish, signTools };
}

test("signed grants bind exact review bytes even if a user config drops pin, grants, and the signature sidecar", async () => {
  const f = fixture();
  const review = await f.publish("user", pinned);
  f.signTools(review.sha256);
  expect(loadToolsConfig(f.workspace).tools.allowedTools.find(tool => tool.name === selection.granted[0]!.amcName)?.context)
    .toMatchObject({ kind: "mcp", server: { configSha256: review.sha256 } });
  const loaded = loadNativeMcpConfiguration(review.path);
  const admitted = requireReviewedNativeMcpGrants(loaded, f.workspace, "READ_ONLY");
  expect(admitted.grants).toEqual(config.grants);
  const supported = () => selectSupportedNativeTools(loadVerifiedToolsConfigSnapshot(f.workspace), admitted.capabilities).map(tool => tool.name);
  expect(supported()).toContain(selection.granted[0]!.amcName);
  f.signTools("f".repeat(64));
  expect(supported()).not.toContain(selection.granted[0]!.amcName);
  f.signTools(review.sha256);
  rmSync(`${review.path}.sig`);
  writeFileSync(review.path, JSON.stringify({ ...config, server: { ...config.server, url: "https://fixture.invalid/another" } }));
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ reviewBindingValid: false });
  expect(() => resolveScopedMcpSelection(f.workspace, ["user:fixture"], f.dirs)).toThrow(/signed MCP grants.*configuration/i);
  expect(() => requireReviewedNativeMcpGrants(loadNativeMcpConfiguration(review.path), f.workspace, "READ_ONLY")).toThrow(/signed MCP grants.*configuration/i);
  const { grants: _grants, ...promptOnly } = config;
  writeFileSync(review.path, JSON.stringify(promptOnly));
  const refused = resolveNativeMcpServer(loadNativeMcpConfiguration(review.path).config, { workspace: f.workspace });
  await expect(refused).rejects.toThrow(/signed MCP grants.*configuration/i);
  const message = await refused.catch((error: Error) => error.message);
  const evidence = /Evidence session (mcp-pin-[a-f0-9-]+)/.exec(String(message))?.[1];
  expect(evidence).toMatch(/^mcp-pin-/);
  expect(projectNativeMcpEvidence(readNativeSessionEvents(f.workspace, evidence!))).toMatchObject([
    { serverId: "fixture", status: "launch-refused", reason: "config-binding-mismatch" },
  ]);
});

test("a stale signature sidecar blocks user config admission even without a pin or new grant digest", async () => {
  const f = fixture();
  const review = await f.publish("user", config);
  f.signTools();
  expect(resolveScopedMcpSelection(f.workspace, ["user:fixture"], f.dirs).entries[0]).toMatchObject({ signatureValid: true });
  writeFileSync(review.path, JSON.stringify({ ...config, server: { ...config.server, url: "https://fixture.invalid/another" } }));
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ signatureValid: false });
  expect(() => resolveScopedMcpSelection(f.workspace, ["user:fixture"], f.dirs)).toThrow(/valid BUNDLE signature/i);
  expect(() => requireReviewedNativeMcpGrants(loadNativeMcpConfiguration(review.path), f.workspace, "READ_ONLY")).toThrow(/valid BUNDLE signature/i);
  await expect(resolveNativeMcpServer(loadNativeMcpConfiguration(review.path).config, { workspace: f.workspace })).rejects.toThrow(/valid BUNDLE signature/i);
});

test("a valid older signed project config cannot roll back the observed generation", async () => {
  const f = fixture();
  const earlier = await f.publish("project", config);
  f.signTools();
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ rollbackStatus: "not-checkable" });
  expect(nextProjectMcpReviewGeneration(f.workspace, "fixture")).toBe(1);
  const newerConfig = { ...pinned, reviewGeneration: 1 };
  const current = await f.publish("project", newerConfig);
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ rollbackStatus: "not-checkable" });
  await resolveNativeMcpServer(loadNativeMcpConfiguration(current.path).config, { workspace: f.workspace });
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ rollbackStatus: "checked" });
  expect(nextProjectMcpReviewGeneration(f.workspace, "fixture")).toBe(2);
  const fork = await f.publish("project", { ...newerConfig, server: { ...newerConfig.server, url: "https://fixture.invalid/fork" } });
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ signatureValid: true, rollbackStatus: "refused" });
  await expect(resolveNativeMcpServer(loadNativeMcpConfiguration(fork.path).config, { workspace: f.workspace })).rejects.toThrow(/rollback/i);
  writeFileSync(earlier.path, earlier.bytes);
  writeFileSync(`${earlier.path}.sig`, earlier.signature);
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ signatureValid: true, rollbackStatus: "refused" });
  expect(() => resolveScopedMcpSelection(f.workspace, ["project:fixture"], f.dirs)).toThrow(/rollback/i);
  await expect(resolveNativeMcpServer(loadNativeMcpConfiguration(earlier.path).config, { workspace: f.workspace })).rejects.toThrow(/rollback/i);
});

test.skipIf(process.platform === "win32")("an unsafe signed tools pair cannot hide a review binding", async () => {
  const f = fixture();
  const review = await f.publish("user", pinned);
  f.signTools(review.sha256);
  const policy = toolsConfigPath(f.workspace);
  const replacement = `${policy}.other`;
  writeFileSync(replacement, readFileSync(policy));
  rmSync(policy);
  symlinkSync(replacement, policy);
  expect(listScopedMcpConfigs(f.workspace, f.dirs).entries[0]).toMatchObject({ reviewBindingValid: false });
  await expect(resolveNativeMcpServer(loadNativeMcpConfiguration(review.path).config, { workspace: f.workspace })).rejects.toThrow(/signed MCP grants/i);
});
